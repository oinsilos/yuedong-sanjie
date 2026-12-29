/**
 * MusicScreen —— 主 Tab「听音」
 * 像素参考：app-ui/preview/03-music.png、13-music-playlists.png
 *           app.js viewMusic() + features.js 我的歌单横轨/加入歌单注入
 *
 * 真实音源链路：
 * - 音源插件全部由服务器下发（remoteSources → plugins-unified/plugins_manifest.json → vendor.js）；
 * - 进入页面自动同步（命中本地缓存时跳过下载）或提示先到「我的」页配置服务器；
 * - 搜索框 / 热门词触发 searchAll 并行搜索 17 个 MusicFree 插件；
 * - 点击结果行调用 resolveUrl 取真实播放链 → AppStore.playRemoteTrack → 全局 Video 播放；
 * - 保留 NOW PLAYING 卡、我的歌单横轨、添加到歌单 Sheet（mock 曲目列表替换为真实搜索结果区）。
 */
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  View,
  Text,
  ScrollView,
  StyleSheet,
  TextInput,
  Pressable,
  ActivityIndicator,
  Modal,
} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useNavigation} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withRepeat,
  withTiming,
  withDelay,
  Easing,
  cancelAnimation,
} from 'react-native-reanimated';
import {colors, radius, fontSize, fontFamily, shadow, layout} from '@/theme';
import type {
  Playlist,
  PlaylistTrack,
  RemoteTrackSeed,
  RootStackParamList,
  UnifiedSong,
} from '@/types';
import {useAppStore} from '@/store/AppStore';
import {usePlaybackProgress} from '@/services/playbackProgress';
import {
  Cover,
  prefetchCovers,
  Chip,
  SectionHeader,
  Sheet,
  YButton,
  Icon,
  showToast,
} from '@/components';
import type {SheetItem} from '@/components';
import {
  getServerConfig,
  isPlaceholderManifestUrl,
} from '@/services/remoteSources';
import {
  extractSongCover,
  hydratePluginsFromCache,
  isSynced,
  resolveUrl,
  searchAll,
  syncPluginsFromServer,
} from '@/services/musicHost/pluginStore';
import type {HostSearchError, HostSong} from '@/services/musicHost/pluginStore';

type RootNav = NativeStackNavigationProp<RootStackParamList>;
type SyncPhase = 'checking' | 'unconfigured' | 'syncing' | 'ready' | 'error';

const HOT_KEYWORDS = ['绿色', '晴天', '海阔天空', '无名之辈', '夏天的风', '起风了'];

/**
 * 音源展示名净化（仅 UI 层）：去掉「插件音源/统一插件」等前缀，
 * 以及 lx-allinone、mf-03 这类内部插件 id；净化后为空则不展示来源。
 */
function friendlySourceName(name?: string | null): string | undefined {
  let s = String(name ?? '').trim();
  if (!s) return undefined;
  s = s.replace(/^(插件音源|统一插件|音源插件)\s*[·:：\-]?\s*/, '').trim();
  const parts = s
    .split(/[\s/·,，|]+/)
    .filter(t => t && !/^(lx|mf)[-_]/i.test(t));
  s = parts.join(' ').trim();
  return s || undefined;
}

function formatDuration(sec?: number): string | undefined {
  if (!sec || !Number.isFinite(sec) || sec <= 0) return undefined;
  const total = Math.round(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function toUnifiedSong(song: HostSong, resolving = false): UnifiedSong {
  return {
    id: song.id,
    platform: song.pluginName,
    title: song.title,
    artist: song.artist,
    duration: song.duration,
    durationText: formatDuration(song.duration),
    ...(song.cover ? {cover: song.cover} : {}),
    coverRemote: song.cover,
    badge: resolving ? '正在取链…' : friendlySourceName(song.pluginName),
    ids: {pluginId: song.pluginId},
  };
}

/** 占位生成图链接特征（原型 text_to_image 服务会返回 “image is generating” 占位图） */
const PLACEHOLDER_COVER_RE = /text_to_image|image[ -]?generating|mchost\.guru\/api\/ide\/v1\/text_to_image/i;

/** 取可渲染的远程封面地址（仅 http/https；空串/相对地址/占位生成链接忽略） */
function coverUriOf(
  song?: {cover?: string; coverRemote?: string} | null,
): string | undefined {
  if (!song) return undefined;
  for (const candidate of [song.coverRemote, song.cover]) {
    if (typeof candidate !== 'string') continue;
    const trimmed = candidate.trim();
    if (!trimmed) continue;
    if (PLACEHOLDER_COVER_RE.test(trimmed)) continue;
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    if (trimmed.startsWith('//')) return `https:${trimmed}`;
  }
  return undefined;
}

/** 判断歌单曲目是否为真实可播放条目（插件远程种子或已下载本地文件） */
function isRealPlaylistTrack(t: PlaylistTrack): boolean {
  return Boolean((t.pluginId && t.raw) || t.localPath);
}

/** 取歌单封面：优先首条真实曲目的插件 raw 封面，其次歌曲远程封面；无则 undefined 走排版封面 */
function playlistCoverOf(tracks: PlaylistTrack[]): string | undefined {
  for (const t of tracks) {
    if (!isRealPlaylistTrack(t)) continue;
    const fromRaw = t.raw ? extractSongCover(t.raw) : undefined;
    const uri = fromRaw && !PLACEHOLDER_COVER_RE.test(fromRaw)
      ? fromRaw
      : coverUriOf(t.song);
    if (uri) return uri;
  }
  return undefined;
}

/** 歌单横轨卡片（Cover 支持真实 uri，无封面时走本地排版封面） */
function RailPlaylistCard({
  playlist,
  count,
  coverUri,
  onPress,
}: {
  playlist: Playlist;
  count: number;
  coverUri?: string;
  onPress?: (playlist: Playlist) => void;
}): React.ReactElement {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => onPress?.(playlist)}
      style={({pressed}) => [styles.railCard, pressed && styles.railCardPressed]}
    >
      <View style={styles.railCoverWrap}>
        <Cover
          title={playlist.name}
          seed={playlist.id}
          kind={playlist.kind === 'DISC' ? 'DISC' : 'MUSIC'}
          width="100%"
          height="100%"
          radius={radius.m}
          uri={coverUri}
        />
        <View style={styles.railCountBadge} pointerEvents="none">
          <Icon name="note" size={10} color="#FFFFFF" />
          <Text style={styles.railCountText}>{count}</Text>
        </View>
      </View>
      <Text style={styles.railTitle} numberOfLines={1}>
        {playlist.name}
      </Text>
      <Text style={styles.railDesc} numberOfLines={1}>
        {playlist.id === 'pl-like' || playlist.custom
          ? '我的歌单'
          : (playlist.owner ?? '歌单')}
      </Text>
    </Pressable>
  );
}

/** 搜索结果单曲行（与 TrackRow 同视觉，Cover 传真实封面 uri） */
function SongEqBar({
  delay,
  active,
}: {
  delay: number;
  active: boolean;
}): React.ReactElement {
  const height = useSharedValue(5);
  useEffect(() => {
    height.value = active
      ? withDelay(delay, withRepeat(withTiming(14, {duration: 450}), -1, true))
      : withTiming(5, {duration: 200});
  }, [active, delay, height]);
  const barStyle = useAnimatedStyle(() => ({height: height.value}));
  return (
    <Animated.View
      style={[styles.eqBar, barStyle, {backgroundColor: colors.brand}]}
    />
  );
}

function SongEqBars({active = true}: {active?: boolean}): React.ReactElement {
  return (
    <View style={styles.eqWrap}>
      <SongEqBar delay={0} active={active} />
      <SongEqBar delay={180} active={active} />
      <SongEqBar delay={360} active={active} />
    </View>
  );
}

function HostSongRow({
  song,
  index,
  playing = false,
  isAudible,
  coverUri,
  onPress,
  onAdd,
}: {
  song: UnifiedSong;
  index?: number;
  playing?: boolean;
  isAudible?: boolean;
  coverUri?: string;
  onPress?: () => void;
  onAdd?: () => void;
}): React.ReactElement {
  const audible = isAudible ?? playing;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({pressed}) => [
        styles.trRow,
        playing ? styles.trRowPlaying : null,
        pressed ? styles.trRowPressed : null,
      ]}
    >
      <View style={styles.trIndexCol}>
        {playing ? (
          <SongEqBars active={audible} />
        ) : index != null ? (
          <Text style={styles.trIndexText}>
            {String(index + 1).padStart(2, '0')}
          </Text>
        ) : null}
      </View>

      <View style={styles.trCover}>
        <Cover
          title={song.title}
          seed={song.id}
          kind="MUSIC"
          width="100%"
          height="100%"
          radius={12}
          uri={coverUri}
        />
      </View>

      <View style={styles.trMain}>
        <Text style={styles.trTitle} numberOfLines={1}>
          {song.title}
        </Text>
        <Text style={styles.trSub} numberOfLines={1}>
          {`${song.artist}${song.badge ? ` · ${song.badge}` : ''}`}
        </Text>
      </View>

      <View style={styles.trSide}>
        {song.durationText ? (
          <Text style={styles.trDur}>{song.durationText}</Text>
        ) : null}
        {onAdd ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="添加到歌单"
            hitSlop={6}
            onPress={onAdd}
            style={({pressed}) => [
              styles.trIconBtn,
              pressed && styles.trIconBtnPressed,
            ]}
          >
            <Icon name="list" size={17} color={colors.muted2} />
          </Pressable>
        ) : null}
        <View
          style={[styles.trPlayBtn, playing ? styles.trPlayBtnActive : null]}
          pointerEvents="none"
        >
          <Icon
            name={playing && audible ? 'pause' : 'play'}
            size={17}
            color={playing ? colors.brand : colors.muted}
          />
        </View>
      </View>
    </Pressable>
  );
}

/** NOW PLAYING 卡片左侧旋转唱片（播放中匀速旋转） */
function SpinningDisc({
  spinning,
  title,
  seed,
  uri,
}: {
  spinning: boolean;
  title: string;
  seed: string;
  uri?: string | null;
}): React.ReactElement {
  const rotation = useSharedValue(0);

  useEffect(() => {
    if (spinning) {
      rotation.value = withRepeat(
        withTiming(rotation.value + 360, {
          duration: 14000,
          easing: Easing.linear,
        }),
        -1,
        false,
      );
    } else {
      cancelAnimation(rotation);
    }
  }, [spinning, rotation]);

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{rotate: `${rotation.value}deg`}],
  }));

  return (
    <Animated.View style={[styles.discWrap, animatedStyle]}>
      <Cover
        title={title}
        seed={seed}
        kind="DISC"
        width={96}
        height={96}
        radius={48}
        uri={uri}
      />
    </Animated.View>
  );
}

export default function MusicScreen(): React.ReactElement {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<RootNav>();
  const {
    player,
    togglePlay,
    playRemoteTrack,
    remoteTrack,
    remoteStatus,
    playlists,
    getPlaylistTracks,
    addTrackToPlaylist,
    createPlaylist,
  } = useAppStore();

  const [syncPhase, setSyncPhase] = useState<SyncPhase>('checking');
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncNote, setSyncNote] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchedKeyword, setSearchedKeyword] = useState('');
  const [results, setResults] = useState<HostSong[]>([]);
  const [searchErrors, setSearchErrors] = useState<HostSearchError[]>([]);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [addSheetSong, setAddSheetSong] = useState<HostSong | null>(null);
  const [createVisible, setCreateVisible] = useState(false);
  const [createName, setCreateName] = useState('');

  const aliveRef = useRef(true);
  const searchSeqRef = useRef(0);
  const resolvingRef = useRef<string | null>(null);

  const runSync = useCallback(async (force = false) => {
    setSyncError(null);
    setSyncNote(null);
    try {
      const config = await getServerConfig();
      if (!aliveRef.current) return;
      if (
        config.isPlaceholder ||
        isPlaceholderManifestUrl(config.manifestUrl)
      ) {
        setSyncPhase('unconfigured');
        return;
      }
      setSyncPhase('syncing');
      const result = await syncPluginsFromServer(force);
      if (!aliveRef.current) return;
      setSyncPhase('ready');
      // 仅保留「有音源被跳过」这一用户可理解的概括，不展示插件 id 与数量明细
      const hasFailure =
        result.failed.length > 0 || (result.lx?.failed?.length ?? 0) > 0;
      setSyncNote(hasFailure ? '部分音源加载失败，已自动跳过' : null);
    } catch (err) {
      if (!aliveRef.current) return;
      const message = err instanceof Error ? err.message : String(err);
      // 同步失败时尝试本地缓存兜底（离线仍可搜索已缓存音源）
      const cached = await hydratePluginsFromCache().catch(() => null);
      if (!aliveRef.current) return;
      if (cached && cached.loaded > 0) {
        setSyncPhase('ready');
        setSyncError(message);
        setSyncNote(
          (cached.lx?.failed?.length ?? 0) > 0
            ? '部分音源加载失败，已自动跳过'
            : null,
        );
      } else {
        setSyncPhase('error');
        setSyncError(message);
      }
    }
  }, []);

  /* 进入页面：检查服务器配置，已配置则自动同步（缓存命中不重下 vendor.js） */
  useEffect(() => {
    aliveRef.current = true;
    (async () => {
      const config = await getServerConfig();
      if (!aliveRef.current) return;
      if (
        config.isPlaceholder ||
        isPlaceholderManifestUrl(config.manifestUrl)
      ) {
        setSyncPhase('unconfigured');
        return;
      }
      runSync(false);
    })();
    return () => {
      aliveRef.current = false;
      searchSeqRef.current += 1;
    };
  }, [runSync]);

  const doSearch = useCallback(
    async (keyword?: string) => {
      const q = (keyword ?? query).trim();
      if (!q) {
        showToast('请输入歌曲 / 歌手名', 'danger');
        return;
      }
      if (!isSynced()) {
        showToast('音源还在准备中，请稍后再试', 'danger');
        return;
      }
      setQuery(q);
      const seq = searchSeqRef.current + 1;
      searchSeqRef.current = seq;
      setSearching(true);
      setSearchedKeyword(q);
      setResults([]);
      setSearchErrors([]);
      try {
        const res = await searchAll(q, 1);
        if (!aliveRef.current || seq !== searchSeqRef.current) return;
        setResults(res.songs);
        setSearchErrors(res.errors);
        if (res.songs.length === 0) {
          showToast(
            res.errors.length > 0
              ? '音源搜索失败，请稍后重试'
              : `未找到「${q}」相关歌曲`,
            'danger',
          );
        }
      } catch (err) {
        if (!aliveRef.current || seq !== searchSeqRef.current) return;
        setSearchErrors([
          {
            pluginId: 'host',
            pluginName: '搜索宿主',
            message: err instanceof Error ? err.message : String(err),
          },
        ]);
      } finally {
        if (aliveRef.current && seq === searchSeqRef.current) {
          setSearching(false);
        }
      }
    },
    [query],
  );

  const handlePlaySong = useCallback(
    async (hostSong: HostSong) => {
      if (resolvingRef.current) {
        showToast('正在准备上一首，请稍候');
        return;
      }
      resolvingRef.current = hostSong.id;
      setResolvingId(hostSong.id);
      try {
        const stream = await resolveUrl(hostSong, 'standard');
        if (!aliveRef.current) return;
        // 当前搜索结果作为远程播放队列，供播放器切歌 / 队列弹层使用
        const queue: RemoteTrackSeed[] = results.map(h => ({
          song: toUnifiedSong(h),
          pluginId: h.pluginId,
          pluginName: h.pluginName,
          raw: h.raw,
          quality: 'standard',
        }));
        const queueIndex = results.findIndex(h => h.id === hostSong.id);
        playRemoteTrack(
          {
            song: toUnifiedSong(hostSong),
            url: stream.url,
            headers: stream.headers,
            userAgent: stream.userAgent,
            pluginId: hostSong.pluginId,
            pluginName: hostSong.pluginName,
            quality: 'standard',
            raw: hostSong.raw,
            resolvedBy: stream.resolvedBy,
            resolvedSource: stream.resolvedSource,
          },
          queue,
          queueIndex >= 0 ? queueIndex : 0,
        );
        showToast(`开始播放：${hostSong.title}`);
      } catch {
        if (aliveRef.current) {
          showToast('播放失败，请换一首或稍后再试', 'danger');
        }
      } finally {
        resolvingRef.current = null;
        if (aliveRef.current) setResolvingId(null);
      }
    },
    [playRemoteTrack, results],
  );

  /* 搜索结果到达后预热前 12 张真实封面（失败静默，RN Image 仍由原生线程池加载） */
  useEffect(() => {
    if (results.length === 0) return;
    const uris = results
      .map(item => coverUriOf({cover: item.cover}))
      .filter((u): u is string => Boolean(u))
      .slice(0, 12);
    if (uris.length > 0) prefetchCovers(uris, 4);
  }, [results]);

  /** 歌单真实曲目数（仅统计插件种子 / 本地文件等真实条目，保证计数与列表一致） */
  const realCountOf = useCallback(
    (id: string): number =>
      getPlaylistTracks(id).filter(isRealPlaylistTrack).length,
    [getPlaylistTracks],
  );

  /**
   * 「我的歌单」横轨只展示真实存在的歌单：
   * 固定「我喜欢的音乐」+ 用户自建 + 已含真实曲目的内置歌单；
   * 0 首的假内置歌单（深夜单曲循环等原型数据）不上横轨。
   */
  const railPlaylists = useMemo(() => {
    const like = playlists.find(p => p.id === 'pl-like');
    const customs = playlists.filter(p => p.custom);
    const usedBuiltins = playlists.filter(
      p => !p.custom && p.id !== 'pl-like' && realCountOf(p.id) > 0,
    );
    const out: Playlist[] = [];
    const seen = new Set<string>();
    [like, ...customs, ...usedBuiltins].forEach(p => {
      if (p && !seen.has(p.id)) {
        seen.add(p.id);
        out.push(p);
      }
    });
    return out;
  }, [playlists, realCountOf]);

  /* 横轨歌单封面预热（失败静默） */
  useEffect(() => {
    const uris = railPlaylists
      .map(p => playlistCoverOf(getPlaylistTracks(p.id)))
      .filter((u): u is string => Boolean(u))
      .slice(0, 8);
    if (uris.length > 0) prefetchCovers(uris, 4);
  }, [railPlaylists, getPlaylistTracks]);

  /** 新建歌单：复用 store.createPlaylist（AsyncStorage 持久化），创建后进入详情 */
  const openCreatePlaylist = useCallback((): void => {
    setCreateName('');
    setCreateVisible(true);
  }, []);

  const confirmCreatePlaylist = useCallback((): void => {
    const created = createPlaylist(createName);
    setCreateVisible(false);
    setCreateName('');
    showToast(`歌单「${created.name}」已创建`, 'book');
    navigation.navigate('PlaylistDetail', {id: created.id});
  }, [createName, createPlaylist, navigation]);

  // 添加到歌单 Sheet：我的歌单（含自建/已有真实曲目）优先，其余内置歌单在后；均保存真实曲目
  const orderedPlaylists = useMemo(() => {
    const mine = playlists.filter(
      p => p.id === 'pl-like' || Boolean(p.custom) || realCountOf(p.id) > 0,
    );
    const mineIdsSet = new Set(mine.map(p => p.id));
    return [...mine, ...playlists.filter(p => !mineIdsSet.has(p.id))];
  }, [playlists, realCountOf]);

  const addPlaylistItems: SheetItem[] = orderedPlaylists.map(p => ({
    id: p.id,
    name: p.name,
    // 计数取歌单内真实曲目条数，不使用原型 playlists.count（如 pl-like 假 128）
    sub: `${getPlaylistTracks(p.id).length} 首`,
    tone: 'book',
  }));

  // 当前曲目：远程插件曲目优先，其次本地播放队列（用户点歌 / 歌单 / MiniPlayer 链路）
  const playerNowSong =
    player.index >= 0 ? player.queue[player.index] : undefined;
  const nowSong = remoteTrack?.song ?? playerNowSong;
  const hasNow = Boolean(nowSong);
  const nowIsLocal = Boolean(remoteTrack?.local);
  // 封面统一走 http(s) 归一过滤；本地队列曲目的非 URL 封面标识会被忽略并回退排版底
  const nowCoverUri = nowSong
    ? coverUriOf({
        cover: nowSong.cover,
        coverRemote: nowSong.coverRemote,
      })
    : undefined;
  const nowTitle = nowSong?.title ?? '';
  const nowSeed = nowSong?.id ?? 'now-playing-empty';
  // 副标题只保留歌手与用户可理解的「本地文件」/净化后的来源名；无曲目时为空态文案
  const nowSourceName = friendlySourceName(remoteTrack?.pluginName);
  const nowArtist = nowSong
    ? [
        nowSong.artist,
        remoteTrack ? (nowIsLocal ? '本地文件' : nowSourceName) : undefined,
      ]
        .filter(Boolean)
        .join(' · ')
    : '';
  const nowSpinning =
    player.playing && !(remoteTrack && remoteStatus === 'error');

  // 卡片底部细进度条：远程曲目优先订阅高频 playbackProgress 外部 Store
  // （未接入时回退 AppStore player 进度）；本地/示例曲目直接用 player
  const liveProgress = usePlaybackProgress();
  const progressCurrent = remoteTrack
    ? liveProgress.current > 0 || liveProgress.duration > 0
      ? liveProgress.current
      : player.current
    : player.current;
  const progressDuration = remoteTrack
    ? liveProgress.duration > 0
      ? liveProgress.duration
      : player.duration
    : player.duration;
  const nowProgressPercent =
    progressDuration > 0
      ? Math.max(0, Math.min(1, progressCurrent / progressDuration))
      : 0;

  return (
    <View style={styles.root}>
      <ScrollView
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          styles.content,
          {paddingTop: insets.top + 12},
        ]}
      >
        {/* ---------------- 标题行 ---------------- */}
        <View style={styles.header}>
          <View style={styles.titleRow}>
            <View style={styles.titleBar} />
            <Text style={styles.title}>听音</Text>
          </View>
        </View>

        {/* ---------------- 正在播放卡 ---------------- */}
        {hasNow ? (
          /* 有真实当前曲目：整块可点进全屏播放器，保留播放钮与进度条 */
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="打开全屏播放器"
            onPress={() => {
              navigation.navigate('MusicPlayer');
            }}
            style={({pressed}) => [
              styles.nowCard,
              pressed && styles.nowCardPressed,
            ]}
          >
            <SpinningDisc
              spinning={nowSpinning}
              title={nowTitle}
              seed={nowSeed}
              uri={nowCoverUri}
            />
            <View style={styles.nowInfo}>
              <Text style={styles.nowTitle} numberOfLines={1}>
                {nowTitle}
              </Text>
              <Text style={styles.nowArtist} numberOfLines={2}>
                {nowArtist}
              </Text>
            </View>

            {/* 卡片右侧播放/暂停小按钮：子 Pressable 优先响应，不会触发外层跳转 */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={player.playing ? '暂停' : '播放'}
              hitSlop={8}
              onPress={() => {
                togglePlay();
              }}
              style={({pressed}) => [
                styles.nowPlayBtn,
                pressed && styles.nowPlayBtnPressed,
              ]}
            >
              <Icon
                name={player.playing ? 'pause' : 'play'}
                size={20}
                color={colors.music}
              />
            </Pressable>

            {/* 卡片底部细进度条（纯展示，不拦截触摸） */}
            <View style={styles.nowProgressTrack} pointerEvents="none">
              <View
                style={[
                  styles.nowProgressFill,
                  {width: `${nowProgressPercent * 100}%`},
                ]}
              />
            </View>
          </Pressable>
        ) : (
          /* 无真实曲目：安静占位卡（不可导航、无播放钮/进度条），不显示写死的假曲 */
          <View style={[styles.nowCard, styles.nowCardEmpty]}>
            <Cover
              title="音乐"
              seed="now-playing-empty"
              kind="MUSIC"
              width={72}
              height={72}
              radius={18}
            />
            <View style={styles.nowInfo}>
              <Text style={styles.nowTitle} numberOfLines={1}>
                今天想听什么
              </Text>
              <Text style={styles.nowArtist} numberOfLines={2}>
                搜索歌曲，或从歌单开始
              </Text>
            </View>
          </View>
        )}

        {/* ---------------- 搜索框 ---------------- */}
        <View style={styles.searchRow}>
          <View style={styles.searchBox}>
            <Icon name="search" size={17} color={colors.muted2} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="搜索歌曲 / 歌手，如 绿色"
              placeholderTextColor={colors.muted2}
              returnKeyType="search"
              autoCapitalize="none"
              autoCorrect={false}
              onSubmitEditing={() => {
                doSearch();
              }}
              style={styles.searchInput}
            />
            {query.length > 0 ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="清空搜索"
                hitSlop={8}
                onPress={() => setQuery('')}
              >
                <Icon name="close" size={15} color={colors.muted2} />
              </Pressable>
            ) : null}
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="搜索"
            disabled={searching || syncPhase === 'syncing'}
            onPress={() => {
              doSearch();
            }}
            style={({pressed}) => [
              styles.searchBtn,
              pressed && styles.searchBtnPressed,
              (searching || syncPhase === 'syncing') && styles.searchBtnDisabled,
            ]}
          >
            {searching ? (
              <ActivityIndicator size="small" color="#FFFFFF" />
            ) : (
              <Text style={styles.searchBtnText}>搜索</Text>
            )}
          </Pressable>
        </View>

        {/* ---------------- 音源同步状态 ---------------- */}
        {syncPhase === 'checking' ? (
          <View style={styles.noticeCard}>
            <View style={styles.noticeRow}>
              <ActivityIndicator size="small" color={colors.music} />
              <Text style={styles.noticeText}>正在检查音源配置…</Text>
            </View>
          </View>
        ) : syncPhase === 'unconfigured' ? (
          <View style={styles.noticeCard}>
            <Text style={styles.noticeTitle}>音源还未准备好</Text>
            <Text style={styles.noticeText}>
              请到「我的」添加音源服务器地址，保存后即可搜索试听。
            </Text>
            <YButton
              title="去「我的」配置"
              icon="server"
              size="sm"
              tone="music"
              style={styles.noticeBtn}
              onPress={() => navigation.navigate('Main', {screen: 'me'})}
            />
          </View>
        ) : syncPhase === 'syncing' ? (
          <View style={styles.noticeCard}>
            <View style={styles.noticeRow}>
              <ActivityIndicator size="small" color={colors.music} />
              <Text style={styles.noticeText}>正在更新音源…</Text>
            </View>
          </View>
        ) : syncPhase === 'error' ? (
          <View style={styles.noticeCard}>
            <Text style={styles.noticeTitle}>音源更新失败</Text>
            <Text style={styles.noticeText}>
              请检查网络或服务器地址后重试。
            </Text>
            <YButton
              title="重试同步"
              icon="download"
              size="sm"
              tone="music"
              style={styles.noticeBtn}
              onPress={() => {
                runSync(false);
              }}
            />
          </View>
        ) : (
          <>
            {/* 手动刷新入口已收敛到「在线搜索」标题行右侧，这里仅保留刷新失败提示 */}
            {syncError ? (
              <View style={styles.warnRow}>
                <Text style={styles.warnText} numberOfLines={2}>
                  音源刷新失败，当前可先使用已缓存的音源。
                </Text>
                <Pressable
                  accessibilityRole="button"
                  hitSlop={6}
                  onPress={() => {
                    runSync(false);
                  }}
                >
                  <Text style={styles.resyncText}>重试</Text>
                </Pressable>
              </View>
            ) : null}
            {syncNote ? (
              <Text style={styles.syncNote}>{syncNote}</Text>
            ) : null}
          </>
        )}

        {/* ---------------- 搜索区 ---------------- */}
        {/* 标题行：右侧为收敛后的安静版「刷新音源」入口（复用 runSync 强制同步） */}
        <View style={styles.searchSectionHead}>
          <View style={styles.searchSectionTitleRow}>
            <View
              style={[styles.searchSectionBar, {backgroundColor: colors.music}]}
            />
            <Text style={styles.searchSectionTitle}>在线搜索</Text>
          </View>
          {syncPhase === 'syncing' || syncPhase === 'checking' ? (
            <View
              style={styles.resyncQuiet}
              accessibilityRole="text"
              accessibilityLabel="音源同步中"
            >
              <ActivityIndicator size="small" color={colors.muted} />
              <Text style={styles.resyncQuietText}>
                {syncPhase === 'checking' ? '检查中…' : '同步中…'}
              </Text>
            </View>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="刷新音源"
              hitSlop={8}
              disabled={searching}
              onPress={() => {
                runSync(true);
              }}
              style={({pressed}) => [
                styles.resyncQuiet,
                pressed && styles.resyncQuietPressed,
                searching && styles.resyncQuietDisabled,
              ]}
            >
              <Text style={styles.resyncQuietText}>刷新音源</Text>
            </Pressable>
          )}
        </View>

        {!searchedKeyword ? (
          <>
            <Text style={styles.hotLabel}>热门搜索</Text>
            <View style={styles.hotRow}>
              {HOT_KEYWORDS.map(k => (
                <Chip
                  key={k}
                  label={k}
                  active={false}
                  onPress={() => {
                    setQuery(k);
                    doSearch(k);
                  }}
                />
              ))}
            </View>
          </>
        ) : (
          <>
            <View style={styles.resultHead}>
              <Text style={styles.resultTitle} numberOfLines={1}>
                {`"${searchedKeyword}" 的搜索结果`}
              </Text>
              <Text style={styles.resultCount}>
                {searching ? '搜索中…' : `${results.length} 首`}
              </Text>
            </View>

            {searchErrors.length > 0 && !searching ? (
              <Text style={styles.searchErrText} numberOfLines={2}>
                部分音源暂时不可用，已为你呈现其他结果。
              </Text>
            ) : null}

            {searching ? (
              <View style={styles.searchingBox}>
                <ActivityIndicator size="small" color={colors.music} />
                <Text style={styles.hintText}>正在搜索…</Text>
              </View>
            ) : results.length === 0 ? (
              <View style={styles.emptyBox}>
                <Text style={styles.hintText}>
                  {`没有搜到「${searchedKeyword}」，换个关键词试试`}
                </Text>
              </View>
            ) : (
              <View style={styles.trackList}>
                {results.map((s, i) => {
                  const unified = toUnifiedSong(s, resolvingId === s.id);
                  const isCurrent = remoteTrack?.song.id === s.id;
                  const isPlaying = isCurrent && player.playing;
                  return (
                    <HostSongRow
                      key={s.id}
                      song={unified}
                      index={i}
                      playing={isPlaying}
                      isAudible={
                        isPlaying && remoteStatus !== 'loading'
                      }
                      coverUri={coverUriOf({cover: s.cover})}
                      onPress={() => {
                        handlePlaySong(s);
                      }}
                      onAdd={() => setAddSheetSong(s)}
                    />
                  );
                })}
              </View>
            )}
          </>
        )}

        {/* ---------------- 我的歌单横轨（真实歌单 + 新建入口） ---------------- */}
        <SectionHeader
          title="我的歌单"
          accent={colors.music}
          actionText="全部"
          onAction={() => navigation.navigate('Playlists', {tab: 'mine'})}
        />
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.railContent}
        >
          {railPlaylists.map(p => {
            const tracks = getPlaylistTracks(p.id);
            return (
              <RailPlaylistCard
                key={p.id}
                playlist={p}
                count={tracks.filter(isRealPlaylistTrack).length}
                coverUri={playlistCoverOf(tracks)}
                onPress={pl =>
                  navigation.navigate('PlaylistDetail', {id: pl.id})
                }
              />
            );
          })}

          {/* 新建歌单：弹窗命名后调用 store.createPlaylist 并进入详情 */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="新建歌单"
            onPress={openCreatePlaylist}
            style={({pressed}) => [
              styles.railCreateCard,
              pressed && styles.railCreateCardPressed,
            ]}
          >
            <View style={styles.railCreateIcon}>
              <Icon name="spark" size={22} color={colors.music} />
            </View>
            <Text style={styles.railCreateText}>新建歌单</Text>
          </Pressable>
        </ScrollView>

        {/* 空态引导：还没有任何真实歌单歌曲时，提示去搜索并加入我喜欢 */}
        {railPlaylists.every(p => realCountOf(p.id) === 0) ? (
          <Pressable
            accessibilityRole="button"
            style={styles.railGuide}
            onPress={() => {
              // 聚焦本页顶部搜索框（滚动由 ScrollView 处理；这里仅给轻提示引导）
              showToast('在上方搜索歌曲，点结果行右侧图标即可加入歌单', 'music');
            }}
          >
            <Icon name="search" size={14} color={colors.muted} />
            <Text style={styles.railGuideText}>
              还没有收藏歌曲，搜索《绿色》试试，加入「我喜欢的音乐」
            </Text>
          </Pressable>
        ) : null}
      </ScrollView>

      {/* ---------------- 添加到歌单 Sheet ---------------- */}
      <Sheet
        visible={addSheetSong !== null}
        title="添加到歌单"
        sub={addSheetSong?.title}
        items={addPlaylistItems}
        onClose={() => setAddSheetSong(null)}
        onPick={item => {
          const target = addSheetSong;
          setAddSheetSong(null);
          if (!target) return;
          const exists = getPlaylistTracks(item.id).some(
            t => t.song.id === target.id,
          );
          if (exists) {
            showToast(`「${target.title}」已在 ${item.name} 中`);
            return;
          }
          const ok = addTrackToPlaylist(item.id, {
            song: toUnifiedSong(target),
            pluginId: target.pluginId,
            pluginName: target.pluginName,
            raw: target.raw,
            quality: 'standard',
          });
          if (ok) {
            showToast(`已把「${target.title}」加入 ${item.name}`, 'book');
          } else {
            showToast(`保存到 ${item.name} 失败，请确认歌单存在`, 'danger');
          }
        }}
      />

      {/* ---------------- 新建歌单小弹窗 ---------------- */}
      <Modal
        visible={createVisible}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setCreateVisible(false)}
      >
        <Pressable
          style={styles.createMask}
          onPress={() => setCreateVisible(false)}
        >
          <Pressable style={styles.createCard} onPress={() => undefined}>
            <Text style={styles.createTitle}>新建歌单</Text>
            <TextInput
              value={createName}
              onChangeText={setCreateName}
              placeholder="给歌单起个名字，如：通勤摇滚"
              placeholderTextColor={colors.muted2}
              maxLength={20}
              autoFocus
              style={styles.createInput}
              onSubmitEditing={confirmCreatePlaylist}
            />
            <View style={styles.createActions}>
              <YButton
                title="取消"
                variant="ghost"
                style={styles.createBtn}
                onPress={() => setCreateVisible(false)}
              />
              <YButton
                title="创建"
                style={styles.createBtn}
                onPress={confirmCreatePlaylist}
              />
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  content: {
    paddingHorizontal: 18,
    // 底部预留：悬浮 MiniPlayer 高 58（layout.miniPlayerHeight）+ Tab 栏与呼吸间距 108，
    // 保证最后一张歌单卡 / 搜索结果行不被 MiniPlayer + TabBar 遮挡
    paddingBottom: layout.miniPlayerHeight + 108,
  },

  /* 标题 */
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    marginTop: 2,
    marginBottom: 14,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 0,
  },
  titleBar: {
    width: 4,
    height: 19,
    borderRadius: 2,
    backgroundColor: colors.brand,
  },
  title: {
    fontSize: fontSize.f25,
    fontWeight: '900',
    color: colors.ink,
    letterSpacing: 0.5,
  },

  /* 正在播放卡 */
  nowCard: {
    marginTop: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    padding: 16,
    paddingBottom: 20,
    borderRadius: radius.l,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.musicSoft,
    ...shadow.card,
  },
  nowCardPressed: {
    opacity: 0.96,
  },
  /* 无曲目占位卡：弱化描边/阴影，保持与播放卡同高同布局 */
  nowCardEmpty: {
    borderColor: colors.line,
    shadowOpacity: 0,
    elevation: 0,
  },
  discWrap: {
    width: 96,
    height: 96,
    borderRadius: 48,
    flex: 0,
  },
  nowInfo: {
    flex: 1,
    minWidth: 0,
  },
  nowTitle: {
    fontSize: fontSize.f21,
    fontWeight: '900',
    color: colors.ink,
  },
  nowArtist: {
    marginTop: 6,
    fontSize: fontSize.f12,
    lineHeight: 18,
    color: colors.muted,
  },
  /* 卡片右侧圆形播放/暂停小按钮（绿色主题） */
  nowPlayBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    flex: 0,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.musicSoft,
  },
  nowPlayBtnPressed: {
    opacity: 0.85,
  },
  /* 卡片底部细进度条（绝对定位贴底，不参与布局） */
  nowProgressTrack: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 7,
    height: 3,
    borderRadius: 2,
    backgroundColor: colors.lineSoft,
    overflow: 'hidden',
  },
  nowProgressFill: {
    height: '100%',
    borderRadius: 2,
    backgroundColor: colors.music,
  },

  /* 搜索框 */
  searchRow: {
    marginTop: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  searchBox: {
    flex: 1,
    minWidth: 0,
    height: 46,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    paddingVertical: 0,
    paddingHorizontal: 0,
    fontSize: fontSize.f14,
    color: colors.ink,
  },
  searchBtn: {
    height: 46,
    minWidth: 72,
    paddingHorizontal: 16,
    borderRadius: radius.pill,
    backgroundColor: colors.music,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchBtnPressed: {
    opacity: 0.8,
  },
  searchBtnDisabled: {
    opacity: 0.55,
  },
  searchBtnText: {
    fontSize: fontSize.f14,
    fontWeight: '800',
    color: '#FFFFFF',
  },

  /* 同步状态卡 */
  noticeCard: {
    marginTop: 12,
    padding: 14,
    borderRadius: radius.m,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    gap: 8,
  },
  noticeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  noticeTitle: {
    fontSize: fontSize.f14,
    fontWeight: '900',
    color: colors.ink,
  },
  noticeText: {
    flex: 1,
    fontSize: fontSize.f12,
    lineHeight: 19,
    color: colors.muted,
  },
  noticeBtn: {
    alignSelf: 'flex-start',
  },
  /* 在线搜索标题行（与 SectionHeader 同视觉，右侧挂安静版音源刷新入口） */
  searchSectionHead: {
    marginTop: 26,
    marginBottom: 13,
    marginHorizontal: 2,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  searchSectionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 1,
  },
  searchSectionBar: {
    width: 4,
    height: 17,
    borderRadius: 2,
  },
  searchSectionTitle: {
    fontSize: fontSize.f19,
    fontWeight: '900',
    color: colors.ink,
    letterSpacing: 0.2,
    flexShrink: 1,
  },
  resyncQuiet: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    flexShrink: 0,
    paddingVertical: 4,
    paddingHorizontal: 6,
  },
  resyncQuietPressed: {
    opacity: 0.6,
  },
  resyncQuietDisabled: {
    opacity: 0.5,
  },
  resyncQuietText: {
    fontSize: fontSize.f12,
    fontWeight: '600',
    color: colors.muted,
  },
  resyncText: {
    fontSize: fontSize.f12,
    fontWeight: '800',
    color: colors.brand,
  },
  warnRow: {
    marginTop: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  warnText: {
    flex: 1,
    fontSize: fontSize.f11,
    lineHeight: 17,
    color: colors.warn,
  },
  syncNote: {
    marginTop: 6,
    fontSize: fontSize.f11,
    color: colors.muted2,
  },

  /* 热门搜索 / 结果 */
  hotLabel: {
    marginTop: 10,
    fontSize: fontSize.f12,
    fontWeight: '800',
    color: colors.muted,
  },
  hotRow: {
    marginTop: 8,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 9,
  },
  hintText: {
    marginTop: 12,
    fontSize: fontSize.f12,
    lineHeight: 19,
    color: colors.muted,
  },
  resultHead: {
    marginTop: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  resultTitle: {
    flex: 1,
    fontSize: fontSize.f14,
    fontWeight: '800',
    color: colors.ink,
  },
  resultCount: {
    fontSize: fontSize.f12,
    fontWeight: '700',
    color: colors.muted2,
    fontFamily: fontFamily.mono,
  },
  searchErrText: {
    marginTop: 6,
    fontSize: fontSize.f11,
    lineHeight: 17,
    color: colors.warn,
  },
  searchingBox: {
    marginTop: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  emptyBox: {
    marginTop: 6,
  },

  /* 歌单横轨 */
  railContent: {
    paddingRight: 18,
    gap: 13,
  },
  railCard: {
    width: 148,
    flex: 0,
  },
  railCardPressed: {
    opacity: 0.94,
  },
  railCoverWrap: {
    width: '100%',
    aspectRatio: 1,
    borderRadius: radius.m,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface2,
  },
  railCountBadge: {
    position: 'absolute',
    top: 7,
    right: 7,
    height: 20,
    paddingHorizontal: 7,
    borderRadius: 7,
    backgroundColor: 'rgba(8,10,8,0.62)',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  railCountText: {
    color: '#FFFFFF',
    fontFamily: 'JetBrains Mono',
    fontSize: 9.5,
    fontWeight: '700',
  },
  railTitle: {
    marginTop: 9,
    fontSize: fontSize.f13,
    fontWeight: '800',
    lineHeight: 18,
    color: colors.ink,
  },
  railDesc: {
    marginTop: 3,
    fontSize: 10.5,
    color: colors.muted,
  },
  railCreateCard: {
    width: 148,
    aspectRatio: 1,
    borderRadius: radius.l,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: 'rgba(151,160,173,0.65)',
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  railCreateCardPressed: {
    backgroundColor: colors.surface2,
    borderColor: colors.music,
  },
  railCreateIcon: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: colors.musicSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  railCreateText: {
    fontSize: fontSize.f13,
    fontWeight: '800',
    color: colors.muted,
  },
  railGuide: {
    marginTop: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: radius.m,
    backgroundColor: colors.musicSoft,
  },
  railGuideText: {
    flex: 1,
    fontSize: fontSize.f11,
    lineHeight: 17,
    color: colors.muted,
  },

  /* 新建歌单弹窗 */
  createMask: {
    flex: 1,
    backgroundColor: 'rgba(8,10,8,0.45)',
    justifyContent: 'center',
    paddingHorizontal: 34,
  },
  createCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.l,
    padding: 22,
  },
  createTitle: {
    fontSize: fontSize.f18,
    fontWeight: '900',
    color: colors.ink,
    marginBottom: 16,
  },
  createInput: {
    height: 46,
    borderRadius: radius.m,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface2,
    paddingHorizontal: 14,
    fontSize: fontSize.f14,
    color: colors.ink,
  },
  createActions: {
    marginTop: 18,
    flexDirection: 'row',
    gap: 12,
  },
  createBtn: {
    flex: 1,
  },

  /* 曲目 */
  trackList: {
    marginTop: 8,
  },

  /* 搜索结果行（与 TrackRow 同视觉） */
  eqWrap: {
    height: 14,
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 2,
    justifyContent: 'center',
  },
  eqBar: {
    width: 3,
    borderRadius: 2,
  },
  trRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 9,
    paddingHorizontal: 8,
    borderRadius: radius.m,
  },
  trRowPlaying: {
    backgroundColor: colors.brandSoft,
  },
  trRowPressed: {
    backgroundColor: colors.surface2,
  },
  trIndexCol: {
    width: 26,
    alignItems: 'center',
    justifyContent: 'center',
    flex: 0,
  },
  trIndexText: {
    fontFamily: 'JetBrains Mono',
    fontSize: fontSize.f12,
    color: colors.muted2,
    textAlign: 'center',
  },
  trCover: {
    width: 48,
    height: 48,
    borderRadius: 12,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface2,
    flex: 0,
  },
  trMain: {
    flex: 1,
    minWidth: 0,
  },
  trTitle: {
    fontSize: fontSize.f14,
    fontWeight: '700',
    color: colors.ink,
  },
  trSub: {
    marginTop: 3,
    fontSize: 11.5,
    color: colors.muted,
  },
  trSide: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 0,
  },
  trDur: {
    fontFamily: 'JetBrains Mono',
    fontSize: 10.5,
    color: colors.muted2,
    marginRight: 2,
  },
  trIconBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  trIconBtnPressed: {
    transform: [{scale: 0.86}],
    backgroundColor: colors.brandSoft,
  },
  trPlayBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'transparent',
  },
  trPlayBtnActive: {
    borderColor: 'rgba(201,58,34,0.32)',
    backgroundColor: 'rgba(201,58,34,0.08)',
  },
});
