/**
 * SearchScreen —— 全局搜索覆盖屏（路由 Search，无必填参数，可从任意入口独立进入）
 *
 * 数据流：影视走在线影视源（searchVodWithFallback 自动换源），
 * 失败时回退本地 mock 并展示友好提示；音乐 / 小说优先在线源，失败回退本地示例。
 * 点击真实影视结果 -> VodDetail（传 vodId/sourceApi，详情从 vodCache 读取）。
 */
import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {
  View,
  Text,
  TextInput,
  ScrollView,
  FlatList,
  Pressable,
  StyleSheet,
  ActivityIndicator,
} from 'react-native';
import {useNavigation} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {colors, fontSize, radius} from '@/theme';
import type {RootStackParamList, UnifiedSong} from '@/types';
import {ALL_SONGS, mockData} from '@/data/mock';
import {useAppStore} from '@/store/AppStore';
import {Chip, Cover, Icon, Tag, prefetchCovers, showToast} from '@/components';
import type {IconName} from '@/components';
import {
  ensureVodSources,
  parsePlayUrl,
  searchVodWithFallback,
  VodApiError,
} from '@/services/vodApi';
import type {MaccmsItem, VodSourceApi} from '@/services/vodApi';
import type {BookSearchResultItem} from '@/services/book/bookApi';
import {searchBooks} from '@/services/book/bookApi';
import {
  hydratePluginsFromCache,
  isSynced,
  resolveUrl,
  searchAll,
} from '@/services/musicHost/pluginStore';
import type {HostSong} from '@/services/musicHost/pluginStore';
import {cacheVod} from '@/services/vodCache';
import {CircleButton} from './widgets';

type Nav = NativeStackNavigationProp<RootStackParamList>;
type SearchTab = 'vod' | 'music' | 'book';

const HOT_WORDS = [
  '明日乐园',
  '绿色',
  '史上最强炼气期',
  '我家的熊孩子',
  '无上神帝',
  '晴天',
  '盘龙斗罗',
  '炼气十万年',
];

const CATEGORIES: Array<{key: SearchTab; label: string}> = [
  {key: 'vod', label: '影视'},
  {key: 'music', label: '音乐'},
  {key: 'book', label: '小说'},
];

interface QuickEntry {
  key: string;
  label: string;
  icon: IconName;
  onPress: () => void;
}

/**
 * 结果 FlatList 的展平描述符：
 * 每个 tab 同一时刻只有一组纵向结果，把加载态/空态/离线 banner 与各域行
 * 统一成一个数组交给 FlatList 虚拟化，分组 UI 与 handler 保持不变。
 */
type SearchListItem =
  | {
      key: string;
      kind: 'state';
      loading: boolean;
      color: string;
      text: string;
    }
  | {key: string; kind: 'banner'; text: string}
  | {key: string; kind: 'vod'; item: MaccmsItem; source: VodSourceApi}
  | {
      key: string;
      kind: 'vodMock';
      film: (typeof mockData.films)[number];
      index: number;
    }
  | {key: string; kind: 'music'; song: HostSong}
  | {key: string; kind: 'musicMock'; song: UnifiedSong; index: number}
  | {key: string; kind: 'book'; item: BookSearchResultItem}
  | {
      key: string;
      kind: 'bookMock';
      book: (typeof mockData.books)[number];
      index: number;
    };

/** 取可渲染的 http/https 封面地址（数组按顺序取首个合法值） */
function httpCover(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (!trimmed) continue;
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    if (trimmed.startsWith('//')) return `https:${trimmed}`;
  }
  return undefined;
}

/** VOD 封面：兼容 A1 新增 cover 字段与旧 pic / vod_pic（防御式读取） */
function pickVodCover(item: MaccmsItem): string | undefined {
  const record = item as unknown as Record<string, unknown>;
  return httpCover(record.cover, record.pic, item.vod_pic);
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

function hostSongToUnified(song: HostSong): UnifiedSong {
  return {
    id: song.id,
    platform: song.pluginName,
    title: song.title,
    artist: song.artist,
    duration: song.duration,
    ...(song.cover ? {cover: song.cover} : {}),
    coverRemote: song.cover,
    badge: friendlySourceName(song.pluginName),
    ids: {pluginId: song.pluginId},
  };
}

/** 真实海报（加载失败由 Cover 自动回退排版封面） */
function ResultPoster({
  uri,
  title,
  seed,
}: {
  uri?: string;
  title: string;
  seed: string;
}): React.ReactElement {
  return (
    <Cover
      title={title}
      seed={seed}
      kind="FILM"
      width="100%"
      height="100%"
      radius={10}
      uri={uri}
    />
  );
}

export default function SearchScreen(): React.ReactElement {
  const navigation = useNavigation<Nav>();
  const insets = useSafeAreaInsets();
  const {playTrack, playRemoteTrack} = useAppStore();

  const [keyword, setKeyword] = useState('');
  const [tab, setTab] = useState<SearchTab>('vod');

  const [vodOutcome, setVodOutcome] = useState<{
    source: VodSourceApi;
    items: MaccmsItem[];
  } | null>(null);
  const [vodLoading, setVodLoading] = useState(false);
  const [, setVodError] = useState<string | null>(null);

  const [musicState, setMusicState] = useState<{
    loading: boolean;
    songs: HostSong[];
    error: string | null;
    offline: boolean;
  }>({loading: false, songs: [], error: null, offline: false});
  const [musicResolvingId, setMusicResolvingId] = useState<string | null>(null);

  const [bookState, setBookState] = useState<{
    loading: boolean;
    results: BookSearchResultItem[];
    error: string | null;
    offline: boolean;
  }>({loading: false, results: [], error: null, offline: false});

  const trimmed = keyword.trim();
  const showResults = trimmed.length > 0;

  // 幂等预热远程影视源（失败静默，搜索内部仍有回退）
  useEffect(() => {
    ensureVodSources().catch(() => undefined);
  }, []);

  // 影视真实搜索：防抖 420ms，跨源自动换源（最多 4 源 / 总预算 15s）
  useEffect(() => {
    if (tab !== 'vod') return undefined;
    const kw = keyword.trim();
    if (!kw) {
      setVodOutcome(null);
      setVodError(null);
      setVodLoading(false);
      return undefined;
    }
    let cancelled = false;
    setVodLoading(true);
    setVodError(null);
    const timer = setTimeout(() => {
      searchVodWithFallback(kw)
        .then(outcome => {
          if (cancelled) return;
          setVodOutcome({source: outcome.source, items: outcome.items});
          setVodLoading(false);
        })
        .catch(err => {
          if (cancelled) return;
          // 不直接展示底层引擎名 / HTTP 错误码，统一落友好文案（界面回退精选内容）
          const msg =
            err instanceof VodApiError
              ? '影视搜索服务暂时不可用，请稍后重试'
              : '影视搜索失败，请检查网络后重试';
          setVodOutcome(null);
          setVodError(msg);
          setVodLoading(false);
        });
    }, 420);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [keyword, tab]);

  // 音乐真实搜索：防抖 420ms，调用已加载/缓存的 MusicFree 插件（失败/未加载回退离线示例）
  useEffect(() => {
    if (tab !== 'music') return undefined;
    const kw = keyword.trim();
    if (!kw) {
      setMusicState({loading: false, songs: [], error: null, offline: false});
      return undefined;
    }
    let cancelled = false;
    setMusicState(prev => ({...prev, loading: true, error: null}));
    const timer = setTimeout(() => {
      (async () => {
        try {
          if (!isSynced()) {
            await hydratePluginsFromCache().catch(() => null);
          }
          if (cancelled) return;
          if (!isSynced()) {
            setMusicState({
              loading: false,
              songs: [],
              error: '音源插件尚未加载，请先到「听音」页同步音源',
              offline: true,
            });
            return;
          }
          const res = await searchAll(kw, 1);
          if (cancelled) return;
          const failed = res.songs.length === 0 && res.errors.length > 0;
          setMusicState({
            loading: false,
            songs: res.songs,
            error: failed ? '音源搜索失败，请稍后重试' : null,
            offline: failed,
          });
        } catch {
          if (cancelled) return;
          setMusicState({
            loading: false,
            songs: [],
            error: '音乐搜索暂时不可用，请稍后重试',
            offline: true,
          });
        }
      })();
    }, 420);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [keyword, tab]);

  // 书籍真实搜索：防抖 420ms，并行书源（失败/无源回退离线示例）
  useEffect(() => {
    if (tab !== 'book') return undefined;
    const kw = keyword.trim();
    if (!kw) {
      setBookState({loading: false, results: [], error: null, offline: false});
      return undefined;
    }
    let cancelled = false;
    setBookState(prev => ({...prev, loading: true, error: null}));
    const timer = setTimeout(() => {
      searchBooks(kw, {limit: 16, totalTimeoutMs: 12000})
        .then(res => {
          if (cancelled) return;
          if (res.results.length === 0) {
            const failed = Boolean(res.sourceError) || res.okSources === 0;
            setBookState({
              loading: false,
              results: [],
              // 不透传书源底层错误文本，全部失败时给统一友好提示
              error: failed ? '书斋搜索暂不可用，请稍后重试' : null,
              offline: failed,
            });
            return;
          }
          setBookState({
            loading: false,
            results: res.results,
            error: null,
            offline: false,
          });
        })
        .catch(() => {
          if (cancelled) return;
          setBookState({
            loading: false,
            results: [],
            error: '书斋搜索暂时不可用，请稍后重试',
            offline: true,
          });
        });
    }, 420);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [keyword, tab]);

  /* 三个域结果到达后预热前 12 张真实封面（失败静默，RN Image 仍由原生线程池加载） */
  useEffect(() => {
    if (!vodOutcome || vodOutcome.items.length === 0) return;
    const uris = vodOutcome.items
      .map(pickVodCover)
      .filter((u): u is string => Boolean(u))
      .slice(0, 12);
    if (uris.length > 0) prefetchCovers(uris, 4);
  }, [vodOutcome]);

  useEffect(() => {
    if (musicState.songs.length === 0) return;
    const uris = musicState.songs
      .map(s => httpCover(s.cover))
      .filter((u): u is string => Boolean(u))
      .slice(0, 12);
    if (uris.length > 0) prefetchCovers(uris, 4);
  }, [musicState.songs]);

  useEffect(() => {
    if (bookState.results.length === 0) return;
    const uris = bookState.results
      .map(r => httpCover(r.coverUrl))
      .filter((u): u is string => Boolean(u))
      .slice(0, 12);
    if (uris.length > 0) prefetchCovers(uris, 4);
  }, [bookState.results]);

  // 离线兜底：按关键词筛 mock 片库，未命中则取前 5 条
  const offlineFilms = useMemo(() => {
    const hit = mockData.films.filter(f => f.title.includes(trimmed));
    return (hit.length > 0 ? hit : mockData.films).slice(0, 5);
  }, [trimmed]);

  // 当前 tab 的展平列表数据（保持原分支优先级与 slice 上限）
  const searchListData = useMemo<SearchListItem[]>(() => {
    if (tab === 'vod') {
      if (vodLoading) {
        return [
          {
            key: 'vod-state',
            kind: 'state',
            loading: true,
            color: colors.film,
            text: `正在搜索「${trimmed}」…`,
          },
        ];
      }
      if (vodOutcome && vodOutcome.items.length > 0) {
        return vodOutcome.items.slice(0, 20).map((it, i) => ({
          key: `real-${String(it.vod_id)}-${i}`,
          kind: 'vod' as const,
          item: it,
          source: vodOutcome.source,
        }));
      }
      return [
        {
          key: 'vod-offline-banner',
          kind: 'banner' as const,
          text: '暂时没有找到在线结果，先为你展示精选内容。',
        },
        ...offlineFilms.map((f, i) => ({
          key: `sv-${f.title}-${i}`,
          kind: 'vodMock' as const,
          film: f,
          index: i,
        })),
      ];
    }

    if (tab === 'music') {
      if (musicState.loading) {
        return [
          {
            key: 'music-state',
            kind: 'state',
            loading: true,
            color: colors.music,
            text: `正在搜索「${trimmed}」…`,
          },
        ];
      }
      if (musicState.songs.length > 0) {
        return musicState.songs.slice(0, 20).map(s => ({
          key: s.id,
          kind: 'music' as const,
          song: s,
        }));
      }
      if (musicState.offline) {
        return [
          {
            key: 'music-offline-banner',
            kind: 'banner' as const,
            text: '暂时没有找到在线结果，先为你展示本地歌曲。',
          },
          ...ALL_SONGS.slice(0, 8).map((s, i) => ({
            key: `sm-${s.id}`,
            kind: 'musicMock' as const,
            song: s,
            index: i,
          })),
        ];
      }
      return [
        {
          key: 'music-empty',
          kind: 'state',
          loading: false,
          color: colors.music,
          text: `没有找到与「${trimmed}」相关的歌曲，换个关键词试试`,
        },
      ];
    }

    // tab === 'book'
    if (bookState.loading) {
      return [
        {
          key: 'book-state',
          kind: 'state',
          loading: true,
          color: colors.book,
          text: `正在搜索「${trimmed}」…`,
        },
      ];
    }
    if (bookState.results.length > 0) {
      return bookState.results.slice(0, 20).map((item, i) => ({
        key: `sb-${item.sourceIndex}-${i}-${item.bookUrl}`,
        kind: 'book' as const,
        item,
      }));
    }
    if (bookState.offline) {
      return [
        {
          key: 'book-offline-banner',
          kind: 'banner' as const,
          text: '暂时没有找到在线结果，先为你展示书架精选。',
        },
        ...mockData.books.slice(0, 5).map((b, i) => ({
          key: `sb-${b.title}-${i}`,
          kind: 'bookMock' as const,
          book: b,
          index: i,
        })),
      ];
    }
    return [
      {
        key: 'book-empty',
        kind: 'state',
        loading: false,
        color: colors.book,
        text: `没有找到与「${trimmed}」相关的书籍，换个关键词试试`,
      },
    ];
  }, [
    tab,
    vodLoading,
    vodOutcome,
    musicState,
    bookState,
    trimmed,
    offlineFilms,
  ]);

  const searchKeyExtractor = (searchItem: SearchListItem): string =>
    searchItem.key;

  const openRealVod = (item: MaccmsItem, source: VodSourceApi): void => {
    const lines = parsePlayUrl(item);
    cacheVod({item, source, lines});
    navigation.navigate('VodDetail', {
      idx: `live:${String(item.vod_id)}`,
      vodId: item.vod_id,
      sourceApi: source.api,
      title: item.vod_name,
    });
  };

  const openBookResult = useCallback(
    (item: BookSearchResultItem): void => {
      navigation.navigate('Reader', {
        idx: 0,
        book: {
          source: item.source,
          bookUrl: item.bookUrl,
          name: item.name,
          author: item.author || undefined,
          coverUrl: item.coverUrl,
          intro: item.intro,
          kind: item.kind,
        },
      });
    },
    [navigation],
  );

  /** 音乐真实结果：取链并交给全局播放器（队列 = 当前搜索结果） */
  const playMusicResult = useCallback(
    async (song: HostSong, list: HostSong[]): Promise<void> => {
      if (musicResolvingId) {
        showToast('正在准备上一首，请稍候');
        return;
      }
      setMusicResolvingId(song.id);
      try {
        const stream = await resolveUrl(song, 'standard');
        const queue = list.map(h => ({
          song: hostSongToUnified(h),
          pluginId: h.pluginId,
          pluginName: h.pluginName,
          raw: h.raw,
          quality: 'standard',
        }));
        const queueIndex = list.findIndex(h => h.id === song.id);
        playRemoteTrack(
          {
            song: hostSongToUnified(song),
            url: stream.url,
            headers: stream.headers,
            userAgent: stream.userAgent,
            pluginId: song.pluginId,
            pluginName: song.pluginName,
            quality: 'standard',
            raw: song.raw,
            resolvedBy: stream.resolvedBy,
            resolvedSource: stream.resolvedSource,
          },
          queue,
          queueIndex >= 0 ? queueIndex : 0,
        );
        showToast(`开始播放：${song.title}`, 'music');
      } catch {
        showToast('播放失败，请换一首或稍后再试', 'danger');
      } finally {
        setMusicResolvingId(null);
      }
    },
    [musicResolvingId, playRemoteTrack],
  );

  const quickEntries: QuickEntry[] = [
    {
      key: 'vod-src',
      label: '影视',
      icon: 'film',
      onPress: () => navigation.navigate('Main', {screen: 'vod'}),
    },
    {
      key: 'music-src',
      label: '音乐',
      icon: 'note',
      onPress: () => navigation.navigate('Main', {screen: 'music'}),
    },
    {
      key: 'book-src',
      label: '书斋',
      icon: 'book',
      onPress: () => navigation.navigate('Main', {screen: 'book'}),
    },
    {
      key: 'live-src',
      label: '直播',
      icon: 'tv',
      onPress: () => navigation.navigate('Live'),
    },
  ];

  // FlatList 行渲染：JSX/样式/handler 与原 ScrollView 内各分支逐行保持一致
  const renderSearchItem = ({
    item: searchItem,
  }: {
    item: SearchListItem;
  }): React.ReactElement => {
    switch (searchItem.kind) {
      case 'state':
        return (
          <View style={styles.stateBox}>
            {searchItem.loading ? (
              <ActivityIndicator color={searchItem.color} />
            ) : null}
            <Text style={styles.stateText}>{searchItem.text}</Text>
          </View>
        );

      case 'banner':
        return (
          <View style={styles.offlineBanner}>
            <Text style={styles.offlineBannerText}>{searchItem.text}</Text>
          </View>
        );

      case 'vod': {
        const it = searchItem.item;
        const meta = [it.type_name, it.vod_year, it.vod_remarks]
          .filter(v => v !== undefined && v !== null && String(v) !== '')
          .join(' · ');
        return (
          <Pressable
            accessibilityRole="button"
            style={({pressed}) => [
              styles.filmRow,
              pressed && styles.rowPressed,
            ]}
            onPress={() => openRealVod(it, searchItem.source)}
          >
            <View style={styles.filmCover}>
              <ResultPoster
                uri={pickVodCover(it)}
                title={it.vod_name}
                seed={`vod-${String(it.vod_id)}`}
              />
            </View>
            <View style={styles.rowMain}>
              <Text style={styles.rowTitle} numberOfLines={1}>
                {it.vod_name}
              </Text>
              {meta ? (
                <Text style={styles.rowSub} numberOfLines={1}>
                  {meta}
                </Text>
              ) : null}
              <View style={styles.playLine}>
                <Icon name="play" size={12} color={colors.film} />
                <Text style={styles.playLineText}>播放</Text>
              </View>
            </View>
          </Pressable>
        );
      }

      case 'vodMock': {
        const f = searchItem.film;
        const i = searchItem.index;
        return (
          <Pressable
            accessibilityRole="button"
            style={({pressed}) => [
              styles.filmRow,
              pressed && styles.rowPressed,
            ]}
            onPress={() =>
              navigation.navigate('VodDetail', {
                idx: f.idx ?? i,
                title: f.title,
              })
            }
          >
            <View style={styles.filmCover}>
              <Cover
                title={f.title}
                seed={`film-${i}`}
                kind="FILM"
                width="100%"
                height="100%"
                radius={10}
              />
            </View>
            <View style={styles.rowMain}>
              <Text style={styles.rowTitle} numberOfLines={1}>
                {f.title}
              </Text>
              {f.sub ? (
                <Text style={styles.rowSub} numberOfLines={1}>
                  {f.sub}
                </Text>
              ) : null}
              <View style={styles.playLine}>
                <Icon name="play" size={12} color={colors.film} />
                <Text style={styles.playLineText}>播放</Text>
              </View>
            </View>
          </Pressable>
        );
      }

      case 'music': {
        const s = searchItem.song;
        return (
          <Pressable
            accessibilityRole="button"
            style={({pressed}) => [
              styles.filmRow,
              pressed && styles.rowPressed,
            ]}
            onPress={() => {
              void playMusicResult(s, musicState.songs);
            }}
          >
            <View style={styles.musicCover}>
              <Cover
                title={s.title}
                seed={s.id}
                kind="MUSIC"
                width="100%"
                height="100%"
                radius={10}
                uri={httpCover(s.cover)}
              />
            </View>
            <View style={styles.rowMain}>
              <Text style={styles.rowTitle} numberOfLines={1}>
                {s.title}
              </Text>
              <Text style={styles.rowSub} numberOfLines={1}>
                {[s.artist, friendlySourceName(s.pluginName)]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
              <View style={styles.playLine}>
                <Icon name="play" size={12} color={colors.music} />
                <Text
                  style={[styles.playLineText, {color: colors.music}]}
                >
                  {musicResolvingId === s.id ? '正在准备…' : '播放'}
                </Text>
              </View>
            </View>
          </Pressable>
        );
      }

      case 'musicMock': {
        const s = searchItem.song;
        const i = searchItem.index;
        return (
          <Pressable
            accessibilityRole="button"
            style={({pressed}) => [
              styles.filmRow,
              pressed && styles.rowPressed,
            ]}
            onPress={() => playTrack(i, ALL_SONGS)}
          >
            <View style={styles.musicCover}>
              <Cover
                title={s.title}
                seed={s.id}
                kind="MUSIC"
                width="100%"
                height="100%"
                radius={10}
              />
            </View>
            <View style={styles.rowMain}>
              <Text style={styles.rowTitle} numberOfLines={1}>
                {s.title}
              </Text>
              <Text style={styles.rowSub} numberOfLines={1}>
                {s.artist}
              </Text>
              <View style={styles.playLine}>
                <Icon name="play" size={12} color={colors.music} />
                <Text
                  style={[styles.playLineText, {color: colors.music}]}
                >
                  播放
                </Text>
              </View>
            </View>
          </Pressable>
        );
      }

      case 'book': {
        const item = searchItem.item;
        return (
          <Pressable
            accessibilityRole="button"
            style={({pressed}) => [
              styles.bookRow,
              pressed && styles.rowPressed,
            ]}
            onPress={() => openBookResult(item)}
          >
            <View style={styles.bookCover}>
              <Cover
                title={item.name}
                seed={item.name}
                kind="BOOK"
                width="100%"
                height="100%"
                radius={10}
                uri={httpCover(item.coverUrl)}
              />
            </View>
            <View style={styles.rowMain}>
              <Text style={styles.rowTitle} numberOfLines={2}>
                {item.name}
              </Text>
              <Text style={styles.rowSub} numberOfLines={1}>
                {`${item.author ? `${item.author} · ` : ''}${item.sourceName}`}
              </Text>
              <View style={styles.tagLine}>
                <Tag label={item.sourceName} variant="bookSoft" />
                {item.kind ? (
                  <Tag label={item.kind} variant="bookSoft" />
                ) : null}
              </View>
            </View>
          </Pressable>
        );
      }

      case 'bookMock': {
        const b = searchItem.book;
        const i = searchItem.index;
        return (
          <Pressable
            accessibilityRole="button"
            style={({pressed}) => [
              styles.bookRow,
              pressed && styles.rowPressed,
            ]}
            onPress={() => navigation.navigate('Reader', {idx: i})}
          >
            <View style={styles.bookCover}>
              <Cover
                title={b.title}
                seed={`book-${i}`}
                kind="BOOK"
                width="100%"
                height="100%"
                radius={10}
                uri={httpCover(
                  (b as unknown as Record<string, unknown>).coverUrl,
                )}
              />
            </View>
            <View style={styles.rowMain}>
              <Text style={styles.rowTitle} numberOfLines={1}>
                {b.title}
              </Text>
              <Text style={styles.rowSub} numberOfLines={1}>
                {[b.chapter, b.cat].filter(Boolean).join(' · ')}
              </Text>
              <View style={styles.tagLine}>
                {b.cat ? <Tag label={b.cat} variant="bookSoft" /> : null}
              </View>
            </View>
          </Pressable>
        );
      }
    }
    return <></>;
  };

  return (
    <View style={styles.root}>
      {/* 顶部：返回 + 自动聚焦搜索框 + 取消 */}
      <View style={[styles.topBar, {paddingTop: insets.top + 6}]}>
        <CircleButton
          icon="back"
          accessibilityLabel="返回"
          onPress={() => navigation.goBack()}
        />
        <View style={styles.inputWrap}>
          <Icon name="search" size={18} color={colors.muted2} />
          <TextInput
            value={keyword}
            onChangeText={setKeyword}
            placeholder="搜索 影视 / 音乐 / 小说"
            placeholderTextColor={colors.muted2}
            autoFocus
            returnKeyType="search"
            style={styles.input}
          />
          {keyword.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="清空关键词"
              hitSlop={8}
              onPress={() => setKeyword('')}
              style={styles.clearBtn}
            >
              <Icon name="close" size={14} color={colors.muted} />
            </Pressable>
          ) : null}
        </View>
        <Pressable
          accessibilityRole="button"
          onPress={() => navigation.goBack()}
          hitSlop={8}
        >
          <Text style={styles.cancelText}>取消</Text>
        </Pressable>
      </View>

      {!showResults ? (
        <ScrollView
          style={styles.flex}
          contentContainerStyle={styles.suggestContent}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
        >
          <Text style={styles.blockTitle}>热门搜索</Text>
          <View style={styles.hotWrap}>
            {HOT_WORDS.map((w, i) => (
              <Pressable
                key={w}
                accessibilityRole="button"
                onPress={() => {
                  setKeyword(w);
                  setTab('vod');
                }}
                style={({pressed}) => [styles.hotChip, pressed && styles.hotChipPressed]}
              >
                {i < 3 ? <Text style={styles.hotRank}>{i + 1}</Text> : null}
                <Text style={styles.hotWord}>{w}</Text>
              </Pressable>
            ))}
          </View>

          <Text style={[styles.blockTitle, {marginTop: 28}]}>内容分类</Text>
          <View style={styles.hotWrap}>
            {quickEntries.map(q => (
              <Chip
                key={q.key}
                label={q.label}
                icon={q.icon}
                onPress={q.onPress}
              />
            ))}
          </View>
        </ScrollView>
      ) : (
        <View style={styles.flex}>
          {/* 三分类分段（下划线样式，对齐截图 09） */}
          <View style={styles.catRow}>
            {CATEGORIES.map(c => {
              const active = tab === c.key;
              return (
                <Pressable
                  key={c.key}
                  accessibilityRole="tab"
                  accessibilityState={{selected: active}}
                  onPress={() => setTab(c.key)}
                  style={styles.catTab}
                >
                  <Text style={[styles.catText, active && styles.catTextActive]}>
                    {c.label}
                  </Text>
                  {active ? <View style={styles.catUnderline} /> : null}
                </Pressable>
              );
            })}
          </View>

          <FlatList
            style={styles.flex}
            data={searchListData}
            keyExtractor={searchKeyExtractor}
            renderItem={renderSearchItem}
            contentContainerStyle={styles.resultContent}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            removeClippedSubviews
            initialNumToRender={12}
            maxToRenderPerBatch={8}
            windowSize={5}
          />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  flex: {
    flex: 1,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    paddingBottom: 10,
  },
  inputWrap: {
    flex: 1,
    height: 46,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.line,
    paddingHorizontal: 14,
  },
  input: {
    flex: 1,
    minWidth: 0,
    fontSize: fontSize.f14,
    color: colors.ink,
    paddingVertical: 0,
  },
  clearBtn: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: colors.surface3,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelText: {
    fontSize: fontSize.f15,
    fontWeight: '800',
    color: colors.music,
  },
  suggestContent: {
    paddingHorizontal: 18,
    paddingTop: 14,
    paddingBottom: 48,
  },
  blockTitle: {
    fontSize: fontSize.f15,
    fontWeight: '900',
    color: colors.ink,
    marginBottom: 14,
  },
  hotWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  hotChip: {
    height: 34,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  hotChipPressed: {
    backgroundColor: colors.brandSoft,
    borderColor: 'rgba(201,58,34,0.35)',
  },
  hotRank: {
    fontSize: fontSize.f11,
    fontWeight: '900',
    color: colors.brand,
    fontFamily: 'JetBrains Mono',
  },
  hotWord: {
    fontSize: fontSize.f12,
    fontWeight: '700',
    color: colors.ink2,
  },
  catRow: {
    flexDirection: 'row',
    gap: 28,
    paddingHorizontal: 22,
    borderBottomWidth: 1,
    borderBottomColor: colors.lineSoft,
  },
  catTab: {
    paddingBottom: 9,
    alignItems: 'center',
  },
  catText: {
    fontSize: fontSize.f19,
    fontWeight: '800',
    color: colors.muted2,
  },
  catTextActive: {
    color: colors.ink,
    fontWeight: '900',
  },
  catUnderline: {
    position: 'absolute',
    bottom: 0,
    width: 28,
    height: 3.5,
    borderRadius: 2,
    backgroundColor: colors.brand,
  },
  resultContent: {
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 48,
  },
  filmRow: {
    flexDirection: 'row',
    gap: 13,
    paddingVertical: 11,
    paddingHorizontal: 6,
    borderRadius: radius.m,
  },
  bookRow: {
    flexDirection: 'row',
    gap: 13,
    paddingVertical: 11,
    paddingHorizontal: 6,
    borderRadius: radius.m,
  },
  rowPressed: {
    backgroundColor: colors.surface2,
  },
  filmCover: {
    width: 64,
    height: 88,
    borderRadius: 10,
    overflow: 'hidden',
    flex: 0,
    backgroundColor: colors.surface3,
  },
  bookCover: {
    width: 56,
    height: 74,
    borderRadius: 10,
    overflow: 'hidden',
    flex: 0,
    backgroundColor: colors.surface3,
  },
  musicCover: {
    width: 64,
    height: 64,
    borderRadius: 10,
    overflow: 'hidden',
    flex: 0,
    backgroundColor: colors.surface3,
  },
  rowMain: {
    flex: 1,
    minWidth: 0,
    justifyContent: 'center',
  },
  rowTitle: {
    fontSize: fontSize.f16,
    fontWeight: '900',
    color: colors.ink,
  },
  rowSub: {
    marginTop: 5,
    fontSize: fontSize.f12,
    color: colors.muted,
  },
  playLine: {
    marginTop: 9,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  playLineText: {
    fontSize: fontSize.f13,
    fontWeight: '800',
    color: colors.film,
  },
  tagLine: {
    marginTop: 9,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  stateBox: {
    paddingVertical: 36,
    alignItems: 'center',
    gap: 12,
  },
  stateText: {
    fontSize: fontSize.f13,
    fontWeight: '700',
    color: colors.muted,
  },
  offlineBanner: {
    paddingHorizontal: 10,
    paddingVertical: 9,
    marginBottom: 4,
    borderRadius: radius.s,
    backgroundColor: colors.surface3,
  },
  offlineBannerText: {
    fontSize: fontSize.f12,
    fontWeight: '700',
    lineHeight: 19,
    color: colors.muted,
  },
});
