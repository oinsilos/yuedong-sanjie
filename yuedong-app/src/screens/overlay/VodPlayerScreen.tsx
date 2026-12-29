/**
 * VodPlayerScreen —— 影视 / 直播播放器（路由 VodPlayer）
 *
 * 统一导航契约（影视）：
 *   { title: 剧名, vodId?, sourceApi?, lines: VodLine[], lineIndex, epIndex,
 *     url, epName, totalCount, positionSec?, durationSec?, cover? }
 * 旧参数 { episodes, sourceName } 与直播/下载中心调用仍兼容（进入时归一化）。
 *
 * 单一数据源：组件内 `play` state（{lineIndex,epIndex,url,epName,totalCount}）
 * 同时驱动 <Video source>、信息卡标题/集名、选集抽屉与历史写入，切集即时同步。
 *
 * 能力：react-native-video（ExoPlayer）m3u8/mp4/file://(.ts) 播放、自绘手势/进度条、
 * 选集抽屉（线路 chips + 集数网格）、倍速、应用内全屏（BackHandler 优先退出全屏）、
 * 缓存本集（AppStore.downloadVod）、历史续播 positionSec 精确 seek、直播多线路回退。
 */
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  View,
  Text,
  ScrollView,
  Pressable,
  StyleSheet,
  ActivityIndicator,
  Modal,
  StatusBar,
  BackHandler,
} from 'react-native';
import type {GestureResponderEvent, LayoutChangeEvent} from 'react-native';
import Video from 'react-native-video';
import type {
  VideoRef,
  OnLoadData,
  OnProgressData,
  OnVideoErrorData,
} from 'react-native-video';
import {useNavigation, useRoute} from '@react-navigation/native';
import type {RouteProp} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import {colors, fontSize, radius} from '@/theme';
import type {HistoryItem, RootStackParamList} from '@/types';
import {Cover, Icon, Sheet, YButton, showToast} from '@/components';
import type {SheetItem} from '@/components';
import {
  buildVodHistorySub,
  calcVodProgress,
  episodeTitle,
  findVodByTitle,
  getActiveSource,
  getSourceByName,
  isDirectUrl,
  VodApiError,
} from '@/services/vodApi';
import type {VodEpisode, VodLine} from '@/services/vodApi';
import {useAppStore} from '@/store/AppStore';
import {CircleButton} from './widgets';

type Nav = NativeStackNavigationProp<RootStackParamList>;
type VodPlayerRoute = RouteProp<RootStackParamList, 'VodPlayer'>;

/** 真实历史节流间隔（播放中约每 2s 更新一次进度，暂停/退出/切集强制补记） */
const HISTORY_THROTTLE_MS = 2000;

/** 倍速选项（保留音调默认行为，仅设置 Video rate） */
const SPEED_OPTIONS = [0.5, 1, 1.25, 1.5, 2] as const;

/** 播放器唯一选集状态（信息卡 / Video / 抽屉 / 历史都读它） */
interface PlayState {
  lineIndex: number;
  epIndex: number;
  url: string;
  epName: string;
  totalCount: number;
}

interface HistoryCtx {
  url: string;
  directUrl: string;
  isLive: boolean;
  title: string;
  cover?: string;
  lineIndex: number;
  epIndex: number;
  epName: string;
  totalCount: number;
  episodes: VodEpisode[];
  currentLine: VodLine | null;
  lines: VodLine[];
  sourceName: string;
  vodId?: string | number;
  sourceApi?: string;
  currentTime: number;
  duration: number;
}

function clampIndex(i: number, len: number): number {
  if (!Number.isFinite(i)) return 0;
  if (len <= 0) return Math.max(0, Math.floor(i));
  return Math.max(0, Math.min(Math.floor(i), len - 1));
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '00:00';
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function errorText(err: unknown): string {
  if (err instanceof VodApiError) return err.message;
  if (err instanceof Error) return err.message;
  return String(err);
}

/**
 * 从 URL 路径推断媒体扩展名。
 * ExoPlayer 依据后缀选择 MediaSource：php / 无后缀直链（如直播 cctvnews.php?id=cctv1）
 * 会被当作渐进媒体枚举 extractor 而解析失败，必须显式传 source.type 或先解析 302 最终地址。
 */
function mediaExtFromUrl(u: string): string | undefined {
  const path = u.split(/[?#]/)[0].toLowerCase();
  const m = /\.(m3u8|mpd|mp4|m4v|webm|mkv|flv|ts)$/.exec(path);
  return m ? m[1] : undefined;
}

/** 取第一个可用的真实封面 URL（过滤 mock 的 text_to_image 占位地址） */
function pickCoverUrl(
  ...candidates: Array<string | null | undefined>
): string | undefined {
  for (const raw of candidates) {
    if (typeof raw !== 'string') continue;
    const url = raw.trim();
    if (!url) continue;
    if (!/^(https?:\/\/|data:image\/|file:)/i.test(url)) continue;
    if (/text_to_image/i.test(url)) continue;
    return url;
  }
  return undefined;
}

/** 是否为本地离线缓存文件（DownloadsScreen「播放缓存」传 file://...） */
function isLocalFileUrl(u: string): boolean {
  return /^file:\/\//i.test((u || '').trim());
}

/**
 * 规范化 file:// URL：对未编码路径按段编码，避免中文/空格/#/? 破坏 ExoPlayer 的 Uri 解析；
 * 已包含 %XX 转义序列的地址原样返回（避免二次编码）。
 */
function normalizeLocalFileUri(u: string): string {
  const raw = (u || '').trim();
  if (!/^file:\/\//i.test(raw)) return raw;
  if (/%[0-9a-fA-F]{2}/.test(raw)) return raw;
  const prefix = 'file://';
  const path = raw.slice(prefix.length);
  return (
    prefix +
    path
      .split('/')
      .map(seg => encodeURIComponent(seg))
      .join('/')
  );
}

const FRIENDLY_PLAYER_ERRORS: Array<[RegExp, string]> = [
  [/PARSING_CONTAINER_UNSUPPORTED/i, '该媒体流暂不支持当前播放器（容器格式无法解析）'],
  [
    /(FILE_NOT_FOUND|FileNotFoundException|ENOENT|No such file)/i,
    '本地缓存文件不存在或已被删除，请返回下载中心重新缓存',
  ],
  [/NETWORK_CONNECTION_TIMEOUT/i, '网络连接超时，请检查网络后重试'],
  [/BAD_HTTP_STATUS/i, '源站返回异常状态，可能已失效'],
  [/BEHIND_LIVE_WINDOW/i, '直播窗口已过期，请重新连接'],
];

function friendlyPlayError(raw: string): string {
  // 仅向用户展示友好提示，原始 ExoPlayer/HTTP 错误码不外露
  const hit = FRIENDLY_PLAYER_ERRORS.find(([re]) => re.test(raw));
  return hit ? hit[1] : '播放遇到问题，请重试或切换线路';
}

/** 直播线路 chip 文案：技术型线路名（URL/协议标识）统一显示「线路 N」 */
function liveLineLabel(name: string | undefined, index: number): string {
  const n = String(name ?? '').trim();
  if (!n || /:\/\//.test(n) || /^[a-z0-9_-]+$/i.test(n)) {
    return `线路 ${index + 1}`;
  }
  return n;
}

/** 归一化旧分集数组（旧直播/下载调用可能缺 index），补齐 1 基 index 并过滤空地址 */
function normalizeEpisodes(
  raw: RootStackParamList['VodPlayer']['episodes'],
): VodEpisode[] {
  if (!Array.isArray(raw)) return [];
  const out: VodEpisode[] = [];
  raw.forEach((e, i) => {
    if (!e || typeof e !== 'object') return;
    const url = String(e.url ?? '').trim();
    if (!url) return;
    const name = String(e.name ?? `第${String(i + 1).padStart(2, '0')}集`).trim();
    const ep: VodEpisode = {
      index: typeof e.index === 'number' && e.index > 0 ? e.index : out.length + 1,
      name,
      url,
    };
    if (typeof e.isDirect === 'boolean') ep.isDirect = e.isDirect;
    out.push(ep);
  });
  return out;
}

/** 把新 lines 参数与旧 episodes 参数统一为 VodLine[] */
function normalizeLines(
  params: RootStackParamList['VodPlayer'],
): VodLine[] {
  if (Array.isArray(params.lines) && params.lines.length > 0) {
    const lines: VodLine[] = [];
    params.lines.forEach((l, i) => {
      if (!l) return;
      const episodes = normalizeEpisodes(l.episodes);
      if (episodes.length === 0) return;
      const name = String(l.name ?? l.from ?? `线路${i + 1}`);
      lines.push({
        name,
        from: l.from ?? name,
        episodes,
        hasDirect:
          typeof l.hasDirect === 'boolean'
            ? l.hasDirect
            : episodes.some(e => e.isDirect === true || isDirectUrl(e.url)),
      });
    });
    if (lines.length > 0) return lines;
  }
  const episodes = normalizeEpisodes(params.episodes);
  if (episodes.length > 0) {
    const name = params.sourceName ?? '默认线路';
    return [
      {
        name,
        from: name,
        episodes,
        hasDirect: episodes.some(e => e.isDirect === true || isDirectUrl(e.url)),
      },
    ];
  }
  return [];
}

/** 解析 302 重定向后的最终地址（直播 php 接口 → https m3u8）；失败返回 null */
async function resolveRedirectUrl(u: string, timeoutMs = 6000): Promise<string | null> {
  const methods: Array<'HEAD' | 'GET'> = ['HEAD', 'GET'];
  for (const method of methods) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(u, {
        method,
        signal: controller.signal,
        redirect: 'follow',
        headers: {Accept: '*/*'},
      });
      const finalUrl = res.url || '';
      if (res.ok && /^https?:\/\//i.test(finalUrl) && finalUrl !== u) {
        return finalUrl;
      }
    } catch {
      // 尝试下一种方法
    } finally {
      clearTimeout(timer);
      // GET 只取响应头即中止，避免下载整段流
      controller.abort();
    }
  }
  return null;
}

/** LIVE 徽章红点闪烁 */
function LiveDot(): React.ReactElement {
  const opacity = useSharedValue(1);
  useEffect(() => {
    opacity.value = withRepeat(
      withSequence(withTiming(0.25, {duration: 700}), withTiming(1, {duration: 700})),
      -1,
      false,
    );
  }, [opacity]);
  const dotStyle = useAnimatedStyle(() => ({opacity: opacity.value}));
  return <Animated.View style={[styles.liveDot, dotStyle]} />;
}

function formatSpeed(s: number): string {
  return `${Number.isInteger(s) ? s.toFixed(1) : String(s)}X`;
}

/**
 * 续播秒数兜底：旧入口（如尚未改造的 Home「继续观看」）只传 url/epIndex 而未传
 * positionSec 时，按 vodId/剧名 + 同一集（epIndex/url 匹配）从聚合历史里找回秒数。
 * 切到不同集返回 null（从 0 开始）。
 */
function findResumePositionFromHistory(
  history: HistoryItem[],
  params: VodPlayerRoute['params'],
  title: string,
): number | null {
  if (typeof params.positionSec === 'number' && params.positionSec > 5) {
    return Math.floor(params.positionSec);
  }
  const vodId = params.vodId;
  const hit = history.find(h => {
    if (h.type !== 'vod') return false;
    if (vodId !== undefined && vodId !== null && String(h.nav?.vodId ?? '') === String(vodId)) {
      return true;
    }
    return h.title === title;
  });
  if (!hit || typeof hit.positionSec !== 'number' || hit.positionSec <= 5) return null;
  if (
    params.epIndex !== undefined &&
    hit.epIndex !== undefined &&
    hit.epIndex !== params.epIndex
  ) {
    return null;
  }
  if (params.url && hit.nav?.url && hit.nav.url !== params.url) {
    // 不同播放地址但集下标一致时仍允许续播（302/换 CDN 常见）；仅当集下标也不一致才拒绝
    if (params.epIndex === undefined || hit.epIndex !== params.epIndex) return null;
  }
  return Math.floor(hit.positionSec);
}

export default function VodPlayerScreen(): React.ReactElement {
  const navigation = useNavigation<Nav>();
  const route = useRoute<VodPlayerRoute>();
  const insets = useSafeAreaInsets();

  const params = route.params;
  const {title, isLive = false} = params;

  const {addHistory, downloadVod, tasks, history} = useAppStore();
  const videoRef = useRef<VideoRef>(null);

  /* ---------- 统一选集状态（初值来自路由参数，旧参数自动归一化） ---------- */
  const initialLines = useMemo(() => normalizeLines(params), [params]);
  const [lines, setLines] = useState<VodLine[]>(initialLines);
  const [play, setPlay] = useState<PlayState>(() => {
    const li = clampIndex(params.lineIndex ?? 0, initialLines.length);
    const line = initialLines[li] ?? null;
    const eps = line?.episodes ?? [];
    const ei = clampIndex(params.epIndex ?? 0, eps.length);
    const ep = eps[ei] ?? null;
    return {
      lineIndex: li,
      epIndex: ei,
      url: params.url || ep?.url || '',
      epName: params.epName ?? ep?.name ?? '',
      totalCount: params.totalCount ?? eps.length,
    };
  });
  /**
   * 进入时的续播秒数：路由 positionSec 优先；缺失时从聚合历史按同剧同集兜底找回。
   * 仅首次 onLoad 且 >5s 时 seek 一次（切集后该 ref 已清空，新集从 0 开始）。
   */
  const pendingResumeRef = useRef<number | null>(
    findResumePositionFromHistory(history, params, title),
  );
  /** 自动解析真实直链时优先使用路由传入的 epIndex（离线骨架选集） */
  const requestedEpIndexRef = useRef<number>(clampIndex(params.epIndex ?? 0, 999));

  const [sourceName, setSourceName] = useState<string>(
    params.sourceName ?? getActiveSource().name,
  );

  const url = play.url;
  const lineIndex = clampIndex(play.lineIndex, lines.length);
  const currentLine: VodLine | null = lines[lineIndex] ?? null;
  const episodes: VodEpisode[] = currentLine?.episodes ?? [];
  const epIndex = clampIndex(play.epIndex, episodes.length);
  const currentEp: VodEpisode | null =
    episodes[epIndex] ??
    (play.epName
      ? {index: epIndex + 1, name: play.epName, url}
      : null);
  const totalCount = play.totalCount || episodes.length;
  const epName = play.epName || currentEp?.name || '';

  /* ---------- 播放/UI 状态 ---------- */
  /** 实际播放源（含 302 解析后的最终地址与显式 type，供 ExoPlayer 正确选择 MediaSource） */
  const [playSrc, setPlaySrc] = useState<{uri: string; type?: string}>(() => {
    const initial = params.url ?? '';
    if (!initial) return {uri: '', type: undefined};
    if (isLocalFileUrl(initial)) {
      // 本地离线缓存 .ts：跳过类型探测/302 解析，直接按 MPEG-TS 渐进媒体播放
      return {uri: normalizeLocalFileUri(initial), type: 'ts'};
    }
    return {uri: initial, type: mediaExtFromUrl(initial)};
  });
  const [playNonce, setPlayNonce] = useState(0);
  /** 无媒体后缀直链正在解析 302 最终地址（期间显示封面占位，避免用错误类型挂载播放器） */
  const [srcResolving, setSrcResolving] = useState<boolean>(
    Boolean(
      params.url &&
        !isLocalFileUrl(params.url) &&
        !mediaExtFromUrl(params.url),
    ),
  );
  const localFile = isLocalFileUrl(url);

  const [paused, setPaused] = useState(false);
  const [loading, setLoading] = useState<boolean>(Boolean(params.url));
  const [buffering, setBuffering] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [playerKey, setPlayerKey] = useState(0);
  const [trackWidth, setTrackWidth] = useState(0);
  /** 选集抽屉（线路 chips + 集数网格） */
  const [epDrawerVisible, setEpDrawerVisible] = useState(false);
  /** 倍速选择 Sheet */
  const [speedSheetVisible, setSpeedSheetVisible] = useState(false);
  const [speed, setSpeed] = useState<number>(1);
  /** 应用内全屏（铺满 + 隐藏状态栏/返回/信息卡，BackHandler 先退全屏） */
  const [fullscreen, setFullscreen] = useState(false);
  const [resolving, setResolving] = useState<boolean>(
    !isLive && !params.url,
  );
  const [resolveError, setResolveError] = useState<string | null>(null);
  /** 自动解析得到的真实 vodId / sourceApi（无 params.vodId 时用于历史跳转） */
  const [resolvedVodId, setResolvedVodId] = useState<string | number | undefined>(
    params.vodId,
  );
  const [resolvedSourceApi, setResolvedSourceApi] = useState<string | undefined>(
    params.sourceApi,
  );
  /** 直播多线路：已尝试过的线路下标（防止失败后死循环切回） */
  const triedLinesRef = useRef<Set<number>>(
    new Set<number>([params.epIndex ?? 0]),
  );
  /** 当前 url 是否已成功加载（未成功播放前不写真实历史） */
  const playableRef = useRef(false);

  const hasVideo = Boolean(url);

  /* ---------- 全屏：状态栏 + 返回键拦截 ---------- */
  useEffect(() => {
    StatusBar.setHidden(fullscreen, 'fade');
    return () => {
      // 离开屏幕时务必恢复状态栏，避免影响后续页面
      StatusBar.setHidden(false, 'fade');
    };
  }, [fullscreen]);

  useEffect(() => {
    if (!fullscreen) return undefined;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setFullscreen(false);
      return true;
    });
    return () => sub.remove();
  }, [fullscreen]);

  // 未传 url：按标题在已验证源中自动解析真实 m3u8 直链
  useEffect(() => {
    if (isLive || url) return;
    let cancelled = false;
    setResolving(true);
    setResolveError(null);
    findVodByTitle(title, getActiveSource())
      .then(match => {
        if (cancelled) return;
        const lineIndexPick = match.lines.findIndex(l => l.hasDirect);
        const li = lineIndexPick >= 0 ? lineIndexPick : 0;
        const line = match.lines[li];
        if (!line) {
          throw new VodApiError('NO_RESULT', '未解析到播放线路');
        }
        const eps = line.episodes;
        let idx = 0;
        // 1) 优先使用进入播放器时指定的 epIndex（详情骨架选集）
        if (requestedEpIndexRef.current > 0) {
          idx = clampIndex(requestedEpIndexRef.current, eps.length);
        } else {
          // 2) 从标题「第N集」解析（旧链路兼容）
          const m = title.match(/第\s*(\d+)\s*集/);
          if (m) {
            const num = m[1];
            const padded = num.padStart(2, '0');
            const found = eps.findIndex(e => {
              const name = e.name.replace(/\s/g, '');
              return (
                name === `第${num}集` ||
                name === `第${padded}集` ||
                name.includes(`第${num}集`)
              );
            });
            if (found >= 0) idx = found;
          }
          // 3) 优先可直链集
          if (!eps[idx]?.isDirect && !isDirectUrl(eps[idx]?.url ?? '')) {
            const directIdx = eps.findIndex(
              e => e.isDirect === true || isDirectUrl(e.url),
            );
            if (directIdx >= 0) idx = directIdx;
          }
        }
        const ep = eps[idx];
        if (!ep) {
          throw new VodApiError('NO_RESULT', '未解析到可播放分集');
        }
        setLines(match.lines);
        setPlay({
          lineIndex: li,
          epIndex: idx,
          url: ep.url,
          epName: ep.name,
          totalCount: eps.length,
        });
        setSourceName(match.source.name);
        setResolvedVodId(match.item.vod_id);
        setResolvedSourceApi(match.source.api);
      })
      .catch(err => {
        if (!cancelled) setResolveError(errorText(err));
      })
      .finally(() => {
        if (!cancelled) setResolving(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isLive, url, title]);

  // url 变化：重置播放状态
  useEffect(() => {
    if (!url) return;
    playableRef.current = false;
    setError(null);
    setCurrentTime(0);
    setDuration(0);
    setLoading(true);
    setBuffering(false);
    setPaused(false);
  }, [url]);

  // 本地离线文件直接按 .ts 播放（不走 302 解析/header/类型推断）；
  // 无媒体后缀远程直链（如直播 http://.../cctvnews.php?id=cctv1）：解析 302 最终地址并显式标注 m3u8
  useEffect(() => {
    if (!url) return;
    if (isLocalFileUrl(url)) {
      setSrcResolving(false);
      setPlaySrc({uri: normalizeLocalFileUri(url), type: 'ts'});
      return;
    }
    let cancelled = false;
    const ext = mediaExtFromUrl(url);
    if (ext) {
      setSrcResolving(false);
      setPlaySrc({uri: url, type: ext});
      return;
    }
    setSrcResolving(true);
    setPlaySrc({uri: url, type: isLive ? 'm3u8' : undefined});
    resolveRedirectUrl(url).then(finalUrl => {
      if (cancelled) return;
      const finalExt = finalUrl ? mediaExtFromUrl(finalUrl) : undefined;
      setPlaySrc({
        uri: finalUrl ?? url,
        type: finalExt ?? (isLive ? 'm3u8' : undefined),
      });
      setSrcResolving(false);
    });
    return () => {
      cancelled = true;
    };
  }, [url, isLive, playNonce]);

  // 直播未传 url 但传入了线路列表：自动选用第一个有地址的线路
  useEffect(() => {
    if (!isLive || url) return;
    const idx = episodes.findIndex(ep => !!ep.url);
    if (idx >= 0) {
      triedLinesRef.current = new Set<number>([idx]);
      const ep = episodes[idx];
      setPlay(p => ({...p, epIndex: idx, url: ep.url, epName: ep.name}));
    }
  }, [isLive, url, episodes]);

  const videoSource = useMemo(() => {
    const local = isLocalFileUrl(url);
    const uri = local
      ? normalizeLocalFileUri(url)
      : playSrc.uri && playSrc.uri !== url
        ? playSrc.uri
        : url;
    const ext = mediaExtFromUrl(uri);
    // 本地 .ts 显式传 type='ts'（ExoPlayer 推断为 CONTENT_TYPE_OTHER → ProgressiveMediaSource + TsExtractor）
    const type = local
      ? 'ts'
      : ext ?? playSrc.type ?? (isLive && !ext ? 'm3u8' : undefined);
    return {uri, ...(type ? {type} : {})};
  }, [playSrc, url, isLive]);

  const nextEpIndex = useMemo(() => {
    for (let i = epIndex + 1; i < episodes.length; i++) {
      if (episodes[i]?.isDirect === true || isDirectUrl(episodes[i]?.url ?? '')) {
        return i;
      }
    }
    return -1;
  }, [episodes, epIndex]);

  const backupLines = useMemo(
    () =>
      lines.filter(
        l =>
          (l.hasDirect === true ||
            l.episodes.some(e => e.isDirect === true || isDirectUrl(e.url))) &&
          l.name !== currentLine?.name,
      ),
    [lines, currentLine],
  );

  /* ---------- 真实历史记录（vod / live），节流 + 暂停/离开/切集补记 ---------- */
  const addHistoryRef = useRef(addHistory);
  addHistoryRef.current = addHistory;
  const historyCtxRef = useRef<HistoryCtx>({
    url: '',
    directUrl: '',
    isLive,
    title,
    cover: params.cover,
    lineIndex: 0,
    epIndex: 0,
    epName: '',
    totalCount: 0,
    episodes: [],
    currentLine: null,
    lines: [],
    sourceName: '',
    currentTime: 0,
    duration: 0,
  });
  historyCtxRef.current = {
    url,
    directUrl: videoSource.uri,
    isLive,
    title,
    cover: params.cover,
    lineIndex,
    epIndex,
    epName,
    totalCount,
    episodes,
    currentLine,
    lines,
    sourceName,
    vodId: resolvedVodId ?? params.vodId,
    sourceApi: resolvedSourceApi ?? params.sourceApi ?? getSourceByName(sourceName)?.api,
    currentTime,
    duration,
  };
  const lastHistoryAtRef = useRef(0);
  const recordHistory = useCallback(
    (opts?: {force?: boolean; position?: number; dur?: number}): void => {
      const ctx = historyCtxRef.current;
      if (!ctx || !ctx.url || !ctx.directUrl) return;
      if (!playableRef.current) return;
      const now = Date.now();
      if (!opts?.force && now - lastHistoryAtRef.current < HISTORY_THROTTLE_MS) {
        return;
      }
      const fn = addHistoryRef.current;
      if (typeof fn !== 'function') return;
      lastHistoryAtRef.current = now;
      if (ctx.isLive) {
        const liveEpName = ctx.episodes[ctx.epIndex]?.name;
        const lineLabel =
          liveEpName ||
          (ctx.episodes.length > 1 ? `线路${ctx.epIndex + 1}` : ctx.sourceName) ||
          '直播';
        fn({
          id: `live:${ctx.title}`,
          type: 'live',
          title: ctx.title,
          sub: `直播 · ${lineLabel}`,
          cover: ctx.cover,
          nav: {
            title: ctx.title,
            cover: ctx.cover,
            url: ctx.directUrl,
            isLive: true,
            epIndex: ctx.epIndex,
            episodes: ctx.episodes,
          },
        });
        return;
      }
      const position = opts?.position ?? ctx.currentTime;
      const dur =
        opts?.dur && Number.isFinite(opts.dur) && opts.dur > 0
          ? opts.dur
          : ctx.duration;
      // 进度只由真实 currentTime/duration 计算，禁止用固定时长或备注集数推算
      const positionSec = Math.max(0, Math.round(position));
      const durationSec =
        dur > 0 && Number.isFinite(dur) ? Math.round(dur) : undefined;
      const progress = calcVodProgress(position, dur);
      const safeEpName = ctx.epName || ctx.episodes[ctx.epIndex]?.name || '';
      fn({
        // 每剧一条：切集/进度都覆盖同一条聚合记录
        id: `vod:${ctx.vodId ?? ctx.title}`,
        type: 'vod',
        title: ctx.title,
        epIndex: ctx.epIndex,
        epName: safeEpName || undefined,
        lineIndex: ctx.lineIndex,
        positionSec,
        durationSec,
        progress,
        // 统一净化副标题：第NN集 集名 · 看到 x%（不含线路名/URL）
        sub: buildVodHistorySub(safeEpName, ctx.epIndex, progress),
        cover: ctx.cover,
        coverRemote: ctx.cover,
        nav: {
          vodId: ctx.vodId,
          sourceApi: ctx.sourceApi,
          title: ctx.title,
          cover: ctx.cover,
          url: ctx.url,
          epIndex: ctx.epIndex,
          epName: safeEpName || undefined,
          lineIndex: ctx.lineIndex,
          totalCount: ctx.totalCount,
          positionSec,
          durationSec,
          episodes: ctx.episodes,
          lines: ctx.lines,
        },
      });
    },
    [],
  );

  // 暂停时补记历史（错误态不记）
  useEffect(() => {
    if (paused && hasVideo && !error) {
      recordHistory({force: true});
    }
  }, [paused, hasVideo, error, recordHistory]);

  // 离开播放器时补记最后一次进度
  useEffect(() => {
    return () => {
      recordHistory({force: true});
    };
  }, [recordHistory]);

  const progressPercent =
    duration > 0
      ? Math.max(0, Math.min(100, (currentTime / duration) * 100))
      : 0;

  /** 选集抽屉/下一集/播完自动连播的统一切集入口（可指定线路） */
  const selectEpisode = useCallback(
    (nextEpIndex: number, nextLineIndex?: number): void => {
      const li = clampIndex(
        nextLineIndex === undefined ? lineIndex : nextLineIndex,
        lines.length,
      );
      const line = lines[li];
      if (!line) return;
      const eps = line.episodes;
      const idx = clampIndex(nextEpIndex, eps.length);
      const ep = eps[idx];
      if (!ep) return;
      let targetUrl = ep.url;
      // 网页型地址尝试换同名直链（保留选集下标与集名）
      if (ep.isDirect !== true && !isDirectUrl(ep.url)) {
        const alt = eps.find(
          e => e.name === ep.name && (e.isDirect === true || isDirectUrl(e.url)),
        );
        if (alt) targetUrl = alt.url;
      }
      if (hasVideo) recordHistory({force: true});
      setPlay({
        lineIndex: li,
        epIndex: idx,
        url: targetUrl,
        epName: ep.name,
        totalCount: eps.length,
      });
      setError(null);
      setCurrentTime(0);
      setDuration(0);
      setLoading(true);
      setBuffering(false);
      setPaused(false);
      setPlayerKey(k => k + 1);
      setEpDrawerVisible(false);
    },
    [lines, lineIndex, hasVideo, recordHistory],
  );

  const playNext = useCallback((): void => {
    if (nextEpIndex < 0) {
      showToast('已是最后一集', 'film');
      return;
    }
    selectEpisode(nextEpIndex);
  }, [nextEpIndex, selectEpisode]);

  const retry = (): void => {
    setError(null);
    setCurrentTime(0);
    setDuration(0);
    setLoading(true);
    setBuffering(false);
    setPaused(false);
    setPlayNonce(n => n + 1);
    setPlayerKey(k => k + 1);
  };

  const switchToBackupLine = (): void => {
    const next = backupLines[0];
    if (!next) {
      showToast('没有其他可用线路', 'film');
      return;
    }
    const currentName = epName || episodes[epIndex]?.name;
    let idx = currentName
      ? next.episodes.findIndex(
          e =>
            (e.isDirect === true || isDirectUrl(e.url)) && e.name === currentName,
        )
      : -1;
    if (idx < 0)
      idx = next.episodes.findIndex(
        e => e.isDirect === true || isDirectUrl(e.url),
      );
    if (idx < 0) idx = 0;
    const ep = next.episodes[idx];
    if (!ep) {
      showToast('备用线路暂无可播分集', 'film');
      return;
    }
    if (hasVideo) recordHistory({force: true});
    setLines(prev => {
      // 确保备用线路在 lines 中（正常情况下已在）
      if (prev.some(l => l.name === next.name)) return prev;
      return [...prev, next];
    });
    setPlay({
      lineIndex: lines.findIndex(l => l.name === next.name),
      epIndex: idx,
      url: ep.url,
      epName: ep.name,
      totalCount: next.episodes.length,
    });
    setError(null);
    setCurrentTime(0);
    setDuration(0);
    setLoading(true);
    setBuffering(false);
    setPaused(false);
    setPlayerKey(k => k + 1);
    showToast('已切换到备用线路', 'film');
  };

  const handleLoad = (data: OnLoadData): void => {
    const dur = Number.isFinite(data.duration) ? data.duration : 0;
    playableRef.current = true;
    setDuration(dur);
    setLoading(false);
    setBuffering(false);
    setError(null);
    // 续播 seek：仅进入时的同一集首次加载，且保存位置 >5s 时执行一次
    let resumePosition = 0;
    if (pendingResumeRef.current !== null) {
      resumePosition = pendingResumeRef.current;
      pendingResumeRef.current = null;
      if (resumePosition > 0 && resumePosition < (dur > 0 ? dur : Infinity)) {
        try {
          videoRef.current?.seek(resumePosition);
        } catch {
          // 原生未就绪时忽略 seek 失败
        }
        setCurrentTime(resumePosition);
      } else {
        resumePosition = 0;
      }
    }
    if (isLive) {
      // 当前线路已成功播放：重置已尝试集合，后续失败可回退到其他线路
      triedLinesRef.current = new Set<number>([epIndex]);
    }
    recordHistory({force: true, position: resumePosition, dur});
  };

  const handleProgress = (data: OnProgressData): void => {
    if (Number.isFinite(data.currentTime)) {
      setCurrentTime(data.currentTime);
      // duration 用 onLoad 已拿到的 state（historyCtxRef 每渲染刷新）
      recordHistory({position: data.currentTime});
    }
  };

  /** 直播切换线路（manual 用户点击 / auto 失败自动回退） */
  const changeLiveLine = (idx: number, reason: 'manual' | 'auto'): void => {
    const ep = episodes[idx];
    if (!ep || !ep.url) return;
    if (reason === 'manual') {
      triedLinesRef.current = new Set<number>([idx]);
    } else {
      const nextTried = new Set<number>(triedLinesRef.current);
      nextTried.add(idx);
      triedLinesRef.current = nextTried;
    }
    setPlay(p => ({...p, epIndex: idx, url: ep.url, epName: ep.name}));
    setError(null);
    setCurrentTime(0);
    setDuration(0);
    setLoading(true);
    setBuffering(false);
    setPaused(false);
    setPlayerKey(k => k + 1);
  };

  const handleError = (e: OnVideoErrorData): void => {
    const detail =
      e?.error?.errorString ||
      e?.error?.localizedDescription ||
      e?.error?.error ||
      '视频加载失败';
    // 直播多线路：当前线路失败时自动尝试尚未尝试过的下一条线路
    if (isLive && episodes.length > 1) {
      const nextIdx = episodes.findIndex(
        (ep, i) => i !== epIndex && !triedLinesRef.current.has(i) && !!ep.url,
      );
      if (nextIdx >= 0) {
        changeLiveLine(nextIdx, 'auto');
        showToast(
          `线路连接失败，自动切换至「${
            episodes[nextIdx].name || `线路${nextIdx + 1}`
          }」`,
          'live',
        );
        return;
      }
    }
    setError(friendlyPlayError(String(detail)));
    setLoading(false);
    setBuffering(false);
    setPaused(true);
  };

  const handleEnd = (): void => {
    if (isLive) {
      setPaused(true);
      return;
    }
    if (nextEpIndex >= 0) {
      selectEpisode(nextEpIndex);
    } else {
      setPaused(true);
    }
  };

  /* ---------- 影视缓存（HLS 分片离线下载） ---------- */
  const cacheSub = epName
    ? title.includes(epName)
      ? title
      : `${title} · ${epName}`
    : title;
  const cacheMatchedTask = !isLive
    ? tasks.find(
        t => t.kind === 'vod' && t.title === title && t.sub === cacheSub,
      )
    : undefined;
  const cacheDone = cacheMatchedTask?.status === 'done';

  /** 直播未传 url / 无直链时：尝试播放首个有地址的线路 */
  const tryPlayFirstLiveLine = (): void => {
    const idx = episodes.findIndex(ep => !!ep.url);
    if (idx >= 0) {
      changeLiveLine(idx, 'manual');
    } else {
      showToast('该直播频道暂未提供可用线路', 'live');
    }
  };

  /** 把当前集 m3u8 直链交给 AppStore.downloadVod（vodDownloader） */
  const handleCachePress = (): void => {
    if (isLive || localFile) return;
    if (!hasVideo || resolving) {
      showToast('播放地址还在准备中，暂不可缓存', 'film');
      return;
    }
    if (srcResolving) {
      showToast('线路正在准备中，请稍候再试', 'film');
      return;
    }
    const targetUrl = videoSource.uri;
    const ext = mediaExtFromUrl(targetUrl);
    const isM3u8 = ext === 'm3u8' || videoSource.type === 'm3u8';
    if (!targetUrl || !isM3u8) {
      showToast('该内容暂不支持离线缓存', 'film');
      return;
    }
    if (cacheMatchedTask) {
      if (cacheMatchedTask.status === 'done') {
        showToast('该集已缓存，可在下载中心查看', 'film');
      } else if (cacheMatchedTask.status === 'pause') {
        showToast('该集缓存已暂停，可在下载中心继续', 'film');
      } else if (cacheMatchedTask.status === 'error') {
        showToast('该集上次缓存失败，可到下载中心重试', 'film');
      } else {
        showToast('该集正在缓存中，可在下载中心查看', 'film');
      }
      return;
    }
    downloadVod({title, url: targetUrl, sub: cacheSub})
      .then(() => showToast('已加入影视缓存', 'film'))
      .catch(err =>
        showToast(
          `加入缓存失败：${err instanceof Error ? err.message : String(err)}`,
          'danger',
        ),
      );
  };

  const onTrackLayout = (e: LayoutChangeEvent): void => {
    setTrackWidth(e.nativeEvent.layout.width);
  };

  const onTrackPress = (e: GestureResponderEvent): void => {
    if (duration <= 0 || trackWidth <= 0) return;
    const x = Math.max(0, Math.min(trackWidth, e.nativeEvent.locationX));
    const target = (x / trackWidth) * duration;
    try {
      videoRef.current?.seek(target);
    } catch {
      // 原生未挂载时忽略 seek 失败
    }
    setCurrentTime(target);
  };

  const speedItems: SheetItem[] = useMemo(
    () =>
      SPEED_OPTIONS.map(s => ({
        id: String(s),
        name: formatSpeed(s),
        sub: s === 1 ? '正常' : undefined,
        tone: 'film' as const,
      })),
    [],
  );

  return (
    <View style={styles.root}>
      {/* 16:9 舞台；全屏时铺满整个屏幕 */}
      <View
        style={
          fullscreen
            ? styles.stageWrapFull
            : [styles.stageWrap, {paddingTop: insets.top}]
        }
      >
        <View style={fullscreen ? styles.stageFull : styles.stage}>
          {hasVideo && !srcResolving ? (
            <Video
              key={`${playerKey}-${videoSource.uri}`}
              ref={videoRef}
              source={videoSource}
              style={StyleSheet.absoluteFill}
              resizeMode="contain"
              controls={false}
              paused={paused}
              rate={speed}
              onLoad={handleLoad}
              onProgress={isLive ? undefined : handleProgress}
              onError={handleError}
              onEnd={handleEnd}
              onBuffer={e => setBuffering(e.isBuffering)}
              progressUpdateInterval={1000}
              playInBackground={false}
              preventsDisplaySleepDuringVideoPlayback
            />
          ) : (
            <>
              <Cover
                title={title}
                seed={isLive ? 'live-stage' : `player-${title}`}
                kind={isLive ? 'LIVE' : 'BACKDROP'}
                width="100%"
                height="100%"
                radius={0}
                uri={pickCoverUrl(params.cover)}
              />
              <View style={styles.stageScrim} pointerEvents="none" />
            </>
          )}

          {/* 点击视频区域切换播放/暂停 */}
          {hasVideo && !error ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={paused ? '播放' : '暂停'}
              style={StyleSheet.absoluteFill}
              onPress={() => setPaused(p => !p)}
            />
          ) : null}

          <View style={styles.stageNav}>
            {fullscreen ? (
              <CircleButton
                icon="close"
                variant="glass"
                accessibilityLabel="退出全屏"
                onPress={() => setFullscreen(false)}
              />
            ) : (
              <CircleButton
                icon="back"
                variant="glass"
                accessibilityLabel="返回"
                onPress={() => navigation.goBack()}
              />
            )}
            <View style={styles.stageNavRight}>
              {!isLive && !fullscreen && !localFile ? (
                <CircleButton
                  icon={cacheDone ? 'check' : 'download'}
                  variant="glass"
                  accessibilityLabel="缓存本集"
                  onPress={handleCachePress}
                />
              ) : null}
              {!isLive ? (
                <CircleButton
                  icon="list"
                  variant="glass"
                  accessibilityLabel="选集"
                  onPress={() => {
                    if (episodes.length > 0) {
                      setEpDrawerVisible(true);
                    } else if (hasVideo) {
                      showToast('当前只有这一集', 'film');
                    } else {
                      showToast('暂时没有可选剧集', 'film');
                    }
                  }}
                />
              ) : null}
            </View>
          </View>

          {/* 直播未传 url 时的占位播放钮 */}
          {isLive && !hasVideo ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="播放直播"
              style={({pressed}) => [
                styles.centerPlay,
                pressed && styles.centerPlayPressed,
              ]}
              onPress={tryPlayFirstLiveLine}
            >
              <Icon name="play" size={30} color="#FFFFFF" />
            </Pressable>
          ) : null}

          {!hasVideo && !isLive ? (
            resolving ? (
              <View style={styles.centerOverlay} pointerEvents="none">
                <ActivityIndicator size="large" color="#FFFFFF" />
                <Text style={styles.overlayText}>正在寻找播放线路…</Text>
              </View>
            ) : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="播放"
                style={({pressed}) => [
                  styles.centerPlay,
                  pressed && styles.centerPlayPressed,
                ]}
                onPress={() =>
                  showToast(
                    resolveError
                      ? '暂时无法播放，请稍后重试'
                      : '暂时没有可播放的线路',
                    'film',
                  )
                }
              >
                <Icon name="play" size={30} color="#FFFFFF" />
              </Pressable>
            )
          ) : null}

          {/* 真实播放：加载 / 缓冲中 */}
          {hasVideo && !error && (loading || buffering) ? (
            <View style={styles.centerOverlay} pointerEvents="none">
              <ActivityIndicator size="large" color="#FFFFFF" />
              <Text style={styles.overlayText}>
                {loading ? '加载中…' : '缓冲中…'}
              </Text>
            </View>
          ) : null}

          {/* 真实播放：暂停时的中央播放钮 */}
          {hasVideo && !error && paused && !loading && !buffering ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="播放"
              style={({pressed}) => [
                styles.centerPlay,
                pressed && styles.centerPlayPressed,
              ]}
              onPress={() => setPaused(false)}
            >
              <Icon name="play" size={30} color="#FFFFFF" />
            </Pressable>
          ) : null}

          {/* 真实播放：错误浮层（重试 / 备用线路） */}
          {hasVideo && error ? (
            <View style={styles.errorOverlay}>
              <Text style={styles.errorTitle}>
                {isLive
                  ? '直播加载失败'
                  : localFile
                    ? '本地缓存播放失败'
                    : '播放失败'}
              </Text>
              <Text style={styles.errorMsg} numberOfLines={3}>
                {error}
              </Text>
              <View style={styles.errorActions}>
                <YButton
                  title={isLive ? '重新连接' : '重试'}
                  icon="repeat"
                  size="sm"
                  onPress={retry}
                />
                {backupLines.length > 0 ? (
                  <YButton
                    title="备用线路"
                    icon="list"
                    size="sm"
                    variant="ghost"
                    onPress={switchToBackupLine}
                  />
                ) : null}
              </View>
            </View>
          ) : null}

          {/* 底部自绘控制条（直播隐藏进度条，仅保留暂停/重连/全屏） */}
          {hasVideo ? (
            isLive ? (
              <View
                style={[
                  styles.controlsBar,
                  fullscreen ? {paddingBottom: insets.bottom + 8} : null,
                ]}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={paused ? '播放' : '暂停'}
                  hitSlop={8}
                  onPress={() => setPaused(p => !p)}
                >
                  <Icon
                    name={paused ? 'play' : 'pause'}
                    size={20}
                    color="#FFFFFF"
                  />
                </Pressable>
                <Text style={styles.controlsLiveText}>LIVE 直播</Text>
                <View style={styles.controlsSpacer} />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="重新连接直播流"
                  hitSlop={8}
                  onPress={retry}
                >
                  <Icon name="repeat" size={19} color="#FFFFFF" />
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={fullscreen ? '退出全屏' : '全屏'}
                  hitSlop={8}
                  style={styles.fsBtn}
                  onPress={() => setFullscreen(f => !f)}
                >
                  <Text style={styles.fsBtnText}>
                    {fullscreen ? '退出' : '全屏'}
                  </Text>
                </Pressable>
              </View>
            ) : (
              <View
                style={[
                  styles.controlsBar,
                  fullscreen ? {paddingBottom: insets.bottom + 8} : null,
                ]}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={paused ? '播放' : '暂停'}
                  hitSlop={8}
                  onPress={() => setPaused(p => !p)}
                >
                  <Icon name={paused ? 'play' : 'pause'} size={20} color="#FFFFFF" />
                </Pressable>
                <Text style={styles.controlsTime}>{formatTime(currentTime)}</Text>
                <Pressable
                  accessibilityRole="adjustable"
                  accessibilityLabel="播放进度"
                  style={styles.progressTrack}
                  hitSlop={{top: 10, bottom: 10}}
                  onLayout={onTrackLayout}
                  onPress={onTrackPress}
                >
                  <View style={[styles.progressFill, {width: `${progressPercent}%`}]} />
                </Pressable>
                <Text style={styles.controlsTime}>{formatTime(duration)}</Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="倍速"
                  hitSlop={8}
                  style={styles.speedBtn}
                  onPress={() => setSpeedSheetVisible(true)}
                >
                  <Text style={styles.speedBtnText}>{formatSpeed(speed)}</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="下一集"
                  hitSlop={8}
                  disabled={nextEpIndex < 0}
                  onPress={playNext}
                >
                  <Icon
                    name="next"
                    size={20}
                    color={nextEpIndex < 0 ? 'rgba(255,255,255,0.35)' : '#FFFFFF'}
                  />
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={fullscreen ? '退出全屏' : '全屏'}
                  hitSlop={8}
                  style={styles.fsBtn}
                  onPress={() => setFullscreen(f => !f)}
                >
                  <Text style={styles.fsBtnText}>
                    {fullscreen ? '退出' : '全屏'}
                  </Text>
                </Pressable>
              </View>
            )
          ) : null}

          {isLive ? (
            <View style={[styles.liveBadge, hasVideo ? styles.liveBadgeRaised : null]}>
              <LiveDot />
              <Text style={styles.liveText}>LIVE</Text>
            </View>
          ) : null}
        </View>
      </View>

      {/* 下方信息卡（全屏时隐藏，播放器内信息以舞台控制层为主） */}
      {!fullscreen ? (
        <ScrollView
          style={styles.body}
          contentContainerStyle={styles.bodyContent}
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.hintCard}>
            {/* 信息卡只保留剧名 + 统一集名行 + 离线标签，不展示协议/URL/引擎信息 */}
            <View style={styles.hintTitleRow}>
              <Text style={styles.hintTitle} numberOfLines={2}>
                {title}
              </Text>
              {localFile ? (
                <View style={styles.offlineTag}>
                  <Text style={styles.offlineTagText}>离线缓存</Text>
                </View>
              ) : null}
            </View>
            {!isLive && epName ? (
              <Text style={styles.hintEp} numberOfLines={2}>
                {episodeTitle(currentEp, epIndex, totalCount)}
                {totalCount > 0 ? `　共 ${totalCount} 集` : ''}
              </Text>
            ) : null}
            {!hasVideo ? (
              <Text style={styles.hintDesc}>
                {isLive
                  ? '该直播频道暂未提供可播放线路，可返回直播页重试或切换线路。'
                  : resolving
                    ? '正在寻找可播放的线路…'
                    : resolveError
                      ? '暂时没有找到可播放的线路，可返回换个片源或稍后再试。'
                      : '暂时没有可播放的内容。'}
              </Text>
            ) : null}

            {/* 直播多线路切换 */}
            {isLive && episodes.length > 1 ? (
              <View style={styles.lineSection}>
                <Text style={styles.lineSectionLabel}>播放线路</Text>
                <View style={styles.lineChips}>
                  {episodes.map((ep, i) => {
                    const active = i === epIndex;
                    return (
                      <Pressable
                        key={`live-line-${i}`}
                        accessibilityRole="button"
                        accessibilityState={{selected: active}}
                        onPress={() => {
                          if (i === epIndex && ep.url === url) return;
                          changeLiveLine(i, 'manual');
                          showToast(`已切换到线路 ${i + 1}`, 'live');
                        }}
                        style={({pressed}) => [
                          styles.lineChip,
                          active ? styles.lineChipActive : null,
                          pressed ? styles.lineChipPressed : null,
                        ]}
                      >
                        <Text
                          style={[
                            styles.lineChipText,
                            active ? styles.lineChipTextActive : null,
                          ]}
                          numberOfLines={1}
                        >
                          {liveLineLabel(ep.name, i)}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            ) : null}

            {!hasVideo ? (
              <View style={styles.fakeControls}>
                <Text style={styles.timeText}>
                  {isLive ? 'LIVE' : formatTime(currentTime)}
                </Text>
                <View style={styles.fakeTrack}>
                  <View
                    style={[
                      styles.fakeFill,
                      {width: `${isLive ? 100 : progressPercent}%`},
                    ]}
                  />
                </View>
                <Text style={styles.timeText}>
                  {isLive ? 'LIVE' : formatTime(duration)}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  hitSlop={8}
                  onPress={() => {
                    if (isLive) {
                      tryPlayFirstLiveLine();
                    } else {
                      showToast('暂时没有可播放的线路', 'film');
                    }
                  }}
                >
                  <Icon name="play" size={18} color={colors.muted} />
                </Pressable>
              </View>
            ) : null}
          </View>
        </ScrollView>
      ) : null}

      {/* 选集抽屉：线路 chips + 当前线路集数网格，当前集打勾 */}
      <Modal
        visible={epDrawerVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setEpDrawerVisible(false)}
      >
        <Pressable
          style={styles.drawerMask}
          onPress={() => setEpDrawerVisible(false)}
        >
          <Pressable
            style={[styles.drawerPanel, {paddingBottom: insets.bottom + 12}]}
            onPress={() => undefined}
          >
            <View style={styles.drawerHead}>
              <View style={styles.drawerTitleWrap}>
                <Text style={styles.drawerTitle}>选集</Text>
                {/* 「共 N 集」N 永远 = 当前线路 episodes.length */}
                <Text style={styles.drawerCount}>共 {episodes.length} 集</Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="关闭选集"
                hitSlop={8}
                style={styles.drawerClose}
                onPress={() => setEpDrawerVisible(false)}
              >
                <Icon name="close" size={18} color={colors.ink2} />
              </Pressable>
            </View>

            {lines.length > 1 ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.drawerLineRow}
              >
                {lines.map((line, li) => {
                  const active = li === lineIndex;
                  return (
                    <Pressable
                      key={`drawer-line-${li}-${line.name}`}
                      accessibilityRole="button"
                      accessibilityState={{selected: active}}
                      style={[
                        styles.drawerLineChip,
                        active ? styles.drawerLineChipActive : null,
                      ]}
                      onPress={() => selectEpisode(0, li)}
                    >
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.drawerLineText,
                          active ? styles.drawerLineTextActive : null,
                        ]}
                      >
                        {line.name && /[一-龥]/.test(line.name)
                          ? line.name
                          : `线路 ${li + 1}`}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            ) : null}

            <ScrollView
              style={styles.drawerEpScroll}
              contentContainerStyle={styles.drawerEpGrid}
              showsVerticalScrollIndicator={false}
            >
              {episodes.map((ep, i) => {
                const active = i === epIndex;
                return (
                  <Pressable
                    key={`drawer-ep-${lineIndex}-${i}-${ep.index}`}
                    accessibilityRole="button"
                    accessibilityState={{selected: active}}
                    style={[
                      styles.drawerEp,
                      active ? styles.drawerEpActive : styles.drawerEpIdle,
                    ]}
                    onPress={() => selectEpisode(i)}
                  >
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.drawerEpText,
                        active
                          ? styles.drawerEpTextActive
                          : styles.drawerEpTextIdle,
                      ]}
                    >
                      {episodeTitle(ep, i, episodes.length)}
                    </Text>
                    {active ? (
                      <View style={styles.drawerEpCheck}>
                        <Icon name="check" size={10} color="#FFFFFF" />
                      </View>
                    ) : null}
                  </Pressable>
                );
              })}
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>

      {/* 倍速选择 */}
      <Sheet
        visible={speedSheetVisible}
        title="播放倍速"
        sub="倍速仅作用于当前播放"
        items={speedItems}
        selectedId={String(speed)}
        onClose={() => setSpeedSheetVisible(false)}
        onPick={item => {
          const next = Number(item.id);
          if (SPEED_OPTIONS.includes(next as (typeof SPEED_OPTIONS)[number])) {
            setSpeed(next);
          }
          setSpeedSheetVisible(false);
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  stageWrap: {
    backgroundColor: '#000000',
  },
  stageWrapFull: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#000000',
    zIndex: 20,
    elevation: 20,
  },
  stage: {
    width: '100%',
    aspectRatio: 16 / 9,
    backgroundColor: '#0D0805',
    overflow: 'hidden',
  },
  stageFull: {
    flex: 1,
    width: '100%',
    backgroundColor: '#000000',
    overflow: 'hidden',
  },
  stageScrim: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.22)',
  },
  stageNav: {
    position: 'absolute',
    top: 8,
    left: 12,
    right: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  stageNavRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  centerPlay: {
    position: 'absolute',
    alignSelf: 'center',
    top: '50%',
    marginTop: -32,
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: 'rgba(0,0,0,0.45)',
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.35)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingLeft: 4,
  },
  centerPlayPressed: {
    transform: [{scale: 0.92}],
    opacity: 0.9,
  },
  centerOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    backgroundColor: 'rgba(0,0,0,0.28)',
  },
  overlayText: {
    color: '#FFFFFF',
    fontSize: fontSize.f12,
    fontWeight: '800',
  },
  errorOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 24,
    backgroundColor: 'rgba(5,7,6,0.78)',
  },
  errorTitle: {
    color: '#FFFFFF',
    fontSize: fontSize.f16,
    fontWeight: '900',
  },
  errorMsg: {
    color: 'rgba(255,255,255,0.82)',
    fontSize: fontSize.f12,
    lineHeight: 18,
    textAlign: 'center',
  },
  errorActions: {
    marginTop: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  controlsBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: 'rgba(5,7,6,0.55)',
  },
  controlsTime: {
    color: '#FFFFFF',
    fontSize: fontSize.f10,
    fontFamily: 'JetBrains Mono',
    minWidth: 34,
    textAlign: 'center',
  },
  controlsLiveText: {
    color: '#FFFFFF',
    fontSize: fontSize.f11,
    fontWeight: '900',
    letterSpacing: 0.6,
  },
  controlsSpacer: {
    flex: 1,
  },
  speedBtn: {
    height: 26,
    minWidth: 42,
    paddingHorizontal: 6,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.28)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  speedBtnText: {
    color: '#FFFFFF',
    fontSize: fontSize.f10,
    fontWeight: '900',
  },
  fsBtn: {
    height: 26,
    paddingHorizontal: 8,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.28)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  fsBtnText: {
    color: '#FFFFFF',
    fontSize: fontSize.f10,
    fontWeight: '900',
  },
  progressTrack: {
    flex: 1,
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(255,255,255,0.28)',
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 2,
    backgroundColor: colors.brand,
  },
  liveBadge: {
    position: 'absolute',
    left: 14,
    bottom: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 24,
    paddingHorizontal: 10,
    borderRadius: radius.pill,
    backgroundColor: colors.danger,
  },
  liveBadgeRaised: {
    bottom: 52,
  },
  liveDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: '#FFFFFF',
  },
  liveText: {
    color: '#FFFFFF',
    fontSize: fontSize.f10,
    fontWeight: '900',
    letterSpacing: 1.2,
  },
  body: {
    flex: 1,
  },
  bodyContent: {
    padding: 16,
    paddingBottom: 40,
  },
  hintCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.l,
    borderWidth: 1,
    borderColor: colors.lineSoft,
    padding: 18,
    shadowColor: '#172033',
    shadowOpacity: 0.06,
    shadowRadius: 12,
    shadowOffset: {width: 0, height: 8},
    elevation: 3,
  },
  hintTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  offlineTag: {
    flex: 0,
    height: 24,
    paddingHorizontal: 10,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: 'rgba(10,114,80,0.35)',
    backgroundColor: colors.musicSoft,
    justifyContent: 'center',
  },
  offlineTagText: {
    fontSize: fontSize.f11,
    fontWeight: '800',
    color: colors.music,
  },
  hintTitle: {
    flex: 1,
    minWidth: 0,
    fontSize: fontSize.f19,
    fontWeight: '900',
    color: colors.ink,
  },
  hintEp: {
    marginTop: 8,
    fontSize: fontSize.f13,
    fontWeight: '800',
    color: colors.film,
  },
  hintDesc: {
    marginTop: 8,
    fontSize: fontSize.f13,
    lineHeight: 22,
    color: colors.muted,
  },
  lineSection: {
    marginTop: 14,
  },
  lineSectionLabel: {
    fontSize: fontSize.f11,
    fontWeight: '800',
    color: colors.muted,
    letterSpacing: 0.4,
    marginBottom: 8,
  },
  lineChips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  lineChip: {
    height: 32,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface2,
    alignItems: 'center',
    justifyContent: 'center',
    maxWidth: '100%',
  },
  lineChipActive: {
    backgroundColor: colors.liveSoft,
    borderColor: colors.live,
  },
  lineChipPressed: {
    opacity: 0.82,
    transform: [{scale: 0.96}],
  },
  lineChipText: {
    fontSize: fontSize.f12,
    fontWeight: '800',
    color: colors.muted,
  },
  lineChipTextActive: {
    color: colors.live,
  },
  fakeControls: {
    marginTop: 20,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  timeText: {
    fontSize: fontSize.f11,
    color: colors.muted2,
    fontFamily: 'JetBrains Mono',
    flex: 0,
  },
  fakeTrack: {
    flex: 1,
    height: 5,
    borderRadius: 3,
    backgroundColor: colors.surface3,
    overflow: 'hidden',
  },
  fakeFill: {
    width: '38%',
    height: '100%',
    borderRadius: 3,
    backgroundColor: colors.brand,
  },
  /* 选集抽屉 */
  drawerMask: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  drawerPanel: {
    maxHeight: '72%',
    backgroundColor: colors.bg,
    borderTopLeftRadius: radius.l,
    borderTopRightRadius: radius.l,
    paddingHorizontal: 16,
    paddingTop: 14,
  },
  drawerHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  drawerTitleWrap: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 10,
  },
  drawerTitle: {
    fontSize: fontSize.f18,
    fontWeight: '900',
    color: colors.ink,
  },
  drawerCount: {
    fontSize: fontSize.f12,
    fontWeight: '700',
    color: colors.muted2,
  },
  drawerClose: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: colors.surface2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  drawerLineRow: {
    gap: 8,
    paddingRight: 16,
    paddingBottom: 12,
  },
  drawerLineChip: {
    height: 32,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    maxWidth: 180,
  },
  drawerLineChipActive: {
    backgroundColor: colors.filmSoft,
    borderColor: colors.film,
  },
  drawerLineText: {
    fontSize: fontSize.f12,
    fontWeight: '800',
    color: colors.muted,
  },
  drawerLineTextActive: {
    color: colors.film,
  },
  drawerEpScroll: {
    // 明确上限高度，保证集数很多时抽屉内网格可滚动（面板整体 maxHeight 72%）
    maxHeight: 430,
    width: '100%',
  },
  drawerEpGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    paddingBottom: 8,
  },
  drawerEp: {
    width: '23%',
    minWidth: 72,
    height: 42,
    paddingHorizontal: 8,
    borderRadius: radius.m,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  drawerEpIdle: {
    backgroundColor: colors.surface,
    borderColor: colors.line,
  },
  drawerEpActive: {
    backgroundColor: colors.brand,
    borderColor: colors.brand,
  },
  drawerEpText: {
    flexShrink: 1,
    fontSize: fontSize.f12,
    fontWeight: '800',
  },
  drawerEpTextIdle: {
    color: colors.ink2,
  },
  drawerEpTextActive: {
    color: '#FFFFFF',
  },
  drawerEpCheck: {
    width: 14,
    height: 14,
    borderRadius: 7,
    backgroundColor: 'rgba(255,255,255,0.28)',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
