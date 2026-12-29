/**
 * MusicPlayerScreen —— 全屏音乐播放器（路由 MusicPlayer，无参数）
 *
 * 数据流：store.player（queue/index/playing/current/duration）+ store.remoteTrack/remoteStatus；
 * 远程插件音源由 AppStore 内置的全局 <Video> 发声，本屏只做 UI：展示曲目/插件名、
 * 调用 getLyric 显示真实歌词、播放/暂停、重试取链、下载（真实直链落盘，无直链回退模拟任务）。
 * 未选曲时展示居中安静空态，挂载不再自动起播任何 mock 曲。
 * 唱片旋转用 react-native-reanimated（播放时 16s 线性循环）。
 */
import React, {memo, useEffect, useMemo, useState} from 'react';
import {
  View,
  Text,
  Pressable,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
  useWindowDimensions,
} from 'react-native';
import {useNavigation} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import LinearGradient from 'react-native-linear-gradient';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import {colors, fontSize, radius, shadow} from '@/theme';
import type {RootStackParamList, UnifiedSong} from '@/types';
import {parseDuration} from '@/data/mock';
import {useAppStore} from '@/store/AppStore';
import {usePlaybackProgress} from '@/services/playbackProgress';
import {Cover, Icon, Sheet, showToast} from '@/components';
import type {IconName, SheetItem} from '@/components';
import {
  getLyric,
  getLyricFromPlugin,
  listLyricSources,
  resolveUrl,
} from '@/services/musicHost/pluginStore';
import type {
  HostLyric,
  HostSongRef,
  LyricSourceInfo,
} from '@/services/musicHost/pluginStore';
import {CircleButton} from './widgets';

type Nav = NativeStackNavigationProp<RootStackParamList>;

/** 无曲目时供下方 hooks 安全取值的空壳（空态渲染不读取其字段） */
const EMPTY_SONG: UnifiedSong = {id: '', title: '', artist: ''};

/** 歌词源 Sheet 中「重新加载当前歌词」的固定条目 id */
const LYRIC_RELOAD_ITEM_ID = '__reload_current_lyric__';

interface LyricRow {
  time: number;
  text: string;
}

/** 解析 LRC：支持 [mm:ss.xx] 时间标签；无时间标签时按纯文本行展示 */
function parseLyricRows(lrc?: string): LyricRow[] {
  if (!lrc) return [];
  const rows: LyricRow[] = [];
  lrc.split(/\r?\n/).forEach(line => {
    const times: number[] = [];
    const rest = line.replace(
      /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g,
      (_m, mm: string, ss: string, frac?: string) => {
        const fracNum = frac ? Number(frac) / Math.pow(10, frac.length) : 0;
        times.push(Number(mm) * 60 + Number(ss) + fracNum);
        return '';
      },
    );
    const text = rest.replace(/\[[^\]]*\]/g, '').trim();
    if (!text) return;
    if (times.length === 0) {
      rows.push({time: -1, text});
    } else {
      times.forEach(t => rows.push({time: t, text}));
    }
  });
  if (rows.some(r => r.time >= 0)) {
    return rows.filter(r => r.time >= 0).sort((a, b) => a.time - b.time);
  }
  return rows.slice(0, 12);
}

function formatTime(sec: number): string {
  const total = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/** 取可渲染的远程封面地址（仅 http/https） */
function coverUriOf(
  song?: {cover?: string; coverRemote?: string} | null,
): string | undefined {
  if (!song) return undefined;
  for (const candidate of [song.coverRemote, song.cover]) {
    if (typeof candidate !== 'string') continue;
    const trimmed = candidate.trim();
    if (!trimmed) continue;
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    if (trimmed.startsWith('//')) return `https:${trimmed}`;
  }
  return undefined;
}

/** 来源名净化：去掉「插件音源/统一插件」前缀与 lx-xxx、mf-03 等内部 id */
function friendlySourceName(name?: string | null): string | undefined {
  let s = String(name ?? '').trim();
  if (!s) return undefined;
  s = s.replace(/^(插件音源|统一插件|音源插件)\s*[·:：\-]?\s*/, '').trim();
  s = s
    .split(/[\s/·,，|]+/)
    .filter(t => t && !/^(lx|mf)[-_]/i.test(t))
    .join(' ')
    .trim();
  return s || undefined;
}

function BottomAction({
  icon,
  label,
  color = colors.muted,
  onPress,
}: {
  icon: IconName;
  label: string;
  color?: string;
  onPress: () => void;
}): React.ReactElement {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      hitSlop={8}
      style={({pressed}) => [styles.bottomAction, pressed && styles.bottomActionPressed]}
    >
      <Icon name={icon} size={19} color={color} />
      <Text style={[styles.bottomActionText, {color}]}>{label}</Text>
    </Pressable>
  );
}

/**
 * SeekRow —— 当前时间 + 进度条 + 总时长
 * 整屏只有这一小块（以及歌词窗口）需要随 500ms 高频进度刷新；
 * 用 React.memo 包裹，父组件因进度重渲染时，若 current/duration 未变则跳过。
 */
const SeekRow = memo(function SeekRow({
  current,
  duration,
}: {
  current: number;
  duration: number;
}): React.ReactElement {
  const progressPct =
    duration > 0 ? Math.max(0, Math.min(100, (current / duration) * 100)) : 0;
  return (
    <View style={styles.seekRow}>
      <Text style={styles.timeText}>{formatTime(current)}</Text>
      <View style={styles.track}>
        <View style={[styles.trackFill, {width: `${progressPct}%`}]} />
      </View>
      <Text style={styles.timeText}>{formatTime(duration)}</Text>
    </View>
  );
});

/**
 * DiscArt —— 旋转唱片（含大 Cover 元素树）
 * 进度 tick 导致整屏重渲染时，song/coverUri/spinning/discSize 均不变，
 * React.memo 可跳过整块 Cover 的 reconcile（Cover 自身另有 memo 双重保险）。
 * 唱片尺寸随屏宽自适应：360dp ≈ 259，430dp 与大屏封顶 280。
 */
const DiscArt = memo(function DiscArt({
  song,
  coverUri,
  spinning,
}: {
  song: UnifiedSong;
  coverUri?: string;
  spinning: boolean;
}): React.ReactElement {
  const {width: winW} = useWindowDimensions();
  const discSize = Math.min(280, Math.round(winW * 0.72));

  // 唱片旋转：播放时 16s 一圈线性循环，暂停时停在当前角度
  const rotation = useSharedValue(0);
  useEffect(() => {
    if (spinning) {
      rotation.value = withRepeat(
        withTiming(rotation.value + 360, {duration: 16000, easing: Easing.linear}),
        -1,
        false,
      );
    } else {
      cancelAnimation(rotation);
    }
  }, [spinning, rotation]);
  const discAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{rotate: `${rotation.value}deg`}],
  }));

  return (
    <View style={styles.discWrap}>
      <Animated.View
        style={[
          styles.disc,
          {width: discSize, height: discSize, borderRadius: discSize / 2},
          discAnimatedStyle,
        ]}
      >
        <Cover
          title={song.title}
          seed={song.id}
          kind="DISC"
          width={discSize}
          height={discSize}
          radius={discSize / 2}
          uri={coverUri}
        />
      </Animated.View>
    </View>
  );
});

export default function MusicPlayerScreen(): React.ReactElement {
  const navigation = useNavigation<Nav>();
  const insets = useSafeAreaInsets();
  const {
    player,
    togglePlay,
    nextTrack,
    prevTrack,
    playTrack,
    playlists,
    getPlaylistTracks,
    addTrackToPlaylist,
    removeTrackFromPlaylist,
    downloadMusic,
    settings,
    remoteTrack,
    remoteStatus,
    remoteQueue,
    remoteQueueIndex,
    shuffle,
    repeatOne,
    toggleShuffle,
    toggleRepeat,
    retryRemoteTrack,
    nextRemoteTrack,
    prevRemoteTrack,
    playRemoteSeedAt,
  } = useAppStore();
  // 远程曲目 500ms 高频进度的独立订阅（仅本屏进度行/歌词窗口随 tick 刷新）
  const pp = usePlaybackProgress();

  const [lyricData, setLyricData] = useState<HostLyric | null>(null);
  const [lyricLoading, setLyricLoading] = useState(false);
  const [lyricSource, setLyricSource] = useState<LyricSourceInfo | null>(null);
  const [lyricSwitching, setLyricSwitching] = useState(false);
  const [lyricSheetOpen, setLyricSheetOpen] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);

  // 挂载不再自动播放 mock 曲：播放只能由搜索结果 / 歌单 / MiniPlayer 等用户点击显式触发

  const currentSong = player.index >= 0 ? player.queue[player.index] : undefined;
  const activeSong = remoteTrack?.song ?? currentSong;
  const hasCurrent = Boolean(activeSong);
  // hooks（歌词/喜欢/下载）需要稳定对象，无曲目时退到空壳；空态会提前 return，不展示其字段
  const song: UnifiedSong = activeSong ?? EMPTY_SONG;

  // 进度数据源：远程曲目（含本地 file:// 曲目，均由全局 Video onProgress 驱动）
  // 走 playbackProgress 高频 Store；mock 队列走 AppStore 的 1s PLAYER_TICK
  const progressCurrent = remoteTrack ? pp.current : player.current;
  const progressDuration = remoteTrack
    ? pp.duration || player.duration
    : player.duration;

  const lyricRef = useMemo<HostSongRef | null>(() => {
    if (!remoteTrack?.pluginId || !remoteTrack.raw) return null;
    return {
      pluginId: remoteTrack.pluginId,
      raw: remoteTrack.raw as HostSongRef['raw'],
    };
  }, [remoteTrack?.pluginId, remoteTrack?.raw]);

  /* 歌词：远程插件音源调用 getLyric；失败/无歌词静默回退占位 */
  useEffect(() => {
    let cancelled = false;
    const pluginId = remoteTrack?.pluginId;
    const raw = remoteTrack?.raw;
    if (!pluginId || !raw) {
      setLyricData(null);
      setLyricLoading(false);
      setLyricSource(null);
      return;
    }
    setLyricData(null);
    setLyricSource(null);
    setLyricLoading(true);
    getLyric({
      pluginId,
      raw: raw as HostSongRef['raw'],
    })
      .then(result => {
        if (cancelled) return;
        setLyricData(result);
        // 自动取词成功时同步「当前源」勾选，避免按钮里的当前源与渲染歌词不一致
        if (result?.lyric?.trim()) {
          setLyricSource({
            pluginId,
            pluginName: remoteTrack?.pluginName ?? pluginId,
          });
        }
      })
      .catch(() => {
        if (!cancelled) setLyricData(null);
      })
      .finally(() => {
        if (!cancelled) setLyricLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [remoteTrack?.pluginId, remoteTrack?.raw, remoteTrack?.song.id]);

  const lyricRows = useMemo(
    () => parseLyricRows(lyricData?.lyric),
    [lyricData],
  );
  const lyricWindow = useMemo(() => {
    if (lyricRows.length === 0) return [];
    if (lyricRows[0].time >= 0) {
      let activeIdx = -1;
      for (let i = 0; i < lyricRows.length; i++) {
        if (lyricRows[i].time <= progressCurrent + 0.25) activeIdx = i;
        else break;
      }
      const start = Math.max(0, activeIdx - 1);
      return lyricRows.slice(start, start + 5).map((row, i) => ({
        key: `${start + i}-${row.time}`,
        text: row.text,
        active: start + i === activeIdx,
      }));
    }
    return lyricRows.slice(0, 5).map((row, i) => ({
      key: `plain-${i}`,
      text: row.text,
      active: i === 1,
    }));
    // 跟随远程 500ms 进度 / mock 1s tick 的当前时间
  }, [lyricRows, progressCurrent]);

  /* 「喜欢」= 当前曲目是否已在「我喜欢的音乐」真实歌单中 */
  const likePlaylist = useMemo(
    () =>
      playlists.find(p => p.id === 'pl-like' || p.name.includes('我喜欢的音乐')) ??
      playlists.find(p => p.custom) ??
      null,
    [playlists],
  );
  const likeTracks = useMemo(
    () => (likePlaylist ? getPlaylistTracks(likePlaylist.id) : []),
    [likePlaylist, getPlaylistTracks],
  );
  const liked = likeTracks.some(t => t.song.id === song.id);

  // 右侧总时长：优先播放宿主 onLoad 回传的实际时长，回退曲目元数据
  const totalDuration =
    progressDuration || song.duration || parseDuration(song.durationText);
  const isRemote = Boolean(remoteTrack);
  const isLocal = Boolean(remoteTrack?.local);
  // 远程插件曲目用真实封面；本地文件 / 示例曲目保持排版封面与本地标识
  const discCoverUri =
    isRemote && !isLocal ? coverUriOf(remoteTrack?.song) : undefined;

  const handleDownload = async (): Promise<void> => {
    if (downloading) return;
    const target =
      player.index >= 0 && player.queue[player.index] ? player.queue[player.index] : song;
    const dlSong = remoteTrack?.song ?? target;
    if (remoteTrack?.local) {
      showToast('当前为本地已下载文件，无需重复下载', 'music');
      return;
    }
    setDownloading(true);
    try {
      const seed =
        remoteTrack?.pluginId && remoteTrack.raw
          ? {
              song: remoteTrack.song,
              pluginId: remoteTrack.pluginId,
              pluginName: remoteTrack.pluginName ?? remoteTrack.pluginId,
              raw: remoteTrack.raw,
              quality: settings.quality,
            }
          : undefined;
      const result = await downloadMusic(dlSong, {
        url: remoteTrack?.url,
        headers: remoteTrack?.headers,
        // 下载音质以设置项为准（标准/较高/无损），AppStore 会用种子重新取链
        quality: settings.quality,
        lyric:
          remoteTrack?.pluginId && remoteTrack.raw
            ? {
                pluginId: remoteTrack.pluginId,
                raw: remoteTrack.raw as HostSongRef['raw'],
              }
            : undefined,
        seed,
      });
      if (result.real) {
        showToast(`已开始下载：${target.title}`, 'music');
      } else {
        showToast(`当前为示例曲目，已加入示例任务：${target.title}`);
      }
    } catch {
      showToast('下载失败，请稍后重试', 'danger');
    } finally {
      setDownloading(false);
    }
  };

  /** 「喜欢」：把当前曲目写入/移出「我喜欢的音乐」真实歌单 */
  const handleToggleLike = (): void => {
    if (!likePlaylist) {
      showToast('未找到可用的「我喜欢的音乐」歌单', 'danger');
      return;
    }
    if (liked) {
      removeTrackFromPlaylist(likePlaylist.id, song.id);
      showToast(`已从「${likePlaylist.name}」移除：${song.title}`);
      return;
    }
    const localPath =
      remoteTrack?.local && remoteTrack.url.startsWith('file://')
        ? remoteTrack.url.slice('file://'.length)
        : undefined;
    const track =
      remoteTrack && !remoteTrack.local && remoteTrack.pluginId && remoteTrack.raw
        ? {
            song,
            pluginId: remoteTrack.pluginId,
            pluginName: remoteTrack.pluginName,
            raw: remoteTrack.raw,
            quality: remoteTrack.quality ?? 'standard',
            ...(localPath ? {localPath} : {}),
          }
        : {song, ...(localPath ? {localPath} : {})};
    const ok = addTrackToPlaylist(likePlaylist.id, track);
    if (ok) {
      showToast(`已加入「${likePlaylist.name}」：${song.title}`, 'book');
    } else {
      showToast(`「${song.title}」已在「${likePlaylist.name}」中`);
    }
  };

  /* 当前曲目可用的歌词插件源（歌曲所属插件优先，其后为所有具备 getLyric 的已加载插件） */
  const lyricSources = useMemo(
    () => (lyricRef ? listLyricSources(lyricRef) : []),
    [lyricRef],
  );

  /** 屏幕上是否确实有可展示的歌词（与歌词窗口渲染口径一致，避免有歌词却提示暂无） */
  const screenHasLyric =
    Boolean(lyricData?.lyric && lyricData.lyric.trim()) || lyricRows.length > 0;

  /** 歌词源 Sheet 条目：可用源（当前源勾选）+ 固定的「重新加载当前歌词」 */
  const lyricSheetItems: SheetItem[] = useMemo(() => {
    const currentId = lyricSource?.pluginId ?? remoteTrack?.pluginId;
    const items: SheetItem[] = lyricSources.map(s => ({
      id: s.pluginId,
      name: s.pluginName,
      sub: s.pluginId === currentId ? '当前源' : undefined,
      tone: 'music' as const,
    }));
    items.push({
      id: LYRIC_RELOAD_ITEM_ID,
      name: '重新加载当前歌词',
      sub: '从当前歌曲源重新获取歌词',
      tone: 'music' as const,
    });
    return items;
  }, [lyricSources, lyricSource, remoteTrack?.pluginId]);

  const lyricSelectedId = lyricSource?.pluginId ?? remoteTrack?.pluginId;

  /** 重新从当前歌曲插件拉词（Sheet 的「重新加载」与点当前源共用）；成功才覆盖同一 lyrics state */
  const reloadCurrentLyric = async (): Promise<void> => {
    if (!lyricRef) {
      // 无插件种子（如本地文件 / 内置队列）：仅当屏幕已有歌词时保留，否则给出真实空提示
      showToast(screenHasLyric ? '当前歌词无需重新加载' : '暂时没有可用歌词', screenHasLyric ? 'music' : 'danger');
      return;
    }
    if (lyricSwitching) return;
    setLyricSwitching(true);
    try {
      const result = await getLyric(lyricRef);
      if (result?.lyric?.trim()) {
        setLyricData(result);
        setLyricSource(prev =>
          prev ?? {
            pluginId: lyricRef.pluginId,
            pluginName: remoteTrack?.pluginName ?? lyricRef.pluginId,
          },
        );
        showToast('歌词已重新加载', 'music');
      } else if (lyricData?.lyric) {
        // 重载为空但已有歌词：保留原内容，不制造矛盾提示
        showToast('当前源未返回歌词，已保留原歌词', 'music');
      } else {
        setLyricData(null);
        showToast('暂时没有可用歌词', 'danger');
      }
    } catch {
      showToast(
        lyricData?.lyric ? '歌词加载失败，已保留当前歌词' : '暂时没有可用歌词',
        lyricData?.lyric ? 'music' : 'danger',
      );
    } finally {
      setLyricSwitching(false);
    }
  };

  /** 「歌词源」按钮：有源或当前已有歌词时弹出轻量选择；确实无源无词才 toast */
  const handleLyricSourcePress = (): void => {
    if (lyricSwitching) return;
    if (lyricSources.length === 0 && !screenHasLyric) {
      showToast('暂时没有可用歌词', 'danger');
      return;
    }
    setLyricSheetOpen(true);
  };

  /** Sheet 选择：切到指定插件源 / 重新加载；任何源失败或空返回都保留当前歌词 */
  const handleLyricSheetPick = async (item: SheetItem): Promise<void> => {
    setLyricSheetOpen(false);
    if (item.id === LYRIC_RELOAD_ITEM_ID) {
      await reloadCurrentLyric();
      return;
    }
    if (!lyricRef || lyricSwitching) return;
    const target = lyricSources.find(s => s.pluginId === item.id);
    if (!target) return;
    const currentId = lyricSource?.pluginId ?? remoteTrack?.pluginId;
    if (target.pluginId === currentId) {
      await reloadCurrentLyric();
      return;
    }
    setLyricSwitching(true);
    try {
      const result = await getLyricFromPlugin(lyricRef, target.pluginId);
      if (result?.lyric?.trim()) {
        // 与自动取词写入同一个 lyricData，歌词窗口 memo / 行高亮 / 滚动跟随逻辑不变
        setLyricSource(target);
        setLyricData(result);
        showToast(`歌词来源：${target.pluginName}`, 'music');
      } else if (lyricData?.lyric) {
        showToast(`「${target.pluginName}」未返回歌词，已保留当前歌词`, 'music');
      } else {
        showToast('暂时没有可用歌词', 'danger');
      }
    } catch {
      showToast(
        lyricData?.lyric
          ? `「${target.pluginName}」加载失败，已保留当前歌词`
          : '暂时没有可用歌词',
        lyricData?.lyric ? 'music' : 'danger',
      );
    } finally {
      setLyricSwitching(false);
    }
  };

  const handlePrev = (): void => {
    if (isRemote) {
      void prevRemoteTrack();
      return;
    }
    prevTrack();
  };

  const handleNext = (): void => {
    if (isRemote) {
      void nextRemoteTrack();
      return;
    }
    nextTrack();
  };

  const handleRetry = async (): Promise<void> => {
    if (!remoteTrack || retrying) return;
    if (remoteTrack.pluginId && remoteTrack.raw) {
      setRetrying(true);
      try {
        const stream = await resolveUrl(
          {
            pluginId: remoteTrack.pluginId,
            raw: remoteTrack.raw as HostSongRef['raw'],
          },
          remoteTrack.quality ?? 'standard',
        );
        retryRemoteTrack(stream.url, stream.headers);
        showToast('已重新加载播放', 'music');
        setRetrying(false);
        return;
      } catch {
        // 重新取链失败：退回用原 URL 重试
      } finally {
        setRetrying(false);
      }
    }
    retryRemoteTrack();
    showToast('正在重试播放', 'music');
  };

  /* 播放队列弹层：远程插件队列优先，否则展示本地队列 */
  const queueItems: SheetItem[] = useMemo(() => {
    if (remoteQueue.length > 0) {
      return remoteQueue.map((seed, i) => ({
        id: String(i),
        name: seed.song.title,
        sub: [
          seed.song.artist,
          friendlySourceName(seed.pluginName),
          i === remoteQueueIndex ? '当前播放' : undefined,
        ]
          .filter(Boolean)
          .join(' · '),
        tone: 'music' as const,
      }));
    }
    return player.queue.map((s, i) => ({
      id: String(i),
      name: s.title,
      sub: `${s.artist}${i === player.index ? ' · 当前播放' : ''}`,
      tone: 'music' as const,
    }));
  }, [remoteQueue, remoteQueueIndex, player.queue, player.index]);

  const queueSelectedId =
    remoteQueue.length > 0 ? String(remoteQueueIndex) : String(player.index);

  // 无任何当前曲目（远程 / 本地队列均空）：渲染居中安静空态，不展示写死的假曲与假歌词
  if (!hasCurrent) {
    return (
      <View style={styles.root}>
        <LinearGradient
          colors={['rgba(201,58,34,0.10)', colors.bg, colors.bg]}
          locations={[0, 0.32, 1]}
          style={StyleSheet.absoluteFill}
          pointerEvents="none"
        />
        <View
          style={[
            styles.emptyWrap,
            {paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24},
          ]}
        >
          <Cover
            title="音乐"
            seed="music-empty"
            kind="MUSIC"
            width={168}
            height={168}
            radius={30}
          />
          <Text style={styles.emptyTitle}>还没有播放中的歌曲</Text>
          <Text style={styles.emptySub}>从听音页搜索或选择一首音乐</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="返回"
            onPress={() => navigation.goBack()}
            style={({pressed}) => [
              styles.emptyBackBtn,
              pressed && styles.emptyBackBtnPressed,
            ]}
          >
            <Icon name="chevronDown" size={18} color="#FFFFFF" />
            <Text style={styles.emptyBackText}>返回听音页</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.root}>
      <LinearGradient
        colors={['rgba(201,58,34,0.10)', colors.bg, colors.bg]}
        locations={[0, 0.32, 1]}
        style={StyleSheet.absoluteFill}
        pointerEvents="none"
      />

      <ScrollView
        style={styles.flex}
        contentContainerStyle={[styles.content, {paddingBottom: insets.bottom + 16}]}
        showsVerticalScrollIndicator={false}
      >
        {/* 顶部栏 */}
        <View style={[styles.topBar, {paddingTop: insets.top + 6}]}>
          <CircleButton
            icon="chevronDown"
            accessibilityLabel="收起播放器"
            iconColor="#2B2F36"
            style={styles.topCircle}
            onPress={() => navigation.goBack()}
          />
          <CircleButton
            icon="list"
            accessibilityLabel="播放队列"
            iconColor="#2B2F36"
            style={styles.topCircle}
            onPress={() => setQueueOpen(true)}
          />
        </View>

        {/* 旋转唱片（memo 隔离 500ms 进度刷新，尺寸随屏宽自适应） */}
        <DiscArt song={song} coverUri={discCoverUri} spinning={player.playing} />

        {/* 歌名 / 艺术家（仅内容信息，不展示插件与技术状态徽章） */}
        <Text style={styles.title} numberOfLines={2}>
          {song.title}
        </Text>
        <Text style={styles.artist} numberOfLines={1}>
          {[
            song.artist,
            isRemote
              ? isLocal
                ? '本地文件'
                : friendlySourceName(remoteTrack?.pluginName)
              : undefined,
          ]
            .filter(Boolean)
            .join(' · ')}
        </Text>

        {/* 播放错误提示 + 重试 */}
        {isRemote && remoteStatus === 'error' ? (
          <View style={styles.errorBox}>
            <Text style={styles.errorText} numberOfLines={2}>
              播放失败，请点击重试或切换音源。
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                handleRetry();
              }}
              disabled={retrying}
              style={({pressed}) => [styles.retryBtn, pressed && styles.retryBtnPressed]}
            >
              <Text style={styles.retryBtnText}>
                {retrying ? '重试中…' : '重试'}
              </Text>
            </Pressable>
          </View>
        ) : null}

        {/* 歌词：仅渲染插件返回的真实 LRC；无歌词时给真实空态（不再显示内置假歌词） */}
        <View style={styles.lyricWrap}>
          {isRemote && lyricLoading ? (
            <Text style={[styles.lyricLine, styles.lyricIdle]} numberOfLines={1}>
              歌词加载中…
            </Text>
          ) : lyricWindow.length > 0 ? (
            lyricWindow.map(line => (
              <Text
                key={line.key}
                style={[
                  styles.lyricLine,
                  line.active ? styles.lyricActive : styles.lyricIdle,
                ]}
                numberOfLines={1}
              >
                {line.text}
              </Text>
            ))
          ) : (
            <View style={styles.lyricEmpty}>
              <Text style={[styles.lyricLine, styles.lyricIdle]} numberOfLines={1}>
                暂无歌词
              </Text>
              <Text style={styles.lyricEmptyHint} numberOfLines={1}>
                点下方「歌词源」重新获取或切换来源
              </Text>
            </View>
          )}
        </View>

        {/* 进度：memo 行随高频进度局部刷新 */}
        <SeekRow current={progressCurrent} duration={totalDuration} />

        {/* 控制行 */}
        <View style={styles.controls}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={shuffle ? '随机播放已开启' : '随机播放'}
            hitSlop={8}
            onPress={() => {
              toggleShuffle();
              showToast(shuffle ? '已关闭随机播放' : '已开启随机播放', 'music');
            }}
            style={styles.ctlBtn}
          >
            <Icon
              name="shuffle"
              size={21}
              color={shuffle ? colors.brand : colors.muted}
            />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            hitSlop={8}
            onPress={handlePrev}
            style={styles.ctlBtn}
          >
            <Icon name="prev" size={27} color={colors.ink2} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={player.playing ? '暂停' : '播放'}
            onPress={togglePlay}
            style={({pressed}) => [styles.playMain, pressed && styles.playMainPressed]}
          >
            {isRemote && remoteStatus === 'loading' ? (
              <ActivityIndicator size="small" color="#FFFFFF" />
            ) : (
              <Icon name={player.playing ? 'pause' : 'play'} size={32} color="#FFFFFF" />
            )}
          </Pressable>
          <Pressable
            accessibilityRole="button"
            hitSlop={8}
            onPress={handleNext}
            style={styles.ctlBtn}
          >
            <Icon name="next" size={27} color={colors.ink2} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={repeatOne ? '单曲循环已开启' : '顺序播放'}
            hitSlop={8}
            onPress={() => {
              toggleRepeat();
              showToast(repeatOne ? '已切换为顺序播放' : '已开启单曲循环', 'music');
            }}
            style={styles.ctlBtn}
          >
            <Icon
              name="repeat"
              size={22}
              color={repeatOne ? colors.brand : colors.muted}
            />
          </Pressable>
        </View>

        {/* 底部文字按钮 */}
        <View style={styles.bottomRow}>
          <BottomAction
            icon="heart"
            label={liked ? '已喜欢' : '喜欢'}
            color={liked ? colors.brand : colors.muted}
            onPress={handleToggleLike}
          />
          <BottomAction
            icon="book"
            label={lyricSwitching ? '切换中…' : '歌词源'}
            onPress={handleLyricSourcePress}
          />
          <BottomAction
            icon="note"
            label="切换音源"
            onPress={() => {
              if (isRemote) {
                void handleRetry();
              } else {
                showToast('当前为本地队列曲目，切歌自动更换音源', 'music');
              }
            }}
          />
          <BottomAction icon="download" label="下载" onPress={handleDownload} />
        </View>
      </ScrollView>

      {/* 播放队列弹层 */}
      <Sheet
        visible={queueOpen}
        title="播放队列"
        sub={
          remoteQueue.length > 0
            ? `${remoteQueueLengthLabel(remoteQueueIndex, remoteQueue.length)} 首`
            : `${player.queue.length} 首`
        }
        items={queueItems}
        selectedId={queueSelectedId}
        onClose={() => setQueueOpen(false)}
        onPick={item => {
          setQueueOpen(false);
          const idx = Number(item.id);
          if (remoteQueue.length > 0) {
            if (idx !== remoteQueueIndex) {
              void playRemoteSeedAt(idx);
            }
          } else if (idx !== player.index) {
            playTrack(idx, player.queue);
          }
        }}
      />

      {/* 歌词源选择：可用源（当前源勾选）+ 重新加载；复用通用 Sheet，不新增文件 */}
      <Sheet
        visible={lyricSheetOpen}
        title="歌词源"
        sub={song.title}
        items={lyricSheetItems}
        selectedId={lyricSelectedId}
        onClose={() => setLyricSheetOpen(false)}
        onPick={item => {
          void handleLyricSheetPick(item);
        }}
      />
    </View>
  );
}

/** 队列位置文案：当前第 n / 总数 */
function remoteQueueLengthLabel(index: number, total: number): string {
  return `${Math.max(0, index) + 1} / ${total}`;
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  flex: {
    flex: 1,
  },
  content: {
    paddingHorizontal: 20,
  },
  /* 无曲目居中安静空态 */
  emptyWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
    gap: 14,
  },
  emptyTitle: {
    marginTop: 10,
    fontSize: fontSize.f21,
    fontWeight: '900',
    color: colors.ink,
    textAlign: 'center',
  },
  emptySub: {
    fontSize: fontSize.f13,
    color: colors.muted,
    textAlign: 'center',
  },
  emptyBackBtn: {
    marginTop: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 22,
    paddingVertical: 12,
    borderRadius: radius.pill,
    backgroundColor: colors.brand,
    ...shadow.brand,
  },
  emptyBackBtnPressed: {
    opacity: 0.88,
    transform: [{scale: 0.97}],
  },
  emptyBackText: {
    fontSize: fontSize.f14,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingBottom: 6,
  },
  topCircle: {
    backgroundColor: '#8B8580',
    borderColor: '#8B8580',
  },
  discWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 18,
    marginBottom: 20,
  },
  disc: {
    // 宽高/圆角由 DiscArt 按屏宽内联覆盖（discSize，圆角 = discSize / 2）
    ...shadow.float,
  },
  title: {
    textAlign: 'center',
    fontSize: fontSize.f25,
    fontWeight: '900',
    color: colors.ink,
  },
  artist: {
    marginTop: 8,
    textAlign: 'center',
    fontSize: fontSize.f14,
    color: colors.muted,
  },
  errorBox: {
    marginTop: 14,
    marginHorizontal: 4,
    padding: 12,
    borderRadius: radius.m,
    backgroundColor: 'rgba(220,59,48,0.08)',
    borderWidth: 1,
    borderColor: 'rgba(220,59,48,0.28)',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  errorText: {
    flex: 1,
    fontSize: fontSize.f12,
    lineHeight: 18,
    color: colors.danger,
  },
  retryBtn: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: radius.pill,
    backgroundColor: colors.brand,
  },
  retryBtnPressed: {
    opacity: 0.75,
  },
  retryBtnText: {
    fontSize: fontSize.f12,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  lyricWrap: {
    marginTop: 20,
    // 固定视口：5 行 × lineHeight 26 = 130，取 140 居中留白；
    // active 仅靠字号/字重/颜色区分，不再顶动下方控制行
    height: 140,
    justifyContent: 'center',
    alignItems: 'center',
    overflow: 'hidden',
  },
  lyricLine: {
    textAlign: 'center',
    // idle 15 号 / active 18 号都在 26 行高内，切换时不产生行高跳变
    lineHeight: 26,
  },
  lyricIdle: {
    fontSize: fontSize.f15,
    color: colors.muted,
  },
  lyricActive: {
    fontSize: fontSize.f18,
    fontWeight: '900',
    color: colors.ink,
  },
  /* 无真实歌词时的空态容器：仍居中在固定 140 视口内，不改变既有布局尺寸 */
  lyricEmpty: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  lyricEmptyHint: {
    fontSize: fontSize.f11,
    color: colors.muted2,
  },
  seekRow: {
    marginTop: 22,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
  },
  timeText: {
    fontSize: fontSize.f11,
    color: colors.muted2,
    fontFamily: 'JetBrains Mono',
    flex: 0,
  },
  track: {
    flex: 1,
    height: 5,
    borderRadius: 3,
    backgroundColor: colors.surface3,
    overflow: 'hidden',
  },
  trackFill: {
    height: '100%',
    borderRadius: 3,
    backgroundColor: colors.brand,
  },
  controls: {
    marginTop: 20,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 8,
  },
  ctlBtn: {
    width: 42,
    height: 42,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playMain: {
    width: 70,
    height: 70,
    borderRadius: 35,
    backgroundColor: colors.brand,
    alignItems: 'center',
    justifyContent: 'center',
    ...shadow.brand,
  },
  playMainPressed: {
    transform: [{scale: 0.94}],
    opacity: 0.94,
  },
  bottomRow: {
    marginTop: 22,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
  },
  bottomAction: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingVertical: 6,
    paddingHorizontal: 4,
  },
  bottomActionPressed: {
    opacity: 0.6,
  },
  bottomActionText: {
    fontSize: fontSize.f13,
    fontWeight: '700',
  },
});
