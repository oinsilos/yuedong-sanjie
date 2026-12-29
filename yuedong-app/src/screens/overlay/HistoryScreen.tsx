/**
 * HistoryScreen —— 播放 / 阅读历史（路由 History，参数 {tab?:'all'|'vod'|'music'|'book'}）
 *
 * 数据流：store.history（真实记录 real:true 优先 + mock 初始历史）+ store.clearHistory。
 * 真实记录带 nav 参数：影视 -> VodPlayer（直链/选集/线路）或 VodDetail（仅 vodId/title），
 * 直播 -> VodPlayer（isLive）或 Live；真实音乐 -> 听音 Tab；真实书籍 -> 书斋 Tab。
 */
import React, {useEffect, useMemo, useState} from 'react';
import {View, Text, SectionList, Pressable, StyleSheet} from 'react-native';
import {useNavigation, useRoute} from '@react-navigation/native';
import type {RouteProp} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {colors, fontSize, radius} from '@/theme';
import type {HistoryItem, HistoryType, RootStackParamList} from '@/types';
import {useAppStore} from '@/store/AppStore';
import {
  Cover,
  prefetchCovers,
  Empty,
  ProgressBar,
  showToast,
} from '@/components';
import type {CoverKind} from '@/components';
import {buildVodHistorySub} from '@/services/vodApi';
import {CircleButton, PillTabs} from './widgets';

type Nav = NativeStackNavigationProp<RootStackParamList>;
type HistoryRoute = RouteProp<RootStackParamList, 'History'>;
type HistTab = 'all' | 'vod' | 'music' | 'book';

const TAB_OPTIONS: Array<{key: HistTab; label: string}> = [
  {key: 'all', label: '全部'},
  {key: 'vod', label: '影视'},
  {key: 'music', label: '音乐'},
  {key: 'book', label: '书斋'},
];

const GROUP_META: Array<{key: Exclude<HistTab, 'all'>; label: string; types: HistoryType[]}> = [
  {key: 'vod', label: '影视 / 直播', types: ['vod', 'live']},
  {key: 'music', label: '音乐', types: ['music']},
  {key: 'book', label: '书斋', types: ['book']},
];

function coverKindFor(type: HistoryType): CoverKind {
  if (type === 'music') return 'MUSIC';
  if (type === 'book') return 'BOOK';
  if (type === 'live') return 'LIVE';
  return 'FILM';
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

/** 历史记录封面：影视/直播优先 cover/nav.cover，其余类型用 cover */
function historyCoverUri(item: HistoryItem): string | undefined {
  if (item.type === 'vod' || item.type === 'live') {
    return pickCoverUrl(item.cover, item.nav?.cover, item.coverRemote);
  }
  return pickCoverUrl(item.cover, item.coverRemote);
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * 旧版影视副标题净化（兼容持久化的老数据）：
 * 老格式可能是「第01集 · gsm3u8」「集名 · https://...」，只保留干净集名段并追加进度；
 * 新数据（带 epIndex/epName）统一走 buildVodHistorySub，保证全 App 文案一致。
 */
function legacyVodSubtitle(item: HistoryItem): string | undefined {
  const raw = String(item.sub ?? '').trim();
  // 只取第一个分隔段作为集名段（旧格式「集名 · 线路名/看到 x%」），
  // 避免把旧进度尾巴再拼一遍；整段剔除 URL 与 gsm3u8/m3u8 等技术 token。
  const firstSeg = raw.replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, ' ').split(/[·|/]/)[0] ?? '';
  const ep =
    firstSeg
      .split(/\s+/)
      .map(w => w.trim())
      .filter(Boolean)
      .filter(w => !/^(gsm3u8|hnm3u8|m3u8|mp4|https?:|file:)/i.test(w))
      .join(' ')
      .trim() || '正片';
  const progress = Math.max(0, Math.min(100, Math.round(item.progress ?? 0)));
  if (progress >= 98) return `${ep} · 已看完`;
  if (progress > 0) return `${ep} · 看到 ${progress}%`;
  return ep || undefined;
}

/**
 * 历史副标题（仅展示层）：
 * 音乐保留歌手；书籍保留章节；直播统一为「直播」；
 * 影视优先用结构化 epName/epIndex + 真实 progress 生成统一文案，
 * 旧记录退化为净化后的 sub，杜绝 gsm3u8/URL 与「两个集数」。
 */
function historySubtitle(item: HistoryItem): string | undefined {
  const raw = String(item.sub ?? '').trim();
  if (item.type === 'music' || item.type === 'book') {
    return raw || undefined;
  }
  if (item.type === 'live') {
    return '直播';
  }
  const hasEpFields =
    item.epName !== undefined ||
    item.epIndex !== undefined ||
    item.positionSec !== undefined;
  if (hasEpFields) {
    return buildVodHistorySub(
      item.epName,
      item.epIndex,
      item.progress ?? 0,
    );
  }
  return legacyVodSubtitle(item);
}

/** 真实历史时间：刚刚 / 今天 HH:mm / 昨天 HH:mm / M月D日 / YYYY-MM-DD */
function formatHistoryTime(item: HistoryItem): string | undefined {
  if (!item.real || !item.ts) return item.time;
  const date = new Date(item.ts);
  const ts = date.getTime();
  if (!Number.isFinite(ts)) return item.time;
  const now = new Date();
  const diff = now.getTime() - ts;
  if (diff >= 0 && diff < 60 * 1000) return '刚刚';
  if (
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  ) {
    return `今天 ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  }
  const yesterday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - 1,
  );
  if (
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate()
  ) {
    return `昨天 ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  }
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日`;
  }
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(
    date.getDate(),
  )}`;
}

function HistoryRow({item, onPress}: {item: HistoryItem; onPress: () => void}): React.ReactElement {
  const timeText = formatHistoryTime(item);
  const coverUri = historyCoverUri(item);
  const subtitle = historySubtitle(item);
  return (
    <Pressable
      accessibilityRole="button"
      style={({pressed}) => [styles.row, pressed && styles.rowPressed]}
      onPress={onPress}
    >
      <View style={styles.cover}>
        <Cover
          title={item.title}
          seed={item.id}
          kind={coverKindFor(item.type)}
          width="100%"
          height="100%"
          radius={13}
          uri={coverUri}
        />
      </View>
      <View style={styles.main}>
        <View style={styles.titleRow}>
          <Text style={styles.title} numberOfLines={1}>
            {item.title}
          </Text>
        </View>
        {subtitle ? (
          <Text style={styles.sub} numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
        {item.progress != null ? (
          <ProgressBar value={item.progress} height={3.5} style={styles.bar} />
        ) : null}
      </View>
      {timeText ? (
        <Text style={styles.time} numberOfLines={1}>
          {timeText}
        </Text>
      ) : null}
    </Pressable>
  );
}

export default function HistoryScreen(): React.ReactElement {
  const navigation = useNavigation<Nav>();
  const route = useRoute<HistoryRoute>();
  const insets = useSafeAreaInsets();
  const {history, clearHistory} = useAppStore();

  const [tab, setTab] = useState<HistTab>(route.params?.tab ?? 'all');

  useEffect(() => {
    if (route.params?.tab) setTab(route.params.tab);
  }, [route.params?.tab]);

  const groups = useMemo(
    () =>
      GROUP_META.map(g => {
        const items = history.filter(h => g.types.includes(h.type));
        // 真实记录优先（按写入时间倒序），mock 记录保持原顺序
        const realItems = items
          .filter(h => h.real)
          .sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0));
        const mockItems = items.filter(h => !h.real);
        return {...g, items: [...realItems, ...mockItems]};
      }).filter(g => (tab === 'all' ? g.items.length > 0 : g.key === tab)),
    [history, tab],
  );

  const isEmpty = groups.every(g => g.items.length === 0);

  // 预热当前分组前 12 张真实封面（有界并发，失败静默）
  useEffect(() => {
    const uris: string[] = [];
    for (const g of groups) {
      for (const item of g.items) {
        const u = historyCoverUri(item);
        if (u) uris.push(u);
        if (uris.length >= 12) break;
      }
      if (uris.length >= 12) break;
    }
    prefetchCovers(uris);
  }, [groups]);

  const openItem = (item: HistoryItem): void => {
    const nav = item.nav;
    if (item.type === 'music') {
      // 音乐历史只持久化曲目元数据、不保存可恢复队列：统一回听音页重新搜索/点歌
      navigation.navigate('Main', {screen: 'music'});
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
    if (item.type === 'live') {
      if (nav?.url) {
        navigation.navigate('VodPlayer', {
          title: nav.title ?? item.title,
          cover: item.cover ?? nav.cover,
          isLive: true,
          url: nav.url,
          episodes: nav.episodes,
          epIndex: nav.epIndex ?? 0,
        });
      } else {
        navigation.navigate('Live');
      }
      return;
    }
    // 影视：用聚合记录里最新的 epIndex/lines/url 与 positionSec 续播，
    // 保证「点哪条历史就播到副标题所示那一集，并从上次秒数继续」。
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
        // 主标题只显示剧名（聚合 id 保证 item.title 不含集名）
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
        // 旧参数兜底（播放器内部归一化）
        episodes: legacyEps,
      });
    } else if (nav && (nav.vodId !== undefined || nav.sourceApi || nav.title)) {
      // 旧记录缺 url/lines：带 vodId/sourceApi/title 进详情重新拉取，由用户点选集
      navigation.navigate('VodDetail', {
        idx: 0,
        vodId: nav.vodId,
        sourceApi: nav.sourceApi,
        title: nav.title ?? item.title,
      });
    } else {
      navigation.navigate('VodDetail', {idx: item.idx ?? 0});
    }
  };

  return (
    <View style={styles.root}>
      {/* 顶部 */}
      <View style={[styles.header, {paddingTop: insets.top + 6}]}>
        <CircleButton icon="back" accessibilityLabel="返回" onPress={() => navigation.goBack()} />
        <Text style={styles.headerTitle}>播放 / 阅读历史</Text>
        <CircleButton
          icon="close"
          accessibilityLabel="清空历史"
          iconColor={colors.ink2}
          onPress={() => {
            clearHistory();
            showToast('历史记录已清空');
          }}
        />
      </View>

      <PillTabs
        style={styles.tabs}
        value={tab}
        onChange={setTab}
        options={TAB_OPTIONS}
      />

      {/* 分组历史：SectionList 虚拟化（最多 100 条），分组头随列表滚动 */}
      <SectionList
        style={styles.flex}
        contentContainerStyle={styles.scrollContent}
        sections={groups.map(g => ({...g, data: g.items}))}
        keyExtractor={(item, index) => `${item.id}-${index}`}
        renderItem={({item}) => (
          <HistoryRow item={item} onPress={() => openItem(item)} />
        )}
        renderSectionHeader={({section}) => (
          <View style={styles.groupLabelRow}>
            <Text style={styles.groupLabel}>{section.label}</Text>
            <View style={styles.groupLine} />
          </View>
        )}
        renderSectionFooter={() => <View style={styles.groupFooter} />}
        ListEmptyComponent={
          isEmpty ? (
            <Empty
              icon="clock"
              title="暂无浏览历史"
              description="看过的影视、听过的音乐与读过的书会出现在这里。"
            />
          ) : null
        }
        stickySectionHeadersEnabled={false}
        showsVerticalScrollIndicator={false}
        removeClippedSubviews
        initialNumToRender={12}
        maxToRenderPerBatch={8}
        windowSize={5}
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
    paddingBottom: 10,
  },
  headerTitle: {
    flex: 1,
    fontSize: fontSize.f21,
    fontWeight: '900',
    color: colors.ink,
  },
  tabs: {
    paddingHorizontal: 16,
    marginBottom: 4,
  },
  scrollContent: {
    paddingHorizontal: 10,
    paddingTop: 8,
    paddingBottom: 44,
  },
  groupFooter: {
    height: 10,
  },
  groupLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 10,
    marginTop: 16,
    marginBottom: 6,
  },
  groupLabel: {
    fontSize: fontSize.f15,
    fontWeight: '900',
    color: colors.muted,
    letterSpacing: 0.4,
    flex: 0,
  },
  groupLine: {
    flex: 1,
    height: 1,
    backgroundColor: colors.lineSoft,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 13,
    paddingVertical: 9,
    paddingHorizontal: 10,
    borderRadius: radius.m,
  },
  rowPressed: {
    backgroundColor: colors.surface2,
  },
  cover: {
    width: 48,
    height: 48,
    borderRadius: 13,
    overflow: 'hidden',
    flex: 0,
    backgroundColor: colors.surface3,
  },
  main: {
    flex: 1,
    minWidth: 0,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  title: {
    flexShrink: 1,
    fontSize: fontSize.f15,
    fontWeight: '800',
    color: colors.ink,
  },
  sub: {
    marginTop: 3,
    fontSize: fontSize.f11,
    color: colors.muted,
  },
  bar: {
    marginTop: 7,
  },
  time: {
    fontSize: fontSize.f11,
    color: colors.muted2,
    flex: 0,
    marginLeft: 8,
  },
});
