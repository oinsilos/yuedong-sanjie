/**
 * HomeScreen —— 主 Tab「首页」（信息架构重构版）
 *
 * 从上到下：
 * 1. 品牌行（App 标识 + 名称；搜索框已下沉到各板块页，首页不再保留）；
 * 2. 影视 / 听音 / 书斋 / 直播 四个分类大卡片（视觉与导航保持不动）；
 * 3. 「继续观看」：真实历史（影视 / 音乐 / 书籍），无记录时整个区块不渲染；
 * 4. 「我的下载与记录」：下载中心 + 播放 / 阅读历史，统一大白卡两行；
 * 5. 「热门影视」：fetchVodList 真实数据横向海报 rail（加载骨架 / 安静失败重试）。
 *
 * 首页不再包含任何写死的 mock 继续观看、热门音乐、推荐歌单或书斋榜单。
 */
import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {
  View,
  Text,
  ScrollView,
  Pressable,
  FlatList,
  StyleSheet,
} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useNavigation} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {colors, radius, fontSize, shadow} from '@/theme';
import type {HistoryItem, RootStackParamList} from '@/types';
import {ALL_SONGS} from '@/data/mock';
import {useAppStore} from '@/store/AppStore';
import {
  Cover,
  prefetchCovers,
  SectionHeader,
  Icon,
  showToast,
} from '@/components';
import type {IconName} from '@/components';
import {
  ensureVodSources,
  fetchVodList,
  getActiveSource,
} from '@/services/vodApi';
import type {MaccmsItem} from '@/services/vodApi';

type RootNav = NativeStackNavigationProp<RootStackParamList>;

/** 继续观看卡片尺寸（横向海报卡，宽约 150） */
const CONTINUE_CARD_W = 150;
const CONTINUE_COVER_H = 198;
/** 热门影视海报尺寸 */
const HOT_CARD_W = 124;
const HOT_COVER_H = 166;
/** 首页热门影视最多展示数量 */
const HOT_LIMIT = 12;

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
 * 继续观看副标题：直接使用历史写入方净化好的 h.sub；
 * 仅在 sub 为空时按真实 progress 生成中文进度文案，不自行拼接技术字段。
 */
function resolveContinueSubtitle(h: HistoryItem): string {
  const sub = (h.sub ?? '').trim();
  if (sub) return sub;
  const progress = Math.max(0, Math.min(100, Math.round(h.progress ?? 0)));
  if (progress >= 100) return '已看完';
  if (progress > 0) return `看到 ${progress}%`;
  if (h.type === 'music') return '继续收听';
  if (h.type === 'book') return '继续阅读';
  return '继续观看';
}

interface RealmEntry {
  key: string;
  label: string;
  icon: IconName;
  onPress: () => void;
}

/** 品牌三色圆点 Logo（对应 Web .brand-mark 三圆点） */
function BrandMark(): React.ReactElement {
  return (
    <View style={styles.brandMark}>
      <View style={[styles.brandDot, styles.brandDotOrange]} />
      <View style={[styles.brandDot, styles.brandDotGreen]} />
      <View style={[styles.brandDot, styles.brandDotPurple]} />
    </View>
  );
}

/** 「我的下载与记录」白卡行 */
interface EntryRowProps {
  icon: IconName;
  iconColor: string;
  iconBg: string;
  title: string;
  sub: string;
  last?: boolean;
  onPress: () => void;
}

function EntryRow({
  icon,
  iconColor,
  iconBg,
  title,
  sub,
  last = false,
  onPress,
}: EntryRowProps): React.ReactElement {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({pressed}) => [
        styles.entryRow,
        last && styles.entryRowLast,
        pressed && styles.entryPressed,
      ]}
    >
      <View style={[styles.entryIcon, {backgroundColor: iconBg}]}>
        <Icon name={icon} size={20} color={iconColor} />
      </View>
      <View style={styles.entryText}>
        <Text style={styles.entryTitle} numberOfLines={1}>
          {title}
        </Text>
        <Text style={styles.entrySub} numberOfLines={1}>
          {sub}
        </Text>
      </View>
      <Icon name="chevronRight" size={17} color={colors.muted2} />
    </Pressable>
  );
}

export default function HomeScreen(): React.ReactElement {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<RootNav>();
  const {playTrack, history, tasks} = useAppStore();

  /* ---------------- 继续观看：真实历史，影视优先，按时间倒序前 10 ---------------- */
  const continueItems = useMemo(() => {
    const eligible = history.filter(
      h => h.type === 'vod' || h.type === 'music' || h.type === 'book',
    );
    const timeOf = (h: HistoryItem): number => h.updatedAt ?? h.ts ?? 0;
    const vodItems = eligible
      .filter(h => h.type === 'vod')
      .sort((a, b) => timeOf(b) - timeOf(a));
    const otherItems = eligible
      .filter(h => h.type !== 'vod')
      .sort((a, b) => timeOf(b) - timeOf(a));
    return [...vodItems, ...otherItems].slice(0, 10);
  }, [history]);

  /* ---------------- 热门影视：真实 maccms 列表 ---------------- */
  const [hotItems, setHotItems] = useState<MaccmsItem[]>([]);
  const [hotLoading, setHotLoading] = useState(true);
  const [hotError, setHotError] = useState(false);
  const [hotSourceApi, setHotSourceApi] = useState<string>('');

  const loadHot = useCallback(async (): Promise<void> => {
    setHotLoading(true);
    setHotError(false);
    try {
      // 确保远程影视源已 hydrate（失败静默回退内联源）
      await ensureVodSources();
      const source = getActiveSource();
      const list = await fetchVodList(source, 1, 8000);
      setHotSourceApi(source.api);
      setHotItems(list.slice(0, HOT_LIMIT));
    } catch (err) {
      console.warn('首页热门影视加载失败：', err);
      setHotError(true);
    } finally {
      setHotLoading(false);
    }
  }, []);

  useEffect(() => {
    loadHot().catch(() => undefined);
  }, [loadHot]);

  // 预热继续观看 + 热门影视封面（有界并发，失败静默）
  useEffect(() => {
    const urls: string[] = [];
    for (const h of continueItems) {
      const u = pickCoverUrl(h.cover, h.nav?.cover, h.coverRemote);
      if (u) urls.push(u);
      if (urls.length >= 10) break;
    }
    for (const item of hotItems.slice(0, 8)) {
      const u = pickCoverUrl(item.cover, item.vod_pic);
      if (u) urls.push(u);
    }
    prefetchCovers(urls.slice(0, 18));
  }, [continueItems, hotItems]);

  /**
   * 继续观看点击跳转（与 HistoryScreen 成熟逻辑保持一致）：
   * 影视 -> VodPlayer 续播 / VodDetail 重拉；音乐 -> 播放或听音 Tab；
   * 书籍 -> Reader 或书斋 Tab；影视无 nav 时退化为历史页。
   */
  const openHistoryItem = useCallback(
    (item: HistoryItem): void => {
      const nav = item.nav;

      if (item.type === 'music') {
        if (item.real) {
          navigation.navigate('Main', {screen: 'music'});
        } else {
          playTrack(item.idx ?? 0, ALL_SONGS);
        }
        return;
      }

      if (item.type === 'book') {
        if (item.real) {
          navigation.navigate('Main', {screen: 'book'});
          showToast('请在书斋重新打开该书继续阅读', 'book');
        } else {
          navigation.navigate('Reader', {idx: item.idx ?? 0});
        }
        return;
      }

      // 影视：用聚合记录里最新的 epIndex/lines/url 与 positionSec 续播
      const lineIndex = item.lineIndex ?? nav?.lineIndex ?? 0;
      const epIndex = item.epIndex ?? nav?.epIndex ?? 0;
      const lines = nav?.lines;
      const lineEps = lines?.[lineIndex]?.episodes;
      const legacyEps = nav?.episodes;
      const epName =
        item.epName ??
        nav?.epName ??
        lineEps?.[epIndex]?.name ??
        (Array.isArray(legacyEps) ? legacyEps[epIndex]?.name : undefined);
      const resumeUrl =
        nav?.url ??
        lineEps?.[epIndex]?.url ??
        (Array.isArray(legacyEps) ? legacyEps[epIndex]?.url : undefined);
      const positionSec = item.positionSec ?? nav?.positionSec;
      const canPlay =
        !!resumeUrl ||
        (!!lineEps && lineEps.length > 0) ||
        (Array.isArray(legacyEps) && legacyEps.length > 0) ||
        (!!lines && lines.length > 0);

      if (nav && canPlay) {
        navigation.navigate('VodPlayer', {
          title: item.title,
          cover: item.cover ?? item.coverRemote ?? nav.cover,
          url: resumeUrl,
          vodId: nav.vodId,
          sourceApi: nav.sourceApi,
          lines,
          lineIndex,
          epIndex,
          epName,
          totalCount: lineEps?.length ?? nav?.totalCount,
          positionSec,
          durationSec: item.durationSec ?? nav?.durationSec,
          episodes: legacyEps,
        });
      } else if (
        nav &&
        (nav.vodId !== undefined || nav.sourceApi || nav.title)
      ) {
        navigation.navigate('VodDetail', {
          idx: 0,
          vodId: nav.vodId,
          sourceApi: nav.sourceApi,
          title: nav.title ?? item.title,
        });
      } else {
        // 无可用跳转参数：退化为历史页，由用户在完整列表中选择
        navigation.navigate('History');
      }
    },
    [navigation, playTrack],
  );

  // BottomTabs 路由名为小写 'home' | 'vod' | 'music' | 'book' | 'me'，
  // 不在 RootStackParamList 中；切 Tab 局部走 any（React Navigation 会向父导航冒泡）。
  const switchTab = (name: 'vod' | 'music' | 'book') => {
    (navigation as unknown as {navigate: (n: string) => void}).navigate(name);
  };

  // 四个分类入口：等宽等高、统一样式；分类仅靠线性图标与文字区分
  const realms: RealmEntry[] = [
    {
      key: 'film',
      label: '影视',
      icon: 'film',
      onPress: () => switchTab('vod'),
    },
    {
      key: 'music',
      label: '听音',
      icon: 'note',
      onPress: () => switchTab('music'),
    },
    {
      key: 'book',
      label: '书斋',
      icon: 'book',
      onPress: () => switchTab('book'),
    },
    {
      key: 'live',
      label: '直播',
      icon: 'tv',
      onPress: () => navigation.navigate('Live'),
    },
  ];

  const ingCount = tasks.filter(t => t.status === 'ing').length;

  const renderContinueItem = useCallback(
    ({item}: {item: HistoryItem}): React.ReactElement => {
      const progress = Math.max(
        0,
        Math.min(100, Math.round(item.progress ?? 0)),
      );
      const coverUri = pickCoverUrl(
        item.cover,
        item.nav?.cover,
        item.coverRemote,
      );
      const coverKind =
        item.type === 'music' ? 'MUSIC' : item.type === 'book' ? 'BOOK' : 'FILM';
      return (
        <Pressable
          accessibilityRole="button"
          style={({pressed}) => [
            styles.continueCard,
            pressed && styles.pressedScale,
          ]}
          onPress={() => openHistoryItem(item)}
        >
          <View style={styles.continueCoverWrap}>
            <Cover
              title={item.title}
              seed={item.id}
              kind={coverKind}
              width={CONTINUE_CARD_W}
              height={CONTINUE_COVER_H}
              radius={16}
              uri={coverUri}
            />
            {progress > 0 ? (
              <View style={styles.continueProgressTrack} pointerEvents="none">
                <View
                  style={[
                    styles.continueProgressFill,
                    {width: `${progress}%`},
                  ]}
                />
              </View>
            ) : null}
          </View>
          <Text style={styles.continueTitle} numberOfLines={1}>
            {item.title}
          </Text>
          <Text style={styles.continueSub} numberOfLines={1}>
            {resolveContinueSubtitle(item)}
          </Text>
        </Pressable>
      );
    },
    [openHistoryItem],
  );

  const renderHotItem = useCallback(
    ({item}: {item: MaccmsItem}): React.ReactElement => {
      const title = String(item.vod_name ?? '');
      const uri = pickCoverUrl(item.cover, item.vod_pic);
      const remarks = item.vod_remarks
        ? String(item.vod_remarks).trim().slice(0, 12)
        : '';
      const meta = [item.type_name, item.vod_year]
        .filter(v => v !== undefined && v !== null && String(v) !== '')
        .join(' · ');
      const sub = remarks || meta;
      return (
        <Pressable
          accessibilityRole="button"
          style={({pressed}) => [styles.hotCard, pressed && styles.pressedScale]}
          onPress={() =>
            navigation.navigate('VodDetail', {
              idx: 0,
              vodId: item.vod_id,
              sourceApi: hotSourceApi || getActiveSource().api,
              title,
            })
          }
        >
          <View style={styles.hotPosterWrap}>
            <Cover
              title={title}
              seed={`vod-${String(item.vod_id)}`}
              kind="FILM"
              width={HOT_CARD_W}
              height={HOT_COVER_H}
              radius={14}
              uri={uri}
            />
          </View>
          <Text style={styles.hotTitle} numberOfLines={1}>
            {title || '未命名影视'}
          </Text>
          {sub ? (
            <Text style={styles.hotSub} numberOfLines={1}>
              {sub}
            </Text>
          ) : null}
        </Pressable>
      );
    },
    [navigation, hotSourceApi],
  );

  const renderSkeletonItem = useCallback(
    ({index}: {index: number}): React.ReactElement => (
      <View key={`hot-skeleton-${index}`} style={styles.hotCard}>
        <View style={[styles.hotPosterWrap, styles.skeletonBlock]} />
        <View style={[styles.skeletonLine, styles.skeletonTitleLine]} />
        <View style={[styles.skeletonLine, styles.skeletonSubLine]} />
      </View>
    ),
    [],
  );

  return (
    <View style={styles.root}>
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[
          styles.content,
          {paddingTop: insets.top + 12},
        ]}
      >
        {/* ---------------- 品牌行：仅保留图标与名称 ---------------- */}
        <View style={styles.topRow}>
          <BrandMark />
          <Text style={styles.brandName} numberOfLines={1}>
            悦动三界
          </Text>
        </View>

        {/* ---------------- 四分类入口：一行四格等宽等高（保持不动） ---------------- */}
        <View style={styles.realmGrid}>
          {realms.map(r => (
            <Pressable
              key={r.key}
              accessibilityRole="button"
              onPress={r.onPress}
              style={({pressed}) => [
                styles.realmCard,
                pressed && styles.pressedSoft,
              ]}
            >
              <View style={styles.realmIcon}>
                <Icon name={r.icon} size={24} color={colors.brand} />
              </View>
              <Text style={styles.realmLabel}>{r.label}</Text>
            </Pressable>
          ))}
        </View>

        {/* ---------------- 继续观看：无真实历史时整个区块不渲染 ---------------- */}
        {continueItems.length > 0 ? (
          <>
            <SectionHeader
              title="继续观看"
              accent={colors.film}
              actionText="片库"
              onAction={() => switchTab('vod')}
              style={styles.sectionHead}
            />
            <FlatList
              horizontal
              data={continueItems}
              keyExtractor={item => item.id}
              renderItem={renderContinueItem}
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.railContent}
              ItemSeparatorComponent={RailGap}
              removeClippedSubviews
            />
          </>
        ) : null}

        {/* ---------------- 我的下载与记录：统一大白卡两行 ---------------- */}
        <View style={styles.entryCard}>
          <EntryRow
            icon="download"
            iconColor={colors.brand}
            iconBg={colors.brandSoft}
            title="下载中心"
            sub={
              ingCount > 0 ? `${ingCount} 个进行中` : '歌曲、影视与书斋缓存'
            }
            onPress={() => navigation.navigate('Downloads', {tab: 'ing'})}
          />
          <EntryRow
            icon="clock"
            iconColor={colors.music}
            iconBg={colors.musicSoft}
            title="播放 / 阅读历史"
            sub={
              history.length > 0
                ? `${history.length} 条记录`
                : '看过的影视、听过的歌、读过的书'
            }
            last
            onPress={() => navigation.navigate('History')}
          />
        </View>

        {/* ---------------- 热门影视：真实数据 ---------------- */}
        <SectionHeader
          title="热门影视"
          accent={colors.film}
          actionText="更多"
          onAction={() => switchTab('vod')}
          style={styles.sectionHead}
        />
        {hotLoading ? (
          <FlatList
            horizontal
            data={[0, 1, 2, 3]}
            keyExtractor={item => `skeleton-${item}`}
            renderItem={renderSkeletonItem}
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.railContent}
            ItemSeparatorComponent={RailGap}
            scrollEnabled={false}
          />
        ) : hotError ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => loadHot()}
            style={({pressed}) => [
              styles.hotErrorCard,
              pressed && styles.pressedSoft,
            ]}
          >
            <Icon name="film" size={22} color={colors.muted2} />
            <Text style={styles.hotErrorTitle}>热门影视暂时没有加载出来</Text>
            <Text style={styles.hotErrorAction}>点击重试</Text>
          </Pressable>
        ) : hotItems.length > 0 ? (
          <FlatList
            horizontal
            data={hotItems}
            keyExtractor={(item, index) =>
              `hot-${String(item.vod_id)}-${index}`
            }
            renderItem={renderHotItem}
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.railContent}
            ItemSeparatorComponent={RailGap}
            removeClippedSubviews
          />
        ) : (
          <Pressable
            accessibilityRole="button"
            onPress={() => loadHot()}
            style={({pressed}) => [
              styles.hotErrorCard,
              pressed && styles.pressedSoft,
            ]}
          >
            <Icon name="film" size={22} color={colors.muted2} />
            <Text style={styles.hotErrorTitle}>暂时还没有可展示的影视</Text>
            <Text style={styles.hotErrorAction}>点击重新加载</Text>
          </Pressable>
        )}
      </ScrollView>
    </View>
  );
}

/** 横轨统一 12 间距 */
function RailGap(): React.ReactElement {
  return <View style={styles.railGap} />;
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  content: {
    paddingHorizontal: 16,
    paddingBottom: 120,
  },
  pressedSoft: {
    opacity: 0.88,
  },
  pressedScale: {
    transform: [{scale: 0.96}],
    opacity: 0.92,
  },

  /* 区块标题节奏统一 */
  sectionHead: {
    marginTop: 22,
    marginBottom: 12,
    marginHorizontal: 0,
  },

  /* 品牌行 */
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginBottom: 14,
  },
  brandMark: {
    width: 46,
    height: 46,
    borderRadius: 14,
    backgroundColor: colors.ink,
    flex: 0,
  },
  brandDot: {
    position: 'absolute',
    borderRadius: 999,
  },
  brandDotOrange: {
    width: 11,
    height: 11,
    top: 10,
    left: 10,
    backgroundColor: colors.film,
  },
  brandDotGreen: {
    width: 15,
    height: 15,
    top: 8,
    right: 8,
    backgroundColor: colors.music,
  },
  brandDotPurple: {
    width: 8,
    height: 8,
    bottom: 8,
    left: 19,
    backgroundColor: colors.book,
  },
  brandName: {
    flex: 1,
    minWidth: 0,
    fontSize: fontSize.f25,
    fontWeight: '900',
    color: colors.ink,
    letterSpacing: 0.5,
  },

  /* 四分类入口：四格等宽等高、统一圆角与同色系浅底 */
  realmGrid: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 16,
  },
  realmCard: {
    flex: 1,
    height: 96,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 20,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.lineSoft,
    ...shadow.card,
  },
  realmIcon: {
    width: 44,
    height: 44,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.brandSoft,
  },
  realmLabel: {
    marginTop: 8,
    fontSize: fontSize.f13,
    fontWeight: '800',
    color: colors.ink,
  },

  /* 横轨 */
  railContent: {
    paddingRight: 4,
    paddingVertical: 2,
  },
  railGap: {
    width: 12,
  },

  /* 继续观看卡 */
  continueCard: {
    width: CONTINUE_CARD_W,
    flex: 0,
  },
  continueCoverWrap: {
    width: CONTINUE_CARD_W,
    height: CONTINUE_COVER_H,
    borderRadius: 16,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface2,
  },
  continueProgressTrack: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 4,
    backgroundColor: 'rgba(255,255,255,0.25)',
  },
  continueProgressFill: {
    height: '100%',
    backgroundColor: colors.brand,
  },
  continueTitle: {
    marginTop: 9,
    fontSize: fontSize.f14,
    fontWeight: '800',
    color: colors.ink,
  },
  continueSub: {
    marginTop: 3,
    fontSize: fontSize.f11,
    color: colors.muted,
  },

  /* 我的下载与记录：统一大白卡 */
  entryCard: {
    marginTop: 22,
    backgroundColor: colors.surface,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: colors.lineSoft,
    paddingHorizontal: 16,
    paddingTop: 6,
    paddingBottom: 6,
    ...shadow.card,
  },
  entryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: colors.lineSoft,
  },
  entryRowLast: {
    borderBottomWidth: 0,
  },
  entryPressed: {
    opacity: 0.75,
  },
  entryIcon: {
    width: 42,
    height: 42,
    borderRadius: radius.s + 2,
    alignItems: 'center',
    justifyContent: 'center',
    flex: 0,
  },
  entryText: {
    flex: 1,
    minWidth: 0,
  },
  entryTitle: {
    fontSize: fontSize.f15,
    fontWeight: '800',
    color: colors.ink,
  },
  entrySub: {
    marginTop: 3,
    fontSize: fontSize.f11,
    color: colors.muted,
  },

  /* 热门影视海报卡 */
  hotCard: {
    width: HOT_CARD_W,
    flex: 0,
  },
  hotPosterWrap: {
    width: HOT_CARD_W,
    height: HOT_COVER_H,
    borderRadius: 14,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface2,
  },
  hotTitle: {
    marginTop: 9,
    fontSize: fontSize.f13,
    fontWeight: '800',
    color: colors.ink,
  },
  hotSub: {
    marginTop: 3,
    fontSize: fontSize.f11,
    color: colors.muted,
  },

  /* 热门骨架屏 */
  skeletonBlock: {
    backgroundColor: colors.surface3,
  },
  skeletonLine: {
    height: 12,
    borderRadius: 6,
    backgroundColor: colors.surface3,
    marginTop: 9,
  },
  skeletonTitleLine: {
    width: '82%',
  },
  skeletonSubLine: {
    width: '58%',
    marginTop: 6,
    height: 10,
  },

  /* 热门影视安静失败 / 空态 */
  hotErrorCard: {
    minHeight: 132,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: colors.lineSoft,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 20,
    ...shadow.card,
  },
  hotErrorTitle: {
    fontSize: fontSize.f13,
    fontWeight: '700',
    color: colors.muted,
    textAlign: 'center',
  },
  hotErrorAction: {
    fontSize: fontSize.f12,
    fontWeight: '900',
    color: colors.brand,
  },
});
