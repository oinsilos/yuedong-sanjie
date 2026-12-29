/**
 * BookScreen —— 主 Tab「书斋」
 * 像素参考：app-ui/preview/06-book.png + app.js viewBook()
 * 命中横幅 / 在线书源搜索（Legado 引擎，书源由服务器下发）/ 示例书架 / 热读榜
 */
import React, {useCallback, useEffect, useState} from 'react';
import {
  View,
  Text,
  FlatList,
  Pressable,
  StyleSheet,
  TextInput,
  ActivityIndicator,
  useWindowDimensions,
} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useNavigation} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {colors, radius, fontSize, fontFamily, shadow} from '@/theme';
import type {RootStackParamList} from '@/types';
import {mockData} from '@/data/mock';
import {Cover, ProgressBar, Tag, Icon, Empty, prefetchCovers} from '@/components';
import {
  loadBookSourcesRemote,
  searchBooks,
  getRecommendedKeyword,
} from '@/services/book/bookApi';
import type {
  BookSearchResponse,
  BookSearchResultItem,
} from '@/services/book/bookApi';

type RootNav = NativeStackNavigationProp<RootStackParamList>;

const SHELF_GAP = 14;
const SEARCH_LIMIT = 24;
const MAX_VISIBLE_RESULTS = 40;

/** 示例书架/榜单条目若带真实 coverUrl 则透传（无则回退 SVG 排版封面） */
function bookCoverUri(book: unknown): string | undefined {
  const record = book as {coverUrl?: unknown} | null;
  const value = record && typeof record.coverUrl === 'string' ? record.coverUrl.trim() : '';
  if (!value) return undefined;
  if (/^https?:\/\//i.test(value)) return value;
  if (value.startsWith('//')) return `https:${value}`;
  return undefined;
}

export default function BookScreen(): React.ReactElement {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<RootNav>();
  const {width: winWidth} = useWindowDimensions();

  // 双列书架：屏宽 - 左右页边距 36 - 列间距 14
  const shelfWidth = (winWidth - 18 * 2 - SHELF_GAP) / 2;

  const hitBook = mockData.books[0];
  const hitPercent = hitBook?.progress ?? mockData.counts.book_hit;

  /* ---------------- 在线书源搜索状态 ---------------- */
  const [keyword, setKeyword] = useState<string>(getRecommendedKeyword());
  const [searching, setSearching] = useState(false);
  // 详细巡检状态仅写入不展示，界面统一显示「正在搜索…」
  const [, setSearchStatus] = useState('');
  const [response, setResponse] = useState<BookSearchResponse | null>(null);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [showFailures, setShowFailures] = useState(false);

  const runSearch = useCallback(
    async (forceReload: boolean = false) => {
      const kw = keyword.trim() || getRecommendedKeyword();
      setKeyword(kw);
      setSearching(true);
      setShowFailures(false);
      setSourceError(null);
      setResponse(null);
      setSearchStatus('正在从服务器拉取书源清单…');
      try {
        const loaded = await loadBookSourcesRemote({force: forceReload});
        if (!loaded.ok) {
          setSourceError(loaded.message);
          return;
        }
        const count = Math.min(SEARCH_LIMIT, loaded.data.sources.length);
        setSearchStatus(`正在并行搜索 ${count} 个书源…`);
        const res = await searchBooks(kw, {limit: count});
        setResponse(res);
        if (res.sourceError) setSourceError(res.sourceError);
      } catch (err) {
        setSourceError(err instanceof Error ? err.message : String(err));
      } finally {
        setSearching(false);
        setSearchStatus('');
      }
    },
    [keyword],
  );

  const openResult = useCallback(
    (item: BookSearchResultItem) => {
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

  const rankColor = (i: number): string => {
    if (i === 0) return colors.film;
    if (i === 2) return colors.warn;
    return colors.muted2;
  };

  const visibleResults = response
    ? response.results.slice(0, MAX_VISIBLE_RESULTS)
    : [];

  /* 搜索结果到达后预热前 10 张真实封面（失败静默，RN Image 仍由原生线程池加载） */
  useEffect(() => {
    if (!response || response.results.length === 0) return;
    const uris = response.results
      .map(item => item.coverUrl)
      .filter((u): u is string => typeof u === 'string' && /^https?:\/\//i.test(u))
      .slice(0, 10);
    if (uris.length > 0) prefetchCovers(uris, 4);
  }, [response]);

  // 仅在搜索完成且有结果时把结果行交给 FlatList 虚拟化
  const hasResults = Boolean(response && !searching && response.results.length > 0);
  const resultsTruncated =
    hasResults && response !== null && response.results.length > visibleResults.length;

  return (
    <View style={styles.root}>
      <FlatList
        style={styles.listFlex}
        contentContainerStyle={[
          styles.content,
          {paddingTop: insets.top + 12},
        ]}
        data={hasResults ? visibleResults : []}
        keyExtractor={(item, index) =>
          `res-${item.sourceIndex}-${index}-${item.bookUrl}`
        }
        renderItem={({item}) => (
          <Pressable
            accessibilityRole="button"
            onPress={() => openResult(item)}
            style={({pressed}) => [
              styles.resultRow,
              pressed && styles.pressedSoft,
            ]}
          >
            <View style={styles.resultCover}>
              <Cover
                title={item.name}
                seed={item.name}
                kind="BOOK"
                width={52}
                height={70}
                radius={10}
                uri={item.coverUrl}
              />
            </View>
            <View style={styles.resultMain}>
              <Text style={styles.resultTitle} numberOfLines={2}>
                {item.name}
              </Text>
              <Text style={styles.resultMeta} numberOfLines={1}>
                {`${item.author ? `${item.author} · ` : ''}${item.sourceName}`}
              </Text>
              {item.intro ? (
                <Text style={styles.resultIntro} numberOfLines={2}>
                  {item.intro}
                </Text>
              ) : null}
              <View style={styles.resultTags}>
                <Tag label={item.sourceName} variant="bookSoft" />
                {item.kind ? (
                  <Tag label={item.kind} variant="bookSoft" />
                ) : null}
                {item.lastChapter ? (
                  <Tag
                    label={item.lastChapter}
                    variant="bookSoft"
                  />
                ) : null}
              </View>
            </View>
          </Pressable>
        )}
        ListHeaderComponent={
          <>
        {/* ---------------- 标题行 ---------------- */}
        <View style={styles.header}>
          <View style={styles.titleRow}>
            <View style={styles.titleBar} />
            <Text style={styles.title}>书斋</Text>
          </View>
        </View>

        {/* ---------------- 继续阅读横幅 ---------------- */}
        <Pressable
          accessibilityRole="button"
          onPress={() => navigation.navigate('Reader', {idx: 0})}
          style={({pressed}) => [styles.banner, pressed && styles.pressedSoft]}
        >
          <View style={styles.bannerIcon}>
            <Icon name="spark" size={26} color={colors.book} />
          </View>
          <View style={styles.bannerText}>
            <Text style={styles.bannerTitle} numberOfLines={2}>
              《史上最强炼气期》
            </Text>
            <Text style={styles.bannerSub} numberOfLines={2}>
              {`继续阅读 · 已读 ${hitPercent}%`}
            </Text>
          </View>
          <Text style={styles.bannerNum}>{`${hitPercent}%`}</Text>
        </Pressable>

        {/* ---------------- 搜书 ---------------- */}
        <View style={styles.searchHeader}>
          <View style={styles.titleRow}>
            <View style={styles.titleBar} />
            <Text style={styles.title}>搜书</Text>
          </View>
        </View>

        <View style={[styles.searchCard, hasResults ? styles.searchCardOpen : null]}>
          <View style={styles.searchRow}>
            <TextInput
              value={keyword}
              onChangeText={setKeyword}
              placeholder="输入书名，如：史上最强炼气期"
              placeholderTextColor={colors.muted2}
              style={styles.searchInput}
              returnKeyType="search"
              onSubmitEditing={() => {
                if (!searching) runSearch(false);
              }}
              editable={!searching}
              autoCorrect={false}
              autoCapitalize="none"
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="搜书"
              disabled={searching}
              onPress={() => runSearch(false)}
              style={({pressed}) => [
                styles.searchBtn,
                pressed && !searching ? styles.pressedSoft : null,
                searching ? styles.searchBtnDisabled : null,
              ]}
            >
              <Text style={styles.searchBtnText}>
                {searching ? '搜索中' : '搜书'}
              </Text>
            </Pressable>
          </View>

          {searching ? (
            <View style={styles.searchLoading}>
              <ActivityIndicator size="small" color={colors.book} />
              <Text style={styles.searchStatusText} numberOfLines={2}>
                正在搜索…
              </Text>
            </View>
          ) : null}

          {sourceError ? (
            <View style={styles.errorBox}>
              <Text style={styles.errorTitle}>书源暂时不可用</Text>
              <Text style={styles.errorDesc}>
                请检查网络，或到「我的」同步书源清单后重试。
              </Text>
              <Pressable
                accessibilityRole="button"
                onPress={() => runSearch(true)}
                style={({pressed}) => [
                  styles.retryBtn,
                  pressed && styles.pressedSoft,
                ]}
              >
                <Text style={styles.retryText}>重试</Text>
              </Pressable>
            </View>
          ) : null}

          {response && !searching ? (
            <View style={styles.resultWrap}>
              <Text style={styles.statsText}>{`共 ${response.results.length} 本`}</Text>

              {response.failures.length > 0 ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setShowFailures(v => !v)}
                  style={styles.failToggleRow}
                >
                  <Text style={styles.failToggleText}>
                    {showFailures ? '收起' : '部分书源不可用'}
                  </Text>
                </Pressable>
              ) : null}
              {showFailures
                ? response.failures.map((f, i) => (
                    <Text
                      key={`fail-${f.sourceIndex}-${i}`}
                      style={styles.failLine}
                      numberOfLines={2}
                    >
                      {`· ${f.sourceName}：${f.reason}`}
                    </Text>
                  ))
                : null}

              {response.results.length === 0 ? (
                <Empty
                  icon="search"
                  title="没有搜到这本书"
                  description="换个关键词再试，或检查书源清单是否已同步"
                />
              ) : null}
            </View>
          ) : null}

        </View>
          </>
        }
        ListFooterComponent={
          <>
            {/* 结果行作为搜索卡的无缝延续：截断说明或底部圆角收口 */}
            {hasResults && resultsTruncated ? (
              <View style={styles.resultMoreWrap}>
                <Text style={styles.moreNote}>
                  {`仅展示前 ${visibleResults.length} 本，共 ${response?.results.length ?? 0} 本`}
                </Text>
              </View>
            ) : null}
            {hasResults && !resultsTruncated ? (
              <View style={styles.resultCardCap} />
            ) : null}

        {/* ---------------- 书架标题 ---------------- */}
        <View style={styles.rankHeader}>
          <View style={styles.titleRow}>
            <View style={styles.titleBar} />
            <Text style={styles.title}>书架</Text>
          </View>
        </View>

        {/* ---------------- 双列书架 ---------------- */}
        <View style={styles.shelfGrid}>
          {mockData.books.slice(0, 4).map((b, i) => {
            const percent = b.progress ?? 0;
            return (
              <Pressable
                key={`shelf-${b.title}-${i}`}
                accessibilityRole="button"
                onPress={() => navigation.navigate('Reader', {idx: i})}
                style={({pressed}) => [
                  styles.shelfCard,
                  {width: shelfWidth},
                  pressed && styles.pressedSoft,
                ]}
              >
                <View style={styles.shelfCover}>
                  <Cover
                    title={b.title}
                    seed={b.title}
                    kind="BOOK"
                    width={76}
                    height={101}
                    radius={12}
                    uri={bookCoverUri(b)}
                  />
                </View>
                <View style={styles.shelfInfo}>
                  <Text style={styles.shelfTitle} numberOfLines={2}>
                    {b.title}
                  </Text>
                  <Text style={styles.shelfChapter} numberOfLines={1}>
                    {b.chapter}
                  </Text>
                  <ProgressBar
                    value={percent}
                    tone="book"
                    height={4}
                    style={styles.shelfBar}
                  />
                  <Text style={styles.shelfPercent} numberOfLines={1}>
                    {percent >= 100 ? '已读完' : `读至 ${percent}%`}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </View>

        {/* ---------------- 热读榜标题 ---------------- */}
        <View style={styles.rankHeader}>
          <View style={styles.titleRow}>
            <View style={styles.titleBar} />
            <Text style={styles.title}>热读榜</Text>
          </View>
        </View>

        {/* ---------------- 热读榜 rows ---------------- */}
        <View style={styles.rankList}>
          {mockData.books.map((b, i) => (
            <Pressable
              key={`rank-${b.title}-${i}`}
              accessibilityRole="button"
              onPress={() => navigation.navigate('Reader', {idx: i})}
              style={({pressed}) => [
                styles.rankRow,
                pressed && styles.pressedSoft,
              ]}
            >
              <Text style={[styles.rankNum, {color: rankColor(i)}]}>
                {i + 1}
              </Text>
              <View style={styles.rankCover}>
                <Cover
                  title={b.title}
                  seed={b.title}
                  kind="BOOK"
                  width={52}
                  height={70}
                  radius={10}
                  uri={bookCoverUri(b)}
                />
              </View>
              <View style={styles.rankMain}>
                <Text style={styles.rankTitle} numberOfLines={1}>
                  {b.title}
                </Text>
                <Text style={styles.rankSub} numberOfLines={1}>
                  {`${b.chapter ?? ''} · ${b.cat ?? ''}`}
                </Text>
                <View style={styles.rankTags}>
                  <Tag label={b.cat ?? '网文'} variant="bookSoft" />
                </View>
              </View>
            </Pressable>
          ))}
        </View>
          </>
        }
        showsVerticalScrollIndicator={false}
        removeClippedSubviews
        initialNumToRender={12}
        maxToRenderPerBatch={8}
        windowSize={5}
        keyboardShouldPersistTaps="handled"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  listFlex: {
    flex: 1,
  },
  content: {
    paddingHorizontal: 18,
    paddingBottom: 120,
  },
  pressedSoft: {
    opacity: 0.85,
  },

  /* 标题 */
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    marginTop: 2,
    marginBottom: 16,
  },
  rankHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    marginTop: 28,
    marginBottom: 12,
    marginHorizontal: 2,
  },
  searchHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    marginTop: 24,
    marginBottom: 12,
    marginHorizontal: 2,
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
    backgroundColor: colors.book,
  },
  title: {
    fontSize: fontSize.f25,
    fontWeight: '900',
    color: colors.ink,
    letterSpacing: 0.5,
  },

  /* 横幅 */
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    backgroundColor: colors.bookSoft,
    borderRadius: radius.l,
    paddingHorizontal: 16,
    paddingVertical: 18,
    borderWidth: 1,
    borderColor: colors.bookSoft,
  },
  bannerIcon: {
    width: 56,
    height: 56,
    borderRadius: radius.m,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    flex: 0,
    ...shadow.card,
  },
  bannerText: {
    flex: 1,
    minWidth: 0,
  },
  bannerTitle: {
    fontSize: fontSize.f15,
    fontWeight: '900',
    color: colors.ink,
    lineHeight: 22,
  },
  bannerSub: {
    marginTop: 7,
    fontSize: fontSize.f11,
    lineHeight: 17,
    color: colors.muted,
  },
  bannerNum: {
    fontSize: fontSize.f30,
    fontWeight: '900',
    color: colors.book,
    flex: 0,
    marginLeft: 4,
  },

  /* 在线搜索 */
  searchCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.l,
    borderWidth: 1,
    borderColor: colors.line,
    paddingHorizontal: 14,
    paddingVertical: 14,
    ...shadow.card,
  },
  /* 有搜索结果时，结果行在卡片下方无缝续接 */
  searchCardOpen: {
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
    paddingBottom: 10,
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    height: 42,
    borderRadius: radius.m,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface2,
    paddingHorizontal: 12,
    paddingVertical: 0,
    fontSize: fontSize.f14,
    color: colors.ink,
  },
  searchBtn: {
    height: 42,
    paddingHorizontal: 16,
    borderRadius: radius.m,
    backgroundColor: colors.book,
    alignItems: 'center',
    justifyContent: 'center',
    flex: 0,
  },
  searchBtnDisabled: {
    opacity: 0.6,
  },
  searchBtnText: {
    fontSize: fontSize.f14,
    fontWeight: '800',
    color: colors.bookInk,
  },
  searchLoading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 12,
  },
  searchStatusText: {
    flex: 1,
    fontSize: fontSize.f12,
    lineHeight: 18,
    color: colors.book,
    fontWeight: '700',
  },
  errorBox: {
    marginTop: 12,
    backgroundColor: colors.bookSoft,
    borderRadius: radius.m,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 6,
  },
  errorTitle: {
    fontSize: fontSize.f12,
    fontWeight: '800',
    color: colors.book,
  },
  errorDesc: {
    fontSize: fontSize.f11,
    lineHeight: 17,
    color: colors.muted,
  },
  retryBtn: {
    alignSelf: 'flex-start',
    marginTop: 2,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.book,
  },
  retryText: {
    fontSize: fontSize.f11,
    fontWeight: '800',
    color: colors.bookInk,
  },
  resultWrap: {
    marginTop: 12,
  },
  statsText: {
    fontSize: fontSize.f12,
    fontWeight: '800',
    color: colors.ink2,
  },
  failToggleRow: {
    marginTop: 8,
    alignSelf: 'flex-start',
  },
  failToggleText: {
    fontSize: fontSize.f11,
    fontWeight: '700',
    color: colors.book,
  },
  failLine: {
    marginTop: 4,
    fontSize: fontSize.f11,
    lineHeight: 17,
    color: colors.muted,
  },
  resultRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    paddingVertical: 10,
    paddingHorizontal: 16,
    backgroundColor: colors.surface,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: colors.line,
    borderBottomWidth: 1,
    borderBottomColor: colors.lineSoft,
  },
  /* 结果行作为搜索卡的延续，由尾部收口块提供底部圆角 */
  resultCardCap: {
    height: 14,
    backgroundColor: colors.surface,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderBottomWidth: 1,
    borderColor: colors.line,
    borderBottomLeftRadius: radius.l,
    borderBottomRightRadius: radius.l,
  },
  resultMoreWrap: {
    backgroundColor: colors.surface,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderBottomWidth: 1,
    borderColor: colors.line,
    borderBottomLeftRadius: radius.l,
    borderBottomRightRadius: radius.l,
    paddingHorizontal: 14,
    paddingBottom: 12,
  },
  resultCover: {
    width: 52,
    height: 70,
    borderRadius: 10,
    overflow: 'hidden',
    flex: 0,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface2,
  },
  resultMain: {
    flex: 1,
    minWidth: 0,
  },
  resultTitle: {
    fontSize: fontSize.f15,
    fontWeight: '800',
    color: colors.ink,
    lineHeight: 20,
  },
  resultMeta: {
    marginTop: 4,
    fontSize: fontSize.f12,
    color: colors.muted,
  },
  resultIntro: {
    marginTop: 5,
    fontSize: fontSize.f11,
    lineHeight: 17,
    color: colors.muted2,
  },
  resultTags: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 7,
  },
  moreNote: {
    marginTop: 8,
    textAlign: 'center',
    fontSize: fontSize.f11,
    color: colors.muted2,
  },

  /* 书架 */
  shelfGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    marginTop: 6,
    rowGap: 18,
  },
  shelfCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
  },
  shelfCover: {
    width: 76,
    height: 101,
    borderRadius: 12,
    overflow: 'hidden',
    flex: 0,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface2,
  },
  shelfInfo: {
    flex: 1,
    minWidth: 0,
  },
  shelfTitle: {
    fontSize: fontSize.f15,
    fontWeight: '800',
    color: colors.ink,
    lineHeight: 20,
  },
  shelfChapter: {
    marginTop: 6,
    fontSize: fontSize.f12,
    color: colors.muted,
  },
  shelfBar: {
    marginTop: 10,
  },
  shelfPercent: {
    marginTop: 6,
    fontSize: fontSize.f11,
    color: colors.muted2,
    textAlign: 'center',
  },

  /* 热读榜 */
  rankList: {
    gap: 4,
  },
  rankRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 10,
    paddingHorizontal: 4,
    borderRadius: radius.m,
  },
  rankNum: {
    width: 26,
    textAlign: 'center',
    fontSize: fontSize.f19,
    fontWeight: '900',
    fontFamily: fontFamily.mono,
    flex: 0,
  },
  rankCover: {
    width: 52,
    height: 70,
    borderRadius: 10,
    overflow: 'hidden',
    flex: 0,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface2,
  },
  rankMain: {
    flex: 1,
    minWidth: 0,
  },
  rankTitle: {
    fontSize: fontSize.f16,
    fontWeight: '800',
    color: colors.ink,
  },
  rankSub: {
    marginTop: 5,
    fontSize: fontSize.f12,
    color: colors.muted,
  },
  rankTags: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 8,
  },
});
