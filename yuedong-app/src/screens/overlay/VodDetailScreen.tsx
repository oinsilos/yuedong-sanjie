/**
 * VodDetailScreen —— 影视详情覆盖屏（路由 VodDetail，参数 {idx, vodId?, sourceApi?, title?}）
 *
 * 真实链路：带 vodId 时从 vodCache 同步渲染并 fetchVodDetail 刷新；
 * hero / mock 片库按标题调用 findVodByTitle 在 11 个已验证源中解析真实详情。
 * 真实详情展示真实标题/简介/年份/类型/海报、真实选集与 vod_play_from 线路；
 * 解析失败时保留原有骨架结构，提示卡展示中性的失败/重试文案。
 */
import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  View,
  Text,
  ScrollView,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  ActivityIndicator,
} from 'react-native';
import type {DimensionValue} from 'react-native';
import {useNavigation, useRoute} from '@react-navigation/native';
import type {RouteProp} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import LinearGradient from 'react-native-linear-gradient';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import {colors, fontSize, radius} from '@/theme';
import type {RootStackParamList, VodItem} from '@/types';
import {mockData} from '@/data/mock';
import {Cover, prefetchCovers, Sheet, YButton, showToast} from '@/components';
import type {SheetItem} from '@/components';
import {
  ensureVodSources,
  fetchVodDetail,
  findVodByTitle,
  getActiveSource,
  getSourceByApi,
  getSourceByName,
  parsePlayUrl,
  sanitizeVodRemarks,
  setActiveSourceName,
  stripHtml,
  VOD_SOURCES,
  VodApiError,
} from '@/services/vodApi';
import type {MaccmsItem, VodLine, VodSourceApi} from '@/services/vodApi';
import {cacheVod, getCachedVod} from '@/services/vodCache';
import {CircleButton} from './widgets';

type Nav = NativeStackNavigationProp<RootStackParamList>;
type VodDetailRoute = RouteProp<RootStackParamList, 'VodDetail'>;

const EPISODE_COUNT = 8;
const LINE_TABS = ['线路 1', '线路 2', '线路 3'];

/**
 * 线路展示名（仅 UI 层）：vod_play_from 为 gsm3u8 等内部/协议标识时
 * 统一显示「线路 N」；若源下发的是中文名则直接展示中文名。
 */
function lineDisplayName(line: VodLine | null | undefined, index: number): string {
  // 新模型字段为 name；旧缓存可能只有 from，两者都兼容
  const from = String(line?.name ?? line?.from ?? '').trim();
  if (/[一-龥]/.test(from)) return from;
  return `线路 ${index + 1}`;
}

/**
 * 按钮下方展示的真实集名：仅当集名携带额外信息（非纯「第N集」、非纯数字）时展示，
 * 避免与主按钮统一文案「播放 第NN集」重复。
 */
function extraEpName(name: string | undefined): string | null {
  const n = String(name ?? '').trim();
  if (!n) return null;
  if (/^\d+$/.test(n)) return null;
  if (/^第\s*\d+\s*[集期话]?$/.test(n.replace(/\s/g, ''))) return null;
  return n;
}

function errorMessage(err: unknown): string {
  if (err instanceof VodApiError) return err.message;
  if (err instanceof Error) return err.message;
  return String(err);
}

/** 取第一个可用的真实封面 URL（过滤占位 text_to_image 地址） */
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

/** 简介底部两条骨架条（半透明脉冲） */
function SkeletonBar({width}: {width: DimensionValue}): React.ReactElement {
  const opacity = useSharedValue(0.4);
  useEffect(() => {
    opacity.value = withRepeat(withTiming(1, {duration: 850}), -1, true);
  }, [opacity]);
  const animatedStyle = useAnimatedStyle(() => ({opacity: opacity.value}));
  return <Animated.View style={[styles.skeleton, {width}, animatedStyle]} />;
}

export default function VodDetailScreen(): React.ReactElement {
  const navigation = useNavigation<Nav>();
  const route = useRoute<VodDetailRoute>();
  const insets = useSafeAreaInsets();
  const {width: winW} = useWindowDimensions();

  const paramVodId = route.params?.vodId;
  const paramSourceApi = route.params?.sourceApi;
  const paramTitle = route.params?.title;
  const idx = route.params?.idx ?? 0;
  const isHero = idx === 'hero';

  const [sourceSheetVisible, setSourceSheetVisible] = useState(false);
  const [sourceId, setSourceId] = useState<string>(() => {
    const s = getSourceByApi(paramSourceApi) ?? getActiveSource();
    return s.name;
  });
  const [, setSourceVersion] = useState(0);

  // 幂等 hydrate 远程影视源（失败静默回退内联 11 条）
  useEffect(() => {
    let alive = true;
    ensureVodSources()
      .then(() => {
        if (alive) setSourceVersion(v => v + 1);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  const [lineIdx, setLineIdx] = useState(0);
  const [selectedEp, setSelectedEp] = useState(0);
  const [saved, setSaved] = useState(false);

  const [realItem, setRealItem] = useState<MaccmsItem | null>(null);
  const [realLines, setRealLines] = useState<VodLine[]>([]);
  const [realSource, setRealSource] = useState<VodSourceApi>(
    () => getSourceByApi(paramSourceApi) ?? getActiveSource(),
  );
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const requestSeq = useRef(0);

  const fallbackFilm: VodItem = {title: mockData.hero.title, sub: mockData.hero.meta};
  const film = useMemo<VodItem>(
    () =>
      (isHero ? undefined : mockData.films[Number(idx)]) ??
      mockData.films[0] ??
      fallbackFilm,
    // fallbackFilm 为每次渲染重建的常量，刻意不进 deps
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [idx, isHero],
  );
  const targetTitle = paramTitle ?? (isHero ? mockData.hero.title : film.title);

  useEffect(() => {
    const seq = ++requestSeq.current;
    const isStale = (): boolean => seq !== requestSeq.current;
    setDetailError(null);
    setLineIdx(0);
    setSelectedEp(0);

    // 真实 vod_id：优先 vodCache 同步渲染，再 fetchVodDetail 刷新
    if (
      paramVodId !== undefined &&
      paramVodId !== null &&
      String(paramVodId) !== ''
    ) {
      const cached = getCachedVod(paramVodId, paramSourceApi);
      const source =
        getSourceByApi(paramSourceApi) ?? cached?.source ?? getActiveSource();
      setRealSource(source);
      setSourceId(source.name);
      if (cached) {
        setRealItem(cached.item);
        setRealLines(
          cached.lines.length > 0 ? cached.lines : parsePlayUrl(cached.item),
        );
      }
      setDetailLoading(true);
      fetchVodDetail(source, paramVodId)
        .then(item => {
          if (isStale() || !item) return;
          const lines = parsePlayUrl(item);
          setRealItem(item);
          setRealLines(lines);
          cacheVod({item, source, lines});
        })
        .catch(err => {
          if (!isStale()) setDetailError(errorMessage(err));
        })
        .finally(() => {
          if (!isStale()) setDetailLoading(false);
        });
      return;
    }

    // hero / mock 片库：按标题真实搜索（hero 即「明日乐园」）
    setRealItem(null);
    setRealLines([]);
    setDetailLoading(true);
    findVodByTitle(targetTitle, getActiveSource())
      .then(match => {
        if (isStale()) return;
        setRealItem(match.item);
        setRealLines(match.lines);
        setRealSource(match.source);
        setSourceId(match.source.name);
        cacheVod({item: match.item, source: match.source, lines: match.lines});
      })
      .catch(err => {
        if (!isStale()) setDetailError(errorMessage(err));
      })
      .finally(() => {
        if (!isStale()) setDetailLoading(false);
      });
  }, [paramVodId, paramSourceApi, targetTitle, idx]);

  const title = realItem?.vod_name || targetTitle;
  const currentLine =
    realLines.length > 0
      ? realLines[Math.min(lineIdx, realLines.length - 1)]
      : null;
  const episodes = currentLine?.episodes ?? [];
  const activeEpIndex =
    episodes.length > 0 ? Math.min(selectedEp, episodes.length - 1) : 0;
  const activeEp = episodes[activeEpIndex];

  // 顶部胶囊：真实数据只显示源站备注（净化后的 vod_remarks，如「更新至09集」「全16集」）；
  // 没有备注则不显示胶囊，绝不再把更新备注误当「当前选集」。离线骨架保留 mock 副标题。
  const sub = realItem
    ? (sanitizeVodRemarks(realItem.vod_remarks) ?? '')
    : isHero
      ? mockData.hero.meta
      : film.sub ?? '';
  const tag = isHero ? '焦点新剧' : film.tag ?? '焦点新剧';
  /** 当前选中集的附加真实集名（如「夜航」）；纯「第N集」不重复展示 */
  const activeEpExtra = extraEpName(activeEp?.name);
  const poster = realItem
    ? pickCoverUrl(realItem.cover, realItem.vod_pic)
    : undefined;
  const description = realItem
    ? stripHtml(realItem.vod_content) ||
      stripHtml(realItem.vod_blurb) ||
      `《${title}》暂无简介。`
    : `《${title}》暂无更多简介，可直接选集播放。`;

  const episodeWidth = (winW - 36 - 3 * 10) / 4;

  useEffect(() => {
    if (poster) prefetchCovers([poster]);
  }, [poster]);

  const sourceItems: SheetItem[] = VOD_SOURCES.map(v => ({
    id: v.name,
    name: v.name,
    sub: v.total > 0 ? `片库 ${v.total.toLocaleString()}` : undefined,
    tone: 'film' as const,
  }));

  const playEpisode = (epIdx: number): void => {
    setSelectedEp(epIdx);
    const ep = episodes[epIdx];
    if (!currentLine || !ep) {
      // 离线骨架：只传剧名 + 期望集下标，播放器自动解析真实直链后落到该集
      navigation.navigate('VodPlayer', {
        title,
        cover: poster || film.cover,
        epIndex: epIdx,
      });
      return;
    }
    let url = ep.url;
    if (ep.isDirect !== true) {
      const alt = episodes.find(
        e => e.name === ep.name && (e.isDirect === true || /\.(m3u8|mp4|flv)(\?|#|$)/i.test(e.url)),
      );
      if (alt) {
        url = alt.url;
      } else {
        showToast('该集暂不支持直接播放，可尝试切换线路', 'film');
      }
    }
    // 统一导航契约：title 仅剧名；集信息走 lineIndex/epIndex/epName/totalCount
    navigation.navigate('VodPlayer', {
      title,
      cover: poster || film.cover,
      url,
      lines: realLines,
      lineIndex: lineIdx,
      epIndex: epIdx,
      epName: ep.name,
      totalCount: episodes.length,
      sourceApi: realSource.api,
      sourceName: realSource.name,
      vodId: realItem?.vod_id,
    });
  };

  const switchSource = (name: string): void => {
    setSourceSheetVisible(false);
    const picked = getSourceByName(name);
    if (!picked) return;
    setSourceId(picked.name);
    setActiveSourceName(picked.name);
    showToast(`已切换到「${picked.name}」`, 'film');
    const seq = ++requestSeq.current;
    setDetailLoading(true);
    setDetailError(null);
    setLineIdx(0);
    setSelectedEp(0);
    findVodByTitle(title, picked)
      .then(match => {
        if (seq !== requestSeq.current) return;
        setRealItem(match.item);
        setRealLines(match.lines);
        setRealSource(match.source);
        setSourceId(match.source.name);
        cacheVod({item: match.item, source: match.source, lines: match.lines});
      })
      .catch(err => {
        if (seq === requestSeq.current) {
          setDetailError(errorMessage(err));
          setSourceId(realSource.name);
          showToast(`「${picked.name}」解析失败，已保留当前线路`, 'film');
        }
      })
      .finally(() => {
        if (seq === requestSeq.current) setDetailLoading(false);
      });
  };

  return (
    <View style={styles.root}>
      <ScrollView
        style={styles.flex}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {/* 380 高深色封面区 */}
        <View style={styles.hero}>
          <Cover
            title={title}
            seed={isHero ? 'hero-backdrop' : `vod-${idx}`}
            kind={isHero ? 'BACKDROP' : 'FILM'}
            width="100%"
            height={380}
            radius={0}
            uri={poster}
          />
          <LinearGradient
            colors={['rgba(5,7,6,0.42)', 'rgba(5,7,6,0.05)', 'rgba(5,7,6,0.82)']}
            locations={[0, 0.42, 1]}
            style={StyleSheet.absoluteFill}
            pointerEvents="none"
          />
          <View style={styles.heroHead}>
            <Text style={styles.heroTitle} numberOfLines={2}>
              {title}
            </Text>
            <View style={styles.tagRow}>
              <View style={[styles.metaChip, styles.tagBrand]}>
                <Text style={styles.tagBrandText}>{tag}</Text>
              </View>
              {sub ? (
                <View style={styles.metaChip}>
                  <Text style={styles.metaChipText} numberOfLines={1}>
                    {sub}
                  </Text>
                </View>
              ) : null}
              {realItem ? (
                <View style={styles.metaChip}>
                  <Text style={styles.metaChipText}>{realSource.name}</Text>
                </View>
              ) : null}
            </View>
          </View>
        </View>

        {/* 白色内容区 */}
        <View style={styles.body}>
          <View style={styles.actionRow}>
            <YButton
              title={`播放 第${activeEpIndex + 1}集`}
              icon="play"
              variant="primary"
              onPress={() => playEpisode(activeEpIndex)}
              style={styles.playBtn}
            />
            <YButton
              title="选源"
              icon="list"
              variant="ghost"
              onPress={() => setSourceSheetVisible(true)}
              style={styles.sourceBtn}
            />
          </View>
          {/* 当前集携带真实附加集名（如「夜航」）时在按钮下方展示，主按钮文案保持可预期 */}
          {activeEpExtra ? (
            <Text style={styles.activeEpExtra} numberOfLines={1}>
              当前选集：第{activeEpIndex + 1}集 · {activeEpExtra}
            </Text>
          ) : null}

          {/* 详情加载/异常的安静提示（线路与选集在下方选择） */}
          {detailLoading || detailError ? (
            <View style={styles.srcCard}>
              <View style={styles.srcTextWrap}>
                <Text style={styles.srcText} numberOfLines={2}>
                  {detailLoading
                    ? '正在加载详情…'
                    : realItem
                      ? '详情刷新失败，当前展示缓存内容'
                      : '暂时无法获取详情，请检查网络后重试'}
                </Text>
              </View>
              {detailLoading ? (
                <ActivityIndicator size="small" color={colors.brand} />
              ) : null}
            </View>
          ) : null}

          {/* 选集：「共 N 集」N 永远取当前线路 episodes.length；无真实线路时不展示集数 */}
          <View style={styles.sectionHead}>
            <Text style={styles.sectionTitle}>选集</Text>
            {episodes.length > 0 ? (
              <Text style={styles.sectionSub}>共 {episodes.length} 集</Text>
            ) : null}
          </View>
          {episodes.length > 0 ? (
            <View style={styles.epGrid}>
              {episodes.map((ep, i) => {
                const active = i === activeEpIndex;
                return (
                  <Pressable
                    key={`ep-${i}-${ep.name}`}
                    accessibilityRole="button"
                    accessibilityState={{selected: active}}
                    style={({pressed}) => [
                      styles.epBtn,
                      {width: episodeWidth},
                      active ? styles.epActive : styles.epIdle,
                      pressed ? styles.epPressed : null,
                    ]}
                    onPress={() => playEpisode(i)}
                  >
                    <Text
                      style={[
                        styles.epText,
                        active ? styles.epTextActive : styles.epTextIdle,
                      ]}
                      numberOfLines={1}
                      adjustsFontSizeToFit
                    >
                      {ep.name}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ) : (
            <View style={styles.epGrid}>
              {Array.from({length: EPISODE_COUNT}, (_, i) => {
                const no = i + 1;
                const active = no === 1;
                return (
                  <Pressable
                    key={`ep-${no}`}
                    accessibilityRole="button"
                    style={({pressed}) => [
                      styles.epBtn,
                      {width: episodeWidth},
                      active ? styles.epActive : styles.epIdle,
                      pressed ? styles.epPressed : null,
                    ]}
                    onPress={() => playEpisode(i)}
                  >
                    <Text
                      style={[
                        styles.epText,
                        active ? styles.epTextActive : styles.epTextIdle,
                      ]}
                    >
                      {String(no).padStart(2, '0')}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          )}

          {/* 播放线路 tabs */}
          <Text style={[styles.sectionTitle, {marginTop: 26}]}>播放线路</Text>
          <View style={styles.lineRow}>
            {realLines.length > 0
              ? realLines.map((line, i) => {
                  const active = lineIdx === i;
                  return (
                    <Pressable
                      key={`line-${line.name ?? line.from ?? i}-${i}`}
                      accessibilityRole="button"
                      accessibilityState={{selected: active}}
                      onPress={() => {
                        setLineIdx(i);
                        setSelectedEp(0);
                      }}
                      style={({pressed}) => [
                        styles.lineTab,
                        active ? styles.lineTabActive : styles.lineTabIdle,
                        pressed ? styles.epPressed : null,
                      ]}
                    >
                      <Text
                        style={[
                          styles.lineText,
                          active ? styles.lineTextActive : styles.lineTextIdle,
                        ]}
                      >
                        {lineDisplayName(line, i)}
                      </Text>
                    </Pressable>
                  );
                })
              : LINE_TABS.map((label, i) => {
                  const active = lineIdx === i;
                  return (
                    <Pressable
                      key={label}
                      accessibilityRole="button"
                      onPress={() => setLineIdx(i)}
                      style={({pressed}) => [
                        styles.lineTab,
                        active ? styles.lineTabActive : styles.lineTabIdle,
                        pressed ? styles.epPressed : null,
                      ]}
                    >
                      <Text
                        style={[
                          styles.lineText,
                          active ? styles.lineTextActive : styles.lineTextIdle,
                        ]}
                      >
                        {label}
                      </Text>
                    </Pressable>
                  );
                })}
          </View>

          {/* 简介 */}
          <Text style={[styles.sectionTitle, {marginTop: 26}]}>简介</Text>
          <Text style={styles.descText}>{description}</Text>
          {!realItem ? (
            <>
              <SkeletonBar width="92%" />
              <SkeletonBar width="78%" />
            </>
          ) : null}
        </View>
      </ScrollView>

      {/* 顶部悬浮玻璃导航钮 */}
      <View style={[styles.navRow, {top: insets.top + 6}]} pointerEvents="box-none">
        <CircleButton
          icon="back"
          variant="glass"
          accessibilityLabel="返回"
          onPress={() => navigation.goBack()}
        />
        <CircleButton
          icon="bookmark"
          variant="glass"
          accessibilityLabel="收藏"
          iconColor={saved ? colors.brand : '#FFFFFF'}
          onPress={() => {
            setSaved(v => !v);
            showToast(saved ? '已取消收藏' : '已加入收藏', 'brand');
          }}
        />
      </View>

      <Sheet
        visible={sourceSheetVisible}
        title="选择片源"
        items={sourceItems}
        selectedId={sourceId}
        onClose={() => setSourceSheetVisible(false)}
        onPick={item => switchSource(item.id)}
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
  scrollContent: {
    paddingBottom: 44,
  },
  hero: {
    height: 380,
    width: '100%',
    backgroundColor: '#120a06',
  },
  heroHead: {
    position: 'absolute',
    left: 18,
    right: 18,
    bottom: 18,
  },
  heroTitle: {
    color: '#FFFFFF',
    fontSize: fontSize.f30,
    fontWeight: '900',
    letterSpacing: 1,
    textShadowColor: 'rgba(0,0,0,0.45)',
    textShadowRadius: 12,
    textShadowOffset: {width: 0, height: 4},
  },
  tagRow: {
    marginTop: 13,
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  metaChip: {
    height: 27,
    paddingHorizontal: 12,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(255,255,255,0.16)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.22)',
    justifyContent: 'center',
    maxWidth: 230,
  },
  metaChipText: {
    color: 'rgba(255,255,255,0.92)',
    fontSize: fontSize.f11,
    fontWeight: '700',
  },
  tagBrand: {
    backgroundColor: colors.brand,
    borderColor: colors.brand,
  },
  tagBrandText: {
    color: '#FFFFFF',
    fontSize: fontSize.f11,
    fontWeight: '900',
  },
  navRow: {
    position: 'absolute',
    left: 16,
    right: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  body: {
    marginTop: -16,
    backgroundColor: colors.bg,
    borderTopLeftRadius: radius.l,
    borderTopRightRadius: radius.l,
    paddingHorizontal: 18,
    paddingTop: 20,
  },
  actionRow: {
    flexDirection: 'row',
    gap: 12,
  },
  playBtn: {
    flex: 1,
    height: 50,
  },
  sourceBtn: {
    flex: 1,
    height: 50,
  },
  activeEpExtra: {
    marginTop: 10,
    fontSize: fontSize.f12,
    fontWeight: '700',
    color: colors.film,
  },
  srcCard: {
    marginTop: 16,
    backgroundColor: colors.brandSoft,
    borderRadius: radius.m,
    borderWidth: 1,
    borderColor: 'rgba(201,58,34,0.16)',
    paddingVertical: 12,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  srcTextWrap: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  srcText: {
    fontSize: fontSize.f13,
    lineHeight: 20,
    color: colors.ink2,
  },
  sectionHead: {
    marginTop: 24,
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
  },
  sectionTitle: {
    fontSize: fontSize.f21,
    fontWeight: '900',
    color: colors.ink,
  },
  sectionSub: {
    fontSize: fontSize.f12,
    color: colors.muted2,
    fontWeight: '600',
  },
  epGrid: {
    marginTop: 14,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  epBtn: {
    height: 52,
    borderRadius: radius.m,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    paddingHorizontal: 6,
  },
  epActive: {
    backgroundColor: colors.brand,
    borderColor: colors.brand,
    shadowColor: colors.brand,
    shadowOpacity: 0.28,
    shadowRadius: 9,
    shadowOffset: {width: 0, height: 6},
    elevation: 4,
  },
  epIdle: {
    backgroundColor: colors.surface,
    borderColor: colors.line,
  },
  epPressed: {
    transform: [{scale: 0.95}],
    opacity: 0.9,
  },
  epText: {
    fontSize: fontSize.f16,
    fontWeight: '900',
    fontFamily: 'JetBrains Mono',
  },
  epTextActive: {
    color: '#FFFFFF',
  },
  epTextIdle: {
    color: colors.ink2,
  },
  lineRow: {
    marginTop: 14,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  lineTab: {
    height: 38,
    paddingHorizontal: 16,
    borderRadius: radius.pill,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  lineTabActive: {
    backgroundColor: colors.filmSoft,
    borderColor: 'rgba(194,102,10,0.45)',
  },
  lineTabIdle: {
    backgroundColor: colors.surface,
    borderColor: colors.line,
  },
  lineText: {
    fontSize: fontSize.f13,
    fontWeight: '800',
  },
  lineTextActive: {
    color: colors.film,
  },
  lineTextIdle: {
    color: colors.muted,
  },
  descText: {
    marginTop: 12,
    fontSize: fontSize.f14,
    lineHeight: 25,
    color: colors.muted,
  },
  skeleton: {
    marginTop: 12,
    height: 11,
    borderRadius: 6,
    backgroundColor: colors.surface3,
  },
});
