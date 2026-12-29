/**
 * VodScreen —— 主 Tab「片库」
 * 标题 + 搜索入口 + 采集源切换 Sheet + 分类 chips（精选/剧集/电影/动漫/综艺/直播）
 * + 3 列海报 FlatList。
 *
 * 分类链路（问题4 修复）：
 * 1. 进入/切源后 fetchVodClasses 拉取源站 class 并缓存；
 * 2. 每个分类按名称 match 解析出 maccms type_id（t 参数），请求 ?ac=videolist&t=；
 * 3. 切 chip 立即清空旧列表并显示 loading；请求失败/空结果回退拉全量做严格前端过滤；
 * 4. 严格过滤按 type_name/vod_class 命中关键词，动漫优先于剧集，体育录像自然排除；
 * 5. vod_id / 片名+封面 双重去重（修复三条重复足球录像）。
 */
import React, {useEffect, useRef, useState} from 'react';
import {
  View,
  Text,
  ScrollView,
  FlatList,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  ActivityIndicator,
} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useNavigation} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {colors, radius, fontSize, shadow} from '@/theme';
import type {RootStackParamList} from '@/types';
import {mockData} from '@/data/mock';
import {
  Chip,
  Cover,
  Empty,
  Icon,
  PosterCard,
  Sheet,
  Tag,
  prefetchCovers,
  showToast,
} from '@/components';
import type {SheetItem} from '@/components';
import {
  VOD_CATEGORY_DEFS,
  dedupeVodItems,
  ensureVodSources,
  fetchVodClasses,
  fetchVodList,
  filterVodItemsByCategory,
  getActiveSource,
  getActiveSourceName,
  getSourceByName,
  pickCategoryTypeId,
  setActiveSourceName,
  VOD_SOURCES,
} from '@/services/vodApi';
import type {
  MaccmsItem,
  VodCategoryKey,
  VodClass,
  VodSourceApi,
} from '@/services/vodApi';

type RootNav = NativeStackNavigationProp<RootStackParamList>;

const GRID_GAP = 11;
const PAGE_SIZE_HINT = 18;

/** 三列网格统一数据：真实片库与离线 mock 兜底共用同一个 FlatList */
type VodGridItem =
  | {kind: 'real'; key: string; item: MaccmsItem}
  | {
      kind: 'mock';
      key: string;
      film: (typeof mockData.films)[number];
      index: number;
    };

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

/**
 * 拉取某分类一页数据：
 * - all：普通首页（仅去重）；
 * - 已知 typeId：优先服务端 t 筛选；首页失败/空结果可回退全量严格前端过滤；
 * - 未知 typeId：直接拉全量严格过滤。
 */
async function fetchCategoryPage(
  source: VodSourceApi,
  page: number,
  catKey: VodCategoryKey,
  typeId: number | undefined,
  allowStrictFallback: boolean,
): Promise<MaccmsItem[]> {
  if (catKey === 'all') {
    const list = await fetchVodList(source, page, 8000);
    return filterVodItemsByCategory(list, 'all');
  }
  if (typeId !== undefined) {
    try {
      const list = await fetchVodList(source, page, {typeId, timeoutMs: 8000});
      const deduped = dedupeVodItems(list);
      if (deduped.length > 0 || !allowStrictFallback) return deduped;
    } catch {
      if (!allowStrictFallback) return [];
      // 首页服务端筛选异常：落到全量严格过滤
    }
  }
  const full = await fetchVodList(source, page, 8000);
  return filterVodItemsByCategory(full, catKey);
}

/** 真实片库卡片（真实封面由 Cover uri 渲染，失败自动回退 SVG 排版封面） */
function VodRealPoster({
  item,
  width,
  sourceApi,
  onPress,
}: {
  item: MaccmsItem;
  width: number;
  sourceApi: string;
  onPress: () => void;
}): React.ReactElement {
  const title = String(item.vod_name ?? '');
  const uri = pickCoverUrl(item.cover, item.vod_pic);
  const meta = [item.type_name, item.vod_year]
    .filter(v => v !== undefined && v !== null && String(v) !== '')
    .join(' · ');
  const remarks = item.vod_remarks
    ? String(item.vod_remarks).slice(0, 8)
    : '';
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({pressed}) => [
        {width, marginBottom: 18},
        pressed && styles.cardPressed,
      ]}
    >
      <View style={styles.posterWrap}>
        <Cover
          title={title}
          seed={`vod-${String(item.vod_id)}`}
          kind="FILM"
          width="100%"
          height="100%"
          radius={radius.m}
          uri={uri}
        />
        {remarks ? (
          <View style={styles.posterTag} pointerEvents="none">
            <Tag label={remarks} variant="media" />
          </View>
        ) : null}
      </View>
      <Text style={styles.posterTitle} numberOfLines={1}>
        {title || '未命名影视'}
      </Text>
      {meta ? (
        <Text style={styles.posterSub} numberOfLines={1}>
          {meta}
        </Text>
      ) : null}
    </Pressable>
  );
}

export default function VodScreen(): React.ReactElement {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<RootNav>();
  const {width: winWidth} = useWindowDimensions();

  const [catKey, setCatKey] = useState<VodCategoryKey>('all');
  const [sheetVisible, setSheetVisible] = useState(false);
  const [selectedSource, setSelectedSource] = useState<string>(
    () => getActiveSourceName(),
  );
  const [sourceVersion, setSourceVersion] = useState(0);
  const [sourcesReady, setSourcesReady] = useState(false);

  const [realItems, setRealItems] = useState<MaccmsItem[]>([]);
  /** 首屏 / 切分类 / 切源 loading：期间清空旧网格，避免「点了没反应」 */
  const [listLoading, setListLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(true);

  /** 当前分类解析出的服务端 t（undefined 时走严格前端过滤） */
  const typeIdRef = useRef<number | undefined>(undefined);
  const loadSeqRef = useRef(0);

  const activeSource: VodSourceApi =
    getSourceByName(selectedSource) ?? getActiveSource();

  // 首次进入影视屏时幂等 hydrate 远程源（失败静默回退内联 11 条）
  useEffect(() => {
    let alive = true;
    ensureVodSources()
      .then(() => {
        if (!alive) return;
        setSourcesReady(true);
        setSourceVersion(v => v + 1);
        setSelectedSource(getActiveSourceName());
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  // 进入页面 / 切换源后异步预取源站分类表（写入 vodApi 模块缓存；失败静默返回 []）
  useEffect(() => {
    if (!sourcesReady) return undefined;
    fetchVodClasses(activeSource).catch(() => undefined);
    return undefined;
    // activeSource 随 selectedSource/sourceVersion 变化，这里只在源版本变化时预取
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourcesReady, sourceVersion]);

  // 分类 / 源变化：立即清空旧列表并加载第一页（含分类解析与前端过滤回退）
  useEffect(() => {
    if (!sourcesReady) return undefined;
    const seq = ++loadSeqRef.current;
    let alive = true;
    const source = getSourceByName(getActiveSourceName()) ?? getActiveSource();

    setListLoading(true);
    setListError(null);
    setRealItems([]);
    setPage(1);
    setHasMore(true);

    (async () => {
      try {
        // 分类表通常已由上一 effect 预取并命中模块缓存；这里再 await 保证可用
        const cs: VodClass[] = await fetchVodClasses(source).catch(
          () => [] as VodClass[],
        );
        if (!alive || seq !== loadSeqRef.current) return;
        const typeId = pickCategoryTypeId(cs, catKey);
        typeIdRef.current = typeId;
        const first = await fetchCategoryPage(source, 1, catKey, typeId, true);
        if (!alive || seq !== loadSeqRef.current) return;
        setRealItems(first);
        setHasMore(first.length >= PAGE_SIZE_HINT || first.length > 0);
        prefetchCovers(first.slice(0, 12).map(it => it.cover ?? it.vod_pic));
      } catch (err) {
        if (!alive || seq !== loadSeqRef.current) return;
        setRealItems([]);
        setListError(err instanceof Error ? err.message : String(err));
      } finally {
        if (alive && seq === loadSeqRef.current) setListLoading(false);
      }
    })();

    return () => {
      alive = false;
    };
    // classes 不进依赖：分类表在本 effect 内通过 await 拿到最新值，避免重复触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourcesReady, sourceVersion, catKey]);

  // 3 列：屏宽 - 左右页边距 36 - 两个列间距 22
  const cardWidth = (winWidth - 18 * 2 - GRID_GAP * 2) / 3;

  const sourceItems: SheetItem[] = React.useMemo(
    () =>
      VOD_SOURCES.map(v => ({
        id: v.name,
        name: v.name,
        sub: v.total > 0 ? `${v.total.toLocaleString()} 部` : undefined,
        tone: 'film',
      })),
    // sourceVersion 变化表示远程源 hydrate 完成，需要重算 Sheet 列表
    [sourceVersion],
  );

  /** 切分类：press 当帧立即清空旧网格并进入 loading（effect 负责实际拉取） */
  const switchCategory = (key: VodCategoryKey): void => {
    if (key === catKey) return;
    setCatKey(key);
    setListLoading(true);
    setListError(null);
    setRealItems([]);
    setPage(1);
    setHasMore(true);
  };

  /** 分页加载更多（同分类策略；失败静默停止分页） */
  const handleLoadMore = (): void => {
    if (listLoading || loadingMore || !hasMore || realItems.length === 0) return;
    const nextPage = page + 1;
    setLoadingMore(true);
    const source = getSourceByName(selectedSource) ?? getActiveSource();
    fetchCategoryPage(source, nextPage, catKey, typeIdRef.current, false)
      .then(more => {
        setRealItems(prev => dedupeVodItems([...prev, ...more]));
        setPage(nextPage);
        if (more.length === 0) setHasMore(false);
      })
      .catch(() => setHasMore(false))
      .finally(() => setLoadingMore(false));
  };

  // 网格数据：真实结果优先；仅「精选」在非加载且无真实结果时回退离线 mock 骨架
  const showMockFallback =
    realItems.length === 0 && !listLoading && catKey === 'all';
  const gridData: VodGridItem[] =
    realItems.length > 0
      ? realItems.map((item, i) => ({
          kind: 'real' as const,
          key: `real-vod-${String(item.vod_id)}-${i}`,
          item,
        }))
      : showMockFallback
        ? mockData.films.map((f, i) => ({
            kind: 'mock' as const,
            key: `vod-${f.title}-${i}`,
            film: f,
            index: i,
          }))
        : [];

  const keyExtractor = (gridItem: VodGridItem): string => gridItem.key;

  const renderGridItem = ({
    item: gridItem,
  }: {
    item: VodGridItem;
  }): React.ReactElement => {
    if (gridItem.kind === 'real') {
      const vod = gridItem.item;
      return (
        <VodRealPoster
          item={vod}
          width={cardWidth}
          sourceApi={activeSource.api}
          onPress={() =>
            navigation.navigate('VodDetail', {
              idx: 0,
              vodId: vod.vod_id,
              sourceApi: activeSource.api,
              title: String(vod.vod_name ?? ''),
            })
          }
        />
      );
    }
    return (
      <PosterCard
        item={gridItem.film}
        style={{width: cardWidth, marginBottom: 18}}
        onPress={() =>
          navigation.navigate('VodDetail', {
            idx: gridItem.film.idx ?? gridItem.index,
          })
        }
      />
    );
  };

  return (
    <View style={styles.root}>
      <FlatList
        style={styles.list}
        data={gridData}
        numColumns={3}
        keyExtractor={keyExtractor}
        renderItem={renderGridItem}
        columnWrapperStyle={styles.gridColumns}
        removeClippedSubviews
        initialNumToRender={9}
        maxToRenderPerBatch={6}
        windowSize={5}
        showsVerticalScrollIndicator={false}
        onEndReached={handleLoadMore}
        onEndReachedThreshold={0.4}
        ListEmptyComponent={
          listLoading ? (
            <View style={styles.centerState}>
              <ActivityIndicator size="large" color={colors.film} />
              <Text style={styles.centerStateText}>正在加载片库…</Text>
            </View>
          ) : catKey !== 'all' ? (
            <Empty
              icon="film"
              title="该分类暂无内容"
              description="换个分类或切换片源再试试。"
            />
          ) : listError ? (
            <Empty
              icon="film"
              title="片库暂时无法访问"
              description="网络或片源异常，可切换片源或稍后重试。"
            />
          ) : null
        }
        ListFooterComponent={
          loadingMore ? (
            <View style={styles.footerLoading}>
              <ActivityIndicator size="small" color={colors.film} />
              <Text style={styles.footerLoadingText}>加载更多…</Text>
            </View>
          ) : null
        }
        contentContainerStyle={[
          styles.content,
          {paddingTop: insets.top + 12},
          gridData.length === 0 ? styles.contentEmpty : null,
        ]}
        ListHeaderComponent={
          <View style={styles.gridHeader}>
            {/* ---------------- 标题行 + 源 Pill ---------------- */}
            <View style={styles.header}>
              <View style={styles.titleRow}>
                <View style={styles.titleBar} />
                <Text style={styles.title}>片库</Text>
              </View>
              <Pressable
                accessibilityRole="button"
                hitSlop={8}
                onPress={() => setSheetVisible(true)}
                style={({pressed}) => [
                  styles.sourcePillBtn,
                  pressed && styles.pressedSoft,
                ]}
              >
                <Text style={styles.sourcePillText} numberOfLines={1}>
                  {selectedSource}
                </Text>
                <Icon name="chevronDown" size={13} color={colors.muted} />
              </Pressable>
            </View>

            {/* ---------------- 搜索入口（搜索页含影视/音乐/书斋） ---------------- */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="搜索影视、音乐、书斋"
              style={({pressed}) => [
                styles.searchBox,
                pressed && styles.pressedSoft,
              ]}
              onPress={() => navigation.navigate('Search')}
            >
              <Icon name="search" size={16} color={colors.muted} />
              <Text style={styles.searchPlaceholder} numberOfLines={1}>
                搜索影视 / 音乐 / 书斋
              </Text>
            </Pressable>

            {/* ---------------- 分类 chips（横向滚动） ---------------- */}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.chipRow}
            >
              {VOD_CATEGORY_DEFS.map(c => (
                <Chip
                  key={c.key}
                  label={c.label}
                  tone="film"
                  active={catKey === c.key}
                  onPress={() => switchCategory(c.key)}
                />
              ))}
              <Chip
                label="直播"
                icon="tv"
                tone="film"
                onPress={() => navigation.navigate('Live')}
              />
            </ScrollView>

            {/* ---------------- 结果计数 / 分类 loading 提示 ---------------- */}
            <View style={styles.resultRow}>
              {listLoading ? (
                <>
                  <ActivityIndicator size="small" color={colors.film} />
                  <Text style={styles.resultCount}>正在切换分类…</Text>
                </>
              ) : (
                <Text style={styles.resultCount}>
                  {catKey === 'all' ? '精选片单' : `「${VOD_CATEGORY_DEFS.find(d => d.key === catKey)?.label ?? ''}」`}
                  {` · ${realItems.length} 部`}
                </Text>
              )}
            </View>
          </View>
        }
      />

      {/* ---------------- 片源切换 Sheet ---------------- */}
      <Sheet
        visible={sheetVisible}
        title="选择片源"
        items={sourceItems}
        selectedId={selectedSource}
        onClose={() => setSheetVisible(false)}
        onPick={item => {
          setSelectedSource(item.id);
          setActiveSourceName(item.id);
          setSourceVersion(v => v + 1);
          // 立即清空旧源列表并进入 loading
          setListLoading(true);
          setListError(null);
          setRealItems([]);
          setPage(1);
          setHasMore(true);
          setSheetVisible(false);
          showToast(`已切换到「${item.name}」`, 'film');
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
  content: {
    paddingHorizontal: 18,
    paddingBottom: 120,
  },
  contentEmpty: {
    flexGrow: 1,
  },
  pressedSoft: {
    opacity: 0.7,
  },

  /* 标题行 */
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    marginTop: 2,
    marginBottom: 12,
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
    backgroundColor: colors.film,
  },
  title: {
    fontSize: fontSize.f25,
    fontWeight: '900',
    color: colors.ink,
    letterSpacing: 0.5,
  },
  sourcePillBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexShrink: 1,
    paddingVertical: 4,
    paddingLeft: 10,
    paddingRight: 8,
    borderRadius: 999,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.lineSoft,
  },
  sourcePillText: {
    fontSize: fontSize.f12,
    fontWeight: '600',
    color: colors.muted,
    maxWidth: 132,
  },

  /* 搜索入口 */
  searchBox: {
    height: 40,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.lineSoft,
    marginBottom: 12,
  },
  searchPlaceholder: {
    flex: 1,
    minWidth: 0,
    fontSize: fontSize.f13,
    color: colors.muted2,
    fontWeight: '600',
  },

  /* chips */
  chipRow: {
    gap: 9,
    paddingRight: 18,
    paddingBottom: 4,
  },
  resultRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 10,
    minHeight: 20,
  },
  resultCount: {
    fontSize: fontSize.f12,
    fontWeight: '700',
    color: colors.muted2,
  },

  /* 网格 FlatList */
  list: {
    flex: 1,
  },
  gridHeader: {
    marginBottom: 14,
  },
  gridColumns: {
    gap: GRID_GAP,
  },
  cardPressed: {
    opacity: 0.92,
  },
  posterWrap: {
    width: '100%',
    aspectRatio: 3 / 4.2,
    borderRadius: radius.m,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface2,
  },
  posterTag: {
    position: 'absolute',
    top: 7,
    left: 7,
  },
  posterTitle: {
    marginTop: 8,
    fontSize: fontSize.f13,
    fontWeight: '700',
    lineHeight: 18,
    color: colors.ink,
  },
  posterSub: {
    marginTop: 2,
    fontSize: 10.5,
    color: colors.muted,
  },

  /* 空态 / 加载更多 */
  centerState: {
    paddingVertical: 56,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  centerStateText: {
    fontSize: fontSize.f13,
    fontWeight: '700',
    color: colors.muted,
  },
  footerLoading: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 16,
  },
  footerLoadingText: {
    fontSize: fontSize.f12,
    color: colors.muted,
    fontWeight: '600',
  },

  /* 底部源状态（保留 shadow 引用一致性） */
  srcLineCard: {
    marginTop: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.lineSoft,
    borderRadius: radius.m,
    paddingHorizontal: 14,
    paddingVertical: 13,
    ...shadow.card,
  },
  srcLineDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.ok,
    flex: 0,
  },
  srcLineText: {
    flex: 1,
    minWidth: 0,
    fontSize: fontSize.f12,
    color: colors.muted,
    lineHeight: 18,
  },
});
