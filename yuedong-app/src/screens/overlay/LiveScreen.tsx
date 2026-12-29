/**
 * LiveScreen —— 直播覆盖屏（路由 Live，无参数）
 *
 * 数据流：服务器下发的直播源清单（remoteSources.loadLiveSources -> liveApi.fetchLiveSources）
 * -> 按当前源拉取播放列表（liveApi.loadChannelsForSource，兼容 TVBox txt / M3U）
 * -> 收藏 chip + 分组 chips + FlatList 虚拟化列表（分页显示，避免千条频道卡顿）。
 * 加载失败时保留 mockData.liveChannels 作为「示例频道」兜底展示并标注。
 * 点击频道 / 舞台 -> VodPlayer {title, isLive: true, url, sourceName, episodes} 真实播放，
 * 多线路频道把全部候选地址作为「线路1..N」分集传给播放器切换；同时写入真实观看历史。
 * 频道收藏持久化到 AsyncStorage（ydsj_live_favs_v1），源切换/重载后仍可在「收藏」中播放。
 */
import React, {useEffect, useMemo, useState} from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import type {ListRenderItemInfo} from 'react-native';
import {useNavigation} from '@react-navigation/native';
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
import type {RootStackParamList} from '@/types';
import {mockData} from '@/data/mock';
import {Chip, Cover, Icon, Sheet, YButton, showToast} from '@/components';
import type {SheetItem} from '@/components';
import {useAppStore} from '@/store/AppStore';
import {
  deriveLogo,
  favoriteKey,
  fetchLiveSources,
  loadChannelsForSource,
  loadLiveFavorites,
  toggleLiveFavorite,
} from '@/services/liveApi';
import type {
  LiveChannel,
  LiveFavorite,
  LiveSource,
} from '@/services/liveApi';
import {CircleButton, MiniEq} from './widgets';

type Nav = NativeStackNavigationProp<RootStackParamList>;

/** 单页展示条数（FlatList 虚拟化 + 加载更多） */
const PAGE_SIZE = 100;

/** 筛选 chip 哨兵值（避免与真实分组名冲突） */
const FILTER_ALL = '全部';
const FILTER_FAV = '__fav__';

interface DisplayChannel {
  id: string;
  name: string;
  group: string;
  /** 首选播放地址（与 urls[0] 一致） */
  url: string;
  /** 全部候选线路（去重） */
  urls: string[];
  logo: string;
  cover?: string;
  sample?: boolean;
}

/** 线路清洗：保留非空去重地址；无 urls 时用 url 兜底 */
function channelUrls(urls: string[] | undefined, fallback?: string): string[] {
  const list = Array.isArray(urls)
    ? urls
        .filter((u): u is string => typeof u === 'string')
        .map(u => u.trim())
        .filter(Boolean)
    : [];
  if (list.length === 0 && typeof fallback === 'string' && fallback.trim()) {
    list.push(fallback.trim());
  }
  return Array.from(new Set(list));
}

/** 原有 mock 频道：真实源加载失败时作为「示例频道」兜底展示 */
const SAMPLE_CHANNELS: DisplayChannel[] = mockData.liveChannels.map((c, i) => ({
  id: `sample-${i}`,
  name: c.name,
  group: c.group ?? '频道',
  url: '',
  urls: [],
  logo: c.logo ?? 'TV',
  sample: true,
}));

function BlinkDot(): React.ReactElement {
  const opacity = useSharedValue(1);
  useEffect(() => {
    opacity.value = withRepeat(
      withSequence(withTiming(0.2, {duration: 650}), withTiming(1, {duration: 650})),
      -1,
      false,
    );
  }, [opacity]);
  const dotStyle = useAnimatedStyle(() => ({opacity: opacity.value}));
  return <Animated.View style={[styles.liveDot, dotStyle]} />;
}

export default function LiveScreen(): React.ReactElement {
  const navigation = useNavigation<Nav>();
  const insets = useSafeAreaInsets();
  const {width: winW} = useWindowDimensions();
  const {addHistory} = useAppStore();

  const [favs, setFavs] = useState<LiveFavorite[]>([]);
  const [sources, setSources] = useState<LiveSource[]>([]);
  const [, setSourcesRemote] = useState(true);
  const [sourcesLoading, setSourcesLoading] = useState(true);
  const [sourceReloadTick, setSourceReloadTick] = useState(0);
  const [activeUrl, setActiveUrl] = useState('');

  const [channels, setChannels] = useState<LiveChannel[]>([]);
  const [channelsLoading, setChannelsLoading] = useState(false);
  const [channelReloadTick, setChannelReloadTick] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const [sheetVisible, setSheetVisible] = useState(false);
  const [filter, setFilter] = useState('全部');
  // 顶部本地搜索关键词：仅按频道名称包含过滤，可与收藏/分组筛选叠加
  const [keyword, setKeyword] = useState('');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [activeChannelId, setActiveChannelId] = useState<string | null>(null);

  /* ---------------- 收藏：启动时从 AsyncStorage 加载 ---------------- */
  useEffect(() => {
    let alive = true;
    loadLiveFavorites()
      .then(list => {
        if (alive) setFavs(list);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const favKeySet = useMemo(
    () => new Set(favs.map(f => favoriteKey(f.name, f.urls))),
    [favs],
  );

  /* ---------------- 第一段：拉取服务器直播源清单 ---------------- */
  useEffect(() => {
    let alive = true;
    setSourcesLoading(true);
    fetchLiveSources()
      .then(res => {
        if (!alive) return;
        setSources(res.sources);
        setSourcesRemote(res.remote);
        setActiveUrl(prev =>
          prev && res.sources.some(s => s.url === prev)
            ? prev
            : res.sources[0]?.url ?? '',
        );
      })
      .catch(() => {
        if (!alive) return;
        setSources([]);
        setSourcesRemote(false);
      })
      .finally(() => {
        if (alive) setSourcesLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [sourceReloadTick]);

  const activeSource = useMemo(
    () => sources.find(s => s.url === activeUrl) ?? sources[0],
    [sources, activeUrl],
  );

  /* ---------------- 第二段：按当前源拉取频道列表 ---------------- */
  useEffect(() => {
    if (!activeSource) {
      setChannels([]);
      setChannelsLoading(false);
      return;
    }
    let alive = true;
    setChannelsLoading(true);
    setError(null);
    setChannels([]);
    // 源切换/重载后保留「收藏」筛选，其余分组回落到全部
    setFilter(prev => (prev === FILTER_FAV ? prev : FILTER_ALL));
    setVisibleCount(PAGE_SIZE);
    setActiveChannelId(null);
    loadChannelsForSource(activeSource)
      .then(list => {
        if (!alive) return;
        setChannels(list);
      })
      .catch(err => {
        if (!alive) return;
        setChannels([]);
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (alive) setChannelsLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [activeSource, channelReloadTick]);

  const hasError = Boolean(error) || (!sourcesLoading && sources.length === 0);
  const usingSample =
    !sourcesLoading &&
    !channelsLoading &&
    channels.length === 0 &&
    (Boolean(error) || sources.length === 0);
  const busy =
    sourcesLoading ||
    channelsLoading ||
    (!error && !usingSample && channels.length === 0 && sources.length > 0);

  const displayChannels = useMemo<DisplayChannel[]>(() => {
    if (channels.length > 0) {
      return channels.map(c => {
        const urls = channelUrls(c.urls, c.url);
        return {
          id: c.id,
          name: c.name,
          group: c.group || '未分组',
          url: urls[0] ?? '',
          urls,
          logo: c.logo || deriveLogo(c.name) || 'TV',
        };
      });
    }
    if (usingSample) return SAMPLE_CHANNELS;
    return [];
  }, [channels, usingSample]);

  /* ---------------- 收藏频道列表（源切换/重载后仍可展示与点播） ---------------- */
  const favoriteChannels = useMemo<DisplayChannel[]>(
    () =>
      favs
        .map(f => {
          const urls = channelUrls(f.urls);
          if (urls.length === 0) return null;
          return {
            id: `fav-${f.name}-${urls[0]}`,
            name: f.name,
            group: f.group || '收藏',
            url: urls[0],
            urls,
            logo: deriveLogo(f.name) || 'TV',
            cover: f.cover,
          } as DisplayChannel;
        })
        .filter((c): c is DisplayChannel => c !== null),
    [favs],
  );

  /* ---------------- 分组 chips（前 6 个高频 group + 全部） ---------------- */
  const groupOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of displayChannels) {
      const g = c.group || '未分组';
      counts.set(g, (counts.get(g) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 6)
      .map(([g]) => g);
  }, [displayChannels]);

  const filterOptions = useMemo(
    () => [FILTER_ALL, ...groupOptions],
    [groupOptions],
  );
  const effectiveFilter =
    filter === FILTER_ALL ||
    filter === FILTER_FAV ||
    groupOptions.includes(filter)
      ? filter
      : FILTER_ALL;

  // 归一化搜索词：去首尾空格 + 小写，实现大小写不敏感的名称包含匹配
  const keywordQuery = keyword.trim().toLowerCase();

  const filteredChannels = useMemo(() => {
    let base: DisplayChannel[];
    if (effectiveFilter === FILTER_FAV) base = favoriteChannels;
    else if (effectiveFilter === FILTER_ALL) base = displayChannels;
    else base = displayChannels.filter(c => c.group === effectiveFilter);
    // 搜索与收藏/分组筛选叠加：只对频道名称做包含匹配
    if (keywordQuery) {
      base = base.filter(c => c.name.toLowerCase().includes(keywordQuery));
    }
    return base;
  }, [
    displayChannels,
    favoriteChannels,
    effectiveFilter,
    keywordQuery,
  ]);
  const visibleChannels = useMemo(
    () => filteredChannels.slice(0, visibleCount),
    [filteredChannels, visibleCount],
  );

  /** 输入搜索词时回到首屏分页，避免停留在较大的 visibleCount 上 */
  const handleKeywordChange = (text: string): void => {
    setKeyword(text);
    setVisibleCount(PAGE_SIZE);
  };

  const headline = useMemo(
    () =>
      filteredChannels.find(c => c.id === activeChannelId) ??
      filteredChannels[0],
    [filteredChannels, activeChannelId],
  );

  const stageHeight = ((winW - 32) * 9) / 16;

  const retry = (): void => {
    if (sources.length === 0) setSourceReloadTick(t => t + 1);
    else setChannelReloadTick(t => t + 1);
  };

  const selectSource = (url: string): void => {
    setSheetVisible(false);
    if (url === activeUrl) {
      if (error) setChannelReloadTick(t => t + 1);
      return;
    }
    setActiveUrl(url);
  };

  const openChannel = (ch?: DisplayChannel): void => {
    if (!ch) {
      showToast(busy ? '频道加载中，请稍候' : '暂无可播放频道', 'live');
      return;
    }
    const urls = channelUrls(ch.urls, ch.url);
    if (ch.sample || urls.length === 0) {
      showToast('示例频道暂不可播放', 'live');
      return;
    }
    setActiveChannelId(ch.id);
    const episodes = urls.map((u, i) => ({
      name: `线路${i + 1}`,
      url: u,
      isDirect: true,
    }));
    addHistory({
      id: `live:${ch.name}`,
      type: 'live',
      title: ch.name,
      sub: ch.group,
      cover: ch.cover,
      nav: {
        isLive: true,
        title: ch.name,
        cover: ch.cover,
        url: urls[0],
        episodes,
      },
    });
    navigation.navigate('VodPlayer', {
      title: ch.name,
      cover: ch.cover,
      isLive: true,
      url: urls[0],
      sourceName: ch.group,
      episodes,
    });
  };

  const handleToggleFav = async (item: DisplayChannel): Promise<void> => {
    const urls = channelUrls(item.urls, item.url);
    if (item.sample || urls.length === 0) {
      showToast('示例频道不可收藏', 'live');
      return;
    }
    const fav: LiveFavorite = {
      name: item.name,
      urls,
      group: item.group && item.group !== '收藏' ? item.group : undefined,
      cover: item.cover,
    };
    try {
      const res = await toggleLiveFavorite(fav);
      setFavs(res.favs);
      showToast(
        res.added ? `已收藏：${item.name}` : `已取消收藏：${item.name}`,
        res.added ? 'live' : 'default',
      );
    } catch {
      showToast('收藏操作失败，请重试', 'danger');
    }
  };

  const sourceItems: SheetItem[] = useMemo(
    () =>
      sources.map(s => ({
        id: s.url,
        name: s.name,
        sub: s.channels != null ? `${s.channels} 个频道` : undefined,
        tone: 'live' as const,
      })),
    [sources],
  );

  const sourceStatus = channelsLoading
    ? '加载中…'
    : error
      ? '加载失败'
      : channels.length > 0
        ? `${channels.length} 个频道`
        : activeSource?.channels != null
          ? `约 ${activeSource.channels} 个频道`
          : '';

  // 顶部胶囊只展示源名与用户可理解的频道数量（不展示探测状态/清单来源）
  const sourcePillLabel = activeSource
    ? [activeSource.name, sourceStatus].filter(Boolean).join(' · ')
    : sourcesLoading
      ? '正在获取直播源…'
      : '直播源不可用';

  const renderChannel = ({
    item,
  }: ListRenderItemInfo<DisplayChannel>): React.ReactElement => {
    const isActive = item.id === activeChannelId;
    const isFav = favKeySet.has(favoriteKey(item.name, item.urls));
    const lineCount = item.urls.length;
    const subText = item.sample
      ? `${item.group} · 示例频道`
      : lineCount > 1
        ? `${item.group} · ${lineCount} 条线路`
        : item.group;
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`播放 ${item.name}`}
        style={({pressed}) => [styles.chRow, pressed && styles.chRowPressed]}
        onPress={() => openChannel(item)}
      >
        <View style={styles.logo}>
          <Text
            style={[
              styles.logoText,
              (item.logo ?? '').length > 1 ? styles.logoTextSm : null,
            ]}
            numberOfLines={1}
          >
            {item.logo ?? 'TV'}
          </Text>
        </View>
        <View style={styles.chMain}>
          <Text style={styles.chName} numberOfLines={1}>
            {item.name}
          </Text>
          <Text style={styles.chSub} numberOfLines={1}>
            {subText}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={isFav ? `取消收藏 ${item.name}` : `收藏 ${item.name}`}
          accessibilityState={{selected: isFav}}
          hitSlop={8}
          style={({pressed}) => [
            styles.favBtn,
            isFav ? styles.favBtnActive : null,
            pressed ? styles.favBtnPressed : null,
          ]}
          onPress={e => {
            e.stopPropagation();
            handleToggleFav(item);
          }}
        >
          <Icon
            name="heart"
            size={17}
            color={isFav ? colors.brand : colors.muted2}
          />
        </Pressable>
        {isActive ? (
          <View style={styles.playingWrap}>
            <MiniEq color={colors.brand} />
            <Text style={styles.playingText}>播放中</Text>
          </View>
        ) : (
          <View style={styles.hdPill}>
            <Text style={styles.hdText}>{item.sample ? '示例' : 'HD'}</Text>
          </View>
        )}
      </Pressable>
    );
  };

  const listHeader = (
    <View>
      {/* 16:9 直播舞台 */}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`播放 ${headline?.name ?? '直播'}`}
        style={({pressed}) => [
          styles.stage,
          {height: stageHeight},
          pressed && styles.stagePressed,
        ]}
        onPress={() => openChannel(headline)}
      >
        <Cover
          title={headline?.name ?? '直播'}
          seed="live-stage"
          kind="LIVE"
          width="100%"
          height="100%"
          radius={radius.l}
        />
        <View style={styles.stageScrim} pointerEvents="none" />

        <View style={styles.liveBadge}>
          <BlinkDot />
          <Text style={styles.liveBadgeText}>LIVE</Text>
        </View>

        <View style={styles.stageCenter}>
          <View style={styles.centerPlay}>
            <Icon name="play" size={28} color="#FFFFFF" />
          </View>
        </View>

        <View style={styles.stageBottom}>
          <Text style={styles.channelName} numberOfLines={1}>
            {headline?.name ?? (busy ? '正在加载频道…' : '直播')}
          </Text>
        </View>
      </Pressable>

      {/* 收藏 + 分组 chips */}
      <View style={styles.chipRow}>
        <Chip
          label={`收藏 ${favs.length}`}
          icon="heart"
          active={effectiveFilter === FILTER_FAV}
          tone="brand"
          onPress={() => {
            setFilter(FILTER_FAV);
            setVisibleCount(PAGE_SIZE);
          }}
        />
        {filterOptions.map(f => (
          <Chip
            key={f}
            label={f === FILTER_ALL ? '全部频道' : f}
            active={effectiveFilter === f}
            tone="brand"
            onPress={() => {
              setFilter(f);
              setVisibleCount(PAGE_SIZE);
            }}
          />
        ))}
      </View>

      {/* 加载失败提示 + 重试 */}
      {hasError && !busy ? (
        <View style={styles.errorCard}>
          <Text style={styles.errorTitle}>直播暂时不可用</Text>
          <Text style={styles.errorMsg}>
            直播源加载失败，请检查网络后重试，或切换其他直播源。
          </Text>
          <View style={styles.errorActions}>
            <YButton title="重试" icon="repeat" size="sm" onPress={retry} />
            {sources.length > 0 ? (
              <YButton
                title="切换源"
                icon="tv"
                size="sm"
                variant="ghost"
                onPress={() => setSheetVisible(true)}
              />
            ) : null}
          </View>
          {usingSample ? (
            <Text style={styles.sampleNote}>
              下方为示例频道，暂不可播放。
            </Text>
          ) : null}
        </View>
      ) : null}

      {/* 示例频道标注 */}
      {usingSample ? (
        <View style={styles.sampleBanner}>
          <Text style={styles.sampleBannerText}>示例频道，暂不可播放</Text>
        </View>
      ) : null}

      <View style={styles.listGap} />
    </View>
  );

  let listEmpty: React.ReactElement | null = null;
  if (effectiveFilter === FILTER_FAV && favs.length === 0 && !keywordQuery) {
    listEmpty = (
      <View style={styles.loadingBox}>
        <Text style={styles.loadingText}>
          暂无收藏频道，点击频道右侧 ♡ 收藏
        </Text>
      </View>
    );
  } else if (busy) {
    listEmpty = (
      <View style={styles.loadingBox}>
        <ActivityIndicator size="small" color={colors.live} />
        <Text style={styles.loadingText}>
          {sourcesLoading
            ? '正在获取直播源清单…'
            : `正在加载 ${activeSource?.name ?? ''} 频道列表…`}
        </Text>
      </View>
    );
  } else if (keywordQuery && filteredChannels.length === 0) {
    // 搜索无结果（含与收藏/分组叠加后无命中）
    listEmpty = (
      <View style={styles.loadingBox}>
        <Icon name="search" size={26} color={colors.muted2} />
        <Text style={styles.loadingText}>没有匹配的频道</Text>
        <Text style={styles.emptyHint}>换个关键词，或清空搜索查看全部频道</Text>
      </View>
    );
  } else if (effectiveFilter === FILTER_FAV && favs.length === 0) {
    listEmpty = (
      <View style={styles.loadingBox}>
        <Text style={styles.loadingText}>
          暂无收藏频道，点击频道右侧 ♡ 收藏
        </Text>
      </View>
    );
  } else if (!usingSample) {
    listEmpty = (
      <View style={styles.loadingBox}>
        <Text style={styles.loadingText}>暂无频道，请切换直播源或重试</Text>
      </View>
    );
  }

  const listFooter =
    filteredChannels.length > 0 ? (
      <View style={styles.footer}>
        <Text style={styles.footerText}>
          {`共 ${filteredChannels.length} 条，已显示 ${visibleChannels.length} 条`}
        </Text>
        {visibleChannels.length < filteredChannels.length ? (
          <YButton
            title="加载更多"
            icon="chevronDown"
            size="sm"
            variant="ghost"
            onPress={() => setVisibleCount(n => n + PAGE_SIZE)}
          />
        ) : null}
      </View>
    ) : null;

  return (
    <View style={styles.root}>
      {/* 顶部导航 */}
      <View style={[styles.header, {paddingTop: insets.top + 6}]}>
        <CircleButton
          icon="back"
          accessibilityLabel="返回"
          onPress={() => navigation.goBack()}
        />
        <Text style={styles.headerTitle}>直播</Text>
        <CircleButton
          icon="tv"
          accessibilityLabel="直播源"
          onPress={() => setSheetVisible(true)}
        />
      </View>

      {/* 频道搜索框：本地名称过滤，可与收藏/分组 chips 叠加 */}
      <View style={styles.searchRow}>
        <View style={styles.searchBox}>
          <Icon name="search" size={15} color={colors.muted2} />
          <TextInput
            value={keyword}
            onChangeText={handleKeywordChange}
            placeholder="搜索频道 / 央视 / 卫视"
            placeholderTextColor={colors.muted2}
            style={styles.searchInput}
            returnKeyType="search"
            autoCorrect={false}
            autoCapitalize="none"
          />
          {keyword.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="清空搜索"
              hitSlop={8}
              onPress={() => handleKeywordChange('')}
              style={styles.searchClear}
            >
              <Icon name="close" size={13} color={colors.muted} />
            </Pressable>
          ) : null}
        </View>
      </View>

      {/* 当前直播源胶囊 */}
      <View style={styles.sourceRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="选择直播源"
          onPress={() => setSheetVisible(true)}
          style={({pressed}) => [
            styles.sourcePill,
            pressed && styles.sourcePillPressed,
          ]}
        >
          <View style={styles.sourceDot} />
          <Text style={styles.sourcePillText} numberOfLines={1}>
            {sourcePillLabel}
          </Text>
          <Icon name="chevronDown" size={14} color={colors.muted} />
        </Pressable>
      </View>

      {/* 虚拟化频道列表 */}
      <FlatList
        style={styles.flex}
        data={visibleChannels}
        keyExtractor={item => item.id}
        renderItem={renderChannel}
        ListHeaderComponent={listHeader}
        ListEmptyComponent={listEmpty}
        ListFooterComponent={listFooter}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        initialNumToRender={12}
        maxToRenderPerBatch={16}
        windowSize={7}
        keyboardShouldPersistTaps="handled"
      />

      {/* 直播源选择 Sheet */}
      <Sheet
        visible={sheetVisible}
        title="选择直播源"
        items={sourceItems}
        selectedId={activeSource?.url}
        onClose={() => setSheetVisible(false)}
        onPick={item => selectSource(item.id)}
      />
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
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingBottom: 8,
  },
  headerTitle: {
    flex: 1,
    fontSize: fontSize.f19,
    fontWeight: '900',
    color: colors.ink,
  },
  sourceRow: {
    paddingHorizontal: 16,
    paddingBottom: 8,
  },
  /* 顶部频道搜索框：浅色圆角、尺寸比书斋搜索框更紧凑 */
  searchRow: {
    paddingHorizontal: 16,
    paddingBottom: 8,
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    height: 38,
    paddingHorizontal: 12,
    borderRadius: radius.m,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface2,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    paddingVertical: 0,
    fontSize: fontSize.f13,
    color: colors.ink,
  },
  searchClear: {
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: colors.surface3,
    alignItems: 'center',
    justifyContent: 'center',
    flex: 0,
  },
  emptyHint: {
    fontSize: fontSize.f11,
    color: colors.muted2,
    textAlign: 'center',
  },
  sourcePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: 36,
    paddingHorizontal: 12,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface,
  },
  sourcePillPressed: {
    backgroundColor: colors.surface2,
  },
  sourceDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.live,
    flex: 0,
  },
  sourcePillText: {
    flex: 1,
    minWidth: 0,
    fontSize: fontSize.f12,
    fontWeight: '700',
    color: colors.ink2,
  },
  scrollContent: {
    paddingBottom: 44,
  },
  stage: {
    marginHorizontal: 16,
    borderRadius: radius.l,
    overflow: 'hidden',
    backgroundColor: '#061418',
  },
  stagePressed: {
    opacity: 0.96,
    transform: [{scale: 0.995}],
  },
  stageScrim: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.28)',
  },
  liveBadge: {
    position: 'absolute',
    top: 12,
    left: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 23,
    paddingHorizontal: 10,
    borderRadius: radius.pill,
    backgroundColor: colors.danger,
  },
  liveDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: '#FFFFFF',
  },
  liveBadgeText: {
    color: '#FFFFFF',
    fontSize: fontSize.f10,
    fontWeight: '900',
    letterSpacing: 1,
  },
  stageCenter: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
  centerPlay: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: 'rgba(0,0,0,0.42)',
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.35)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingLeft: 4,
  },
  stageBottom: {
    position: 'absolute',
    left: 14,
    right: 14,
    bottom: 12,
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: 10,
  },
  channelName: {
    flex: 1,
    minWidth: 0,
    color: '#FFFFFF',
    fontSize: fontSize.f14,
    fontWeight: '900',
    textShadowColor: 'rgba(0,0,0,0.5)',
    textShadowRadius: 6,
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 9,
    paddingHorizontal: 16,
    marginTop: 16,
  },
  errorCard: {
    marginHorizontal: 16,
    marginTop: 14,
    padding: 14,
    borderRadius: radius.m,
    borderWidth: 1,
    borderColor: 'rgba(220,59,48,0.25)',
    backgroundColor: '#FFF4F2',
    gap: 8,
  },
  errorTitle: {
    fontSize: fontSize.f13,
    fontWeight: '900',
    color: colors.danger,
  },
  errorMsg: {
    fontSize: fontSize.f12,
    lineHeight: 18,
    color: colors.muted,
  },
  errorActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 2,
  },
  sampleNote: {
    fontSize: fontSize.f11,
    lineHeight: 16,
    color: colors.muted2,
  },
  sampleBanner: {
    marginHorizontal: 16,
    marginTop: 12,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: radius.s,
    backgroundColor: colors.liveSoft,
  },
  sampleBannerText: {
    fontSize: fontSize.f11,
    fontWeight: '800',
    color: colors.live,
  },
  listGap: {
    height: 8,
  },
  loadingBox: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    paddingVertical: 36,
    paddingHorizontal: 24,
  },
  loadingText: {
    fontSize: fontSize.f12,
    fontWeight: '700',
    color: colors.muted,
    textAlign: 'center',
  },
  footer: {
    alignItems: 'center',
    gap: 10,
    paddingVertical: 20,
    paddingHorizontal: 16,
  },
  footerText: {
    fontSize: fontSize.f11,
    fontWeight: '700',
    color: colors.muted2,
    fontFamily: 'JetBrains Mono',
  },
  chRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 9,
    paddingHorizontal: 8,
    marginHorizontal: 10,
    borderRadius: radius.m,
  },
  chRowPressed: {
    backgroundColor: colors.surface2,
  },
  logo: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: colors.liveSoft,
    borderWidth: 1,
    borderColor: 'rgba(12,116,144,0.18)',
    alignItems: 'center',
    justifyContent: 'center',
    flex: 0,
  },
  logoText: {
    fontSize: fontSize.f17,
    fontWeight: '900',
    color: colors.live,
  },
  logoTextSm: {
    fontSize: fontSize.f12,
  },
  chMain: {
    flex: 1,
    minWidth: 0,
  },
  chName: {
    fontSize: fontSize.f14,
    fontWeight: '800',
    color: colors.ink,
  },
  chSub: {
    marginTop: 3,
    fontSize: fontSize.f11,
    color: colors.muted,
  },
  favBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    flex: 0,
  },
  favBtnActive: {
    backgroundColor: colors.brandSoft,
  },
  favBtnPressed: {
    opacity: 0.6,
    transform: [{scale: 0.92}],
  },
  playingWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 0,
  },
  playingText: {
    fontSize: fontSize.f11,
    fontWeight: '800',
    color: colors.brand,
  },
  hdPill: {
    height: 22,
    paddingHorizontal: 9,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    flex: 0,
  },
  hdText: {
    fontSize: fontSize.f10,
    fontWeight: '900',
    color: colors.muted2,
    fontFamily: 'JetBrains Mono',
  },
});
