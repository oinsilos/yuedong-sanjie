/**
 * ReaderScreen —— 书斋阅读器覆盖屏（路由 Reader）
 *
 * 兼容两种形态：
 *  1) 旧 mock 形态：{idx:number} → 暖纸底 6 段原创占位正文（READER_PARAS，保持原样）；
 *  2) 在线书源形态：{idx, book: ReaderBookParam} → openBook 拉详情/目录 →
 *     getChapterContent 拉正文；支持上一章/下一章、目录弹层（前 200 章 + 加载更多）、
 *     加载/错误/重试态。正文与 chrome 交互沿用原暖纸风格。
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
  FlatList,
} from 'react-native';
import {useNavigation, useRoute} from '@react-navigation/native';
import type {RouteProp} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import {colors, fontSize} from '@/theme';
import type {ReaderBookParam, RootStackParamList} from '@/types';
import {mockData} from '@/data/mock';
import {useAppStore} from '@/store/AppStore';
import {Cover, Icon, showToast} from '@/components';
import {CircleButton} from './widgets';
import {
  openBook,
  getChapterContent,
  describeBookError,
} from '@/services/book/bookApi';
import type {BookInfo, ChapterItem} from '@/services/book/bookApi';

type Nav = NativeStackNavigationProp<RootStackParamList>;
type ReaderRoute = RouteProp<RootStackParamList, 'Reader'>;

const PAPER = '#F6F1E6';
const INK = '#40463C';
const PURPLE = colors.book;
const TOC_PAGE_SIZE = 200;
const TOC_ROW_HEIGHT = 48;

/** 与 app.js READER_PARAS 完全一致的 6 段原创占位正文 */
const READER_PARAS = [
  '夜色像一块洗旧了的墨布，垂在连绵群山之上。山风穿过崖边的老松，发出海潮一般的声响，而崖顶那块青石上，坐着一个看上去不过二十出头的青年。',
  '他已经在这里坐了很久。久到石面上落了一层松针，久到东方的云色由墨转青，又由青转白。青年睁开眼时，眸底没有乍醒的迷茫，只有一口沉得看不见底的古井。',
  '“第一千二百八十四次吐纳。”他低声数着，声音被风吹散在群峰之间，“炼气期……还是炼气期。”',
  '常人若修到这一步，早已该御剑乘风、呼风唤雨；可他修炼的法门与众不同——别人炼气是引天地灵气入体，他炼气，却是把每一缕灵气在经脉中反复淬炼，一遍，又一遍，直到那灵气精纯得近乎液态。',
  '山脚下的宗门灯火渐次亮起，晨钟从云海深处传来，一声压着一声。青年起身，旧青衫在风中展开，他抬步向下山的路走去，看似缓慢，一步落下却已在数丈之外。',
  '路还是那条石阶，三千六百级。他走得不急不缓，每一步落下，石阶缝隙里的尘露都轻轻一颤，像是有某种沉睡的东西，正在这具看似凡俗的躯壳深处，随他的心跳缓缓翻身。',
];

/* ============================== 旧 mock 形态 ============================== */

function MockReader({idx}: {idx: number}): React.ReactElement {
  const navigation = useNavigation<Nav>();
  const insets = useSafeAreaInsets();

  const book =
    mockData.books[idx] ??
    mockData.books[0] ?? {title: '史上最强炼气期', chapter: '第一章'};

  const [chromeVisible, setChromeVisible] = useState(true);
  const chrome = useSharedValue(1);

  useEffect(() => {
    chrome.value = withTiming(chromeVisible ? 1 : 0, {duration: 220});
  }, [chromeVisible, chrome]);

  const topChromeStyle = useAnimatedStyle(() => ({
    opacity: chrome.value,
    transform: [{translateY: (1 - chrome.value) * -14}],
  }));
  const bottomChromeStyle = useAnimatedStyle(() => ({
    opacity: chrome.value,
    transform: [{translateY: (1 - chrome.value) * 16}],
  }));

  return (
    <View style={styles.root}>
      <ScrollView
        style={styles.flex}
        contentContainerStyle={[
          styles.readerContent,
          {
            // 顶部避开动态导航栏；底部按实际底栏（单行 36 控件 + insets）留白
            paddingTop: Math.max(104, insets.top + 56),
            paddingBottom: insets.bottom + 92,
          },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <Pressable onPress={() => setChromeVisible(v => !v)}>
          <View style={styles.chapterTitleRow}>
            <View style={styles.chapterTitleBar} />
            <Text style={styles.chapterTitle} numberOfLines={2}>
              {book.chapter ?? '第一章'}
            </Text>
          </View>
          {READER_PARAS.map((p, i) => (
            <Text key={`para-${i}`} style={styles.paragraph}>
              {`　　${p}`}
            </Text>
          ))}
        </Pressable>
      </ScrollView>

      {/* 顶部 chrome */}
      <Animated.View
        pointerEvents={chromeVisible ? 'auto' : 'none'}
        style={[styles.topBar, topChromeStyle, {paddingTop: insets.top + 6}]}
      >
        <CircleButton
          icon="back"
          accessibilityLabel="返回"
          onPress={() => navigation.goBack()}
        />
        <Text style={styles.topTitle} numberOfLines={1}>
          {`${book.title} · ${book.chapter ?? ''}`}
        </Text>
        <CircleButton
          icon="bookmark"
          accessibilityLabel="加入书架"
          onPress={() => showToast('已加入书架', 'book')}
        />
      </Animated.View>

      {/* 底部进度 chrome */}
      <Animated.View
        pointerEvents={chromeVisible ? 'auto' : 'none'}
        style={[
          styles.bottomBar,
          bottomChromeStyle,
          {paddingBottom: insets.bottom + 8},
        ]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="上一章"
          hitSlop={8}
          style={styles.chapterBtn}
          onPress={() => showToast('已经是第一章了', 'book')}
        >
          <Icon name="back" size={18} color={PURPLE} />
        </Pressable>
        <View style={styles.progressTrack}>
          <View style={styles.progressFill} />
        </View>
        <Text style={styles.progressText}>42%</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="下一章"
          hitSlop={8}
          style={styles.chapterBtn}
          onPress={() => showToast('已经是最后一章了', 'book')}
        >
          <Icon name="next" size={18} color={PURPLE} />
        </Pressable>
      </Animated.View>
    </View>
  );
}

/* ============================== 在线书源形态 ============================== */

function OnlineReader({book}: {book: ReaderBookParam}): React.ReactElement {
  const navigation = useNavigation<Nav>();
  const insets = useSafeAreaInsets();
  const scrollRef = useRef<ScrollView>(null);
  const {downloadChapter, addHistory} = useAppStore();
  const addHistoryRef = useRef(addHistory);
  addHistoryRef.current = addHistory;
  const [savingChapter, setSavingChapter] = useState(false);

  const [info, setInfo] = useState<BookInfo | null>(book.info ?? null);
  const [chapters, setChapters] = useState<ChapterItem[]>(book.chapters ?? []);
  const [chapterIndex, setChapterIndex] = useState<number>(
    Math.max(0, book.startChapterIndex ?? 0),
  );
  const [content, setContent] = useState('');
  const [loadingToc, setLoadingToc] = useState(
    !(book.chapters && book.chapters.length > 0),
  );
  const [tocError, setTocError] = useState<string | null>(null);
  const [loadingContent, setLoadingContent] = useState(false);
  const [contentError, setContentError] = useState<string | null>(null);
  const [tocReloadKey, setTocReloadKey] = useState(0);
  const [contentReloadKey, setContentReloadKey] = useState(0);
  const [tocVisible, setTocVisible] = useState(false);
  const [tocLimit, setTocLimit] = useState(TOC_PAGE_SIZE);

  const [chromeVisible, setChromeVisible] = useState(true);
  const chrome = useSharedValue(1);

  useEffect(() => {
    chrome.value = withTiming(chromeVisible ? 1 : 0, {duration: 220});
  }, [chromeVisible, chrome]);

  const topChromeStyle = useAnimatedStyle(() => ({
    opacity: chrome.value,
    transform: [{translateY: (1 - chrome.value) * -14}],
  }));
  const bottomChromeStyle = useAnimatedStyle(() => ({
    opacity: chrome.value,
    transform: [{translateY: (1 - chrome.value) * 16}],
  }));

  /* ---------- 打开书籍：详情 + 目录 ---------- */
  useEffect(() => {
    let cancelled = false;
    if (
      book.chapters &&
      book.chapters.length > 0 &&
      tocReloadKey === 0 &&
      !tocError
    ) {
      setChapters(book.chapters);
      setLoadingToc(false);
      return () => {
        cancelled = true;
      };
    }
    setLoadingToc(true);
    setTocError(null);
    openBook({
      source: book.source,
      bookUrl: book.bookUrl,
      name: book.name,
      author: book.author,
      coverUrl: book.coverUrl,
      intro: book.intro,
      kind: book.kind,
    })
      .then(res => {
        if (cancelled) return;
        setInfo(res.info);
        setChapters(res.chapters);
        setChapterIndex(prev => {
          const max = Math.max(0, res.chapters.length - 1);
          return Math.min(Math.max(0, prev), max);
        });
        if (res.chapters.length === 0 && res.tocError) {
          setTocError(res.tocError);
        }
      })
      .catch(err => {
        if (cancelled) return;
        setTocError(describeBookError(err));
      })
      .finally(() => {
        if (!cancelled) setLoadingToc(false);
      });
    return () => {
      cancelled = true;
    };
    // book 为路由参数对象，生命周期内稳定
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book, tocReloadKey]);

  /* ---------- 章节正文 ---------- */
  const chapter = chapters[chapterIndex];

  useEffect(() => {
    if (!chapter) {
      setContent('');
      return;
    }
    let cancelled = false;
    setLoadingContent(true);
    setContentError(null);
    setContent('');
    getChapterContent(book.source, chapter)
      .then(text => {
        if (cancelled) return;
        setContent(text);
        // 真实阅读：正文加载成功后按书籍 upsert 历史（不阻塞渲染）
        try {
          const bookTitle = book.name || '阅读';
          if (typeof addHistoryRef.current === 'function') {
            addHistoryRef.current({
              id: `book:${bookTitle}`,
              type: 'book',
              title: bookTitle,
              sub: chapter.name,
              cover: book.coverUrl,
              nav: {title: bookTitle},
            });
          }
        } catch {
          // 历史写入失败不影响阅读
        }
      })
      .catch(err => {
        if (!cancelled) setContentError(describeBookError(err));
      })
      .finally(() => {
        if (!cancelled) setLoadingContent(false);
      });
    return () => {
      cancelled = true;
    };
  }, [book.source, chapter, contentReloadKey]);

  useEffect(() => {
    scrollRef.current?.scrollTo({y: 0, animated: false});
  }, [chapterIndex]);

  const paragraphs = useMemo(
    () =>
      content
        .split('\n')
        .map(p => p.trim())
        .filter(p => p.length > 0),
    [content],
  );

  const goPrev = useCallback(() => {
    setChapterIndex(i => Math.max(0, i - 1));
  }, []);
  const goNext = useCallback(() => {
    setChapterIndex(i => Math.min(Math.max(0, chapters.length - 1), i + 1));
  }, [chapters.length]);

  const openToc = useCallback(() => {
    setTocLimit(Math.max(TOC_PAGE_SIZE, chapterIndex + 1));
    setTocVisible(true);
  }, [chapterIndex]);

  const selectChapter = useCallback((index: number) => {
    setChapterIndex(index);
    setTocVisible(false);
  }, []);

  const displayName = info?.name || book.name || '未命名书籍';
  const displayChapterName = chapter?.name || '';
  const percent =
    chapters.length > 0
      ? Math.round(((chapterIndex + 1) / chapters.length) * 100)
      : 0;
  const fillWidth = `${Math.max(0, Math.min(100, percent))}%` as `${number}%`;
  const canPrev = chapterIndex > 0 && chapters.length > 0;
  const canNext = chapters.length > 0 && chapterIndex < chapters.length - 1;
  const tocData = useMemo(
    () => chapters.slice(0, Math.min(tocLimit, chapters.length)),
    [chapters, tocLimit],
  );

  /* ---------- 下载本章：章节纯文本写为 txt 并计入下载中心 ---------- */
  const handleDownloadChapter = useCallback(async () => {
    if (savingChapter) return;
    if (loadingContent || contentError || !content || paragraphs.length === 0) {
      showToast('当前章节暂无可缓存内容', 'book');
      return;
    }
    setSavingChapter(true);
    try {
      await downloadChapter({
        bookName: displayName,
        chapterName:
          displayChapterName || `第${chapterIndex + 1}章`,
        text: content,
      });
      showToast('已缓存到本地', 'book');
    } catch {
      showToast('缓存失败，请稍后重试', 'danger');
    } finally {
      setSavingChapter(false);
    }
  }, [
    savingChapter,
    loadingContent,
    contentError,
    content,
    paragraphs.length,
    downloadChapter,
    displayName,
    displayChapterName,
    chapterIndex,
  ]);

  const renderTocItem = useCallback(
    ({item, index}: {item: ChapterItem; index: number}) => {
      const active = index === chapterIndex;
      return (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{selected: active}}
          onPress={() => selectChapter(index)}
          style={({pressed}) => [
            styles.tocRow,
            active ? styles.tocRowActive : null,
            pressed ? styles.tocRowPressed : null,
          ]}
        >
          <Text
            style={[styles.tocRowText, active ? styles.tocRowTextActive : null]}
            numberOfLines={1}
          >
            {item.name}
          </Text>
          {active ? (
            <Text style={styles.tocCurrentTag}>当前</Text>
          ) : (
            <Text style={styles.tocIndex}>{index + 1}</Text>
          )}
        </Pressable>
      );
    },
    [chapterIndex, selectChapter],
  );

  return (
    <View style={styles.root}>
      <ScrollView
        ref={scrollRef}
        style={styles.flex}
        contentContainerStyle={[
          styles.readerContent,
          {
            // 顶部避开动态导航栏；底部按实际底栏（单行 36 控件 + insets）留白
            paddingTop: Math.max(104, insets.top + 56),
            paddingBottom: insets.bottom + 92,
          },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <Pressable onPress={() => setChromeVisible(v => !v)}>
          {loadingToc && chapters.length === 0 ? (
            <View style={styles.stateBox}>
              <ActivityIndicator size="small" color={PURPLE} />
              <Text style={styles.stateText}>{`正在加载《${displayName}》目录…`}</Text>
            </View>
          ) : tocError && chapters.length === 0 ? (
            <View style={styles.stateBox}>
              <Text style={styles.errorTitle}>目录加载失败</Text>
              <Text style={styles.errorDesc}>
                目录暂时无法加载，请检查网络后重试。
              </Text>
              <Pressable
                accessibilityRole="button"
                onPress={() => setTocReloadKey(k => k + 1)}
                style={styles.retryBtn}
              >
                <Text style={styles.retryBtnText}>重试</Text>
              </Pressable>
            </View>
          ) : (
            <>
              <View style={styles.chapterTitleRow}>
                <View style={styles.chapterTitleBar} />
                <Text style={styles.chapterTitle} numberOfLines={2}>
                  {displayChapterName || '章节'}
                </Text>
              </View>
              {loadingContent ? (
                <View style={styles.stateBox}>
                  <ActivityIndicator size="small" color={PURPLE} />
                  <Text style={styles.stateText}>正在加载正文…</Text>
                </View>
              ) : contentError ? (
                <View style={styles.stateBox}>
                  <Text style={styles.errorTitle}>正文加载失败</Text>
                  <Text style={styles.errorDesc}>
                    正文暂时无法加载，请稍后重试。
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setContentReloadKey(k => k + 1)}
                    style={styles.retryBtn}
                  >
                    <Text style={styles.retryBtnText}>重试</Text>
                  </Pressable>
                </View>
              ) : paragraphs.length === 0 ? (
                <View style={styles.stateBox}>
                  <Text style={styles.stateText}>本章暂无正文</Text>
                </View>
              ) : (
                paragraphs.map((p, i) => (
                  <Text key={`para-${chapterIndex}-${i}`} style={styles.paragraph}>
                    {`　　${p}`}
                  </Text>
                ))
              )}
              {paragraphs.length > 0 && !loadingContent && !contentError ? (
                <Text style={styles.endNote}>— 本章完 —</Text>
              ) : null}
            </>
          )}
        </Pressable>
      </ScrollView>

      {/* 顶部 chrome */}
      <Animated.View
        pointerEvents={chromeVisible ? 'auto' : 'none'}
        style={[styles.topBar, topChromeStyle, {paddingTop: insets.top + 6}]}
      >
        <CircleButton
          icon="back"
          accessibilityLabel="返回"
          onPress={() => navigation.goBack()}
        />
        <Text style={styles.topTitle} numberOfLines={1}>
          {displayChapterName
            ? `${displayName} · ${displayChapterName}`
            : displayName}
        </Text>
        <CircleButton
          icon="download"
          accessibilityLabel="下载本章"
          disabled={savingChapter}
          onPress={() => {
            handleDownloadChapter();
          }}
        />
        <CircleButton
          icon="bookmark"
          accessibilityLabel="加入书架"
          onPress={() => showToast('已加入书架', 'book')}
        />
      </Animated.View>

      {/* 底部章节导航 chrome */}
      <Animated.View
        pointerEvents={chromeVisible ? 'auto' : 'none'}
        style={[
          styles.bottomBar,
          bottomChromeStyle,
          {paddingBottom: insets.bottom + 8},
        ]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="目录"
          hitSlop={6}
          disabled={chapters.length === 0}
          onPress={openToc}
          style={({pressed}) => [
            styles.tocBtn,
            pressed ? styles.pressedSoft : null,
            chapters.length === 0 ? styles.btnDisabled : null,
          ]}
        >
          <Icon name="list" size={15} color={PURPLE} />
          <Text style={styles.tocBtnText}>目录</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="上一章"
          hitSlop={8}
          disabled={!canPrev}
          style={[styles.chapterBtn, !canPrev ? styles.btnDisabled : null]}
          onPress={goPrev}
        >
          <Icon name="back" size={18} color={PURPLE} />
        </Pressable>
        <View style={styles.progressTrack}>
          <View style={[styles.progressFill, {width: fillWidth}]} />
        </View>
        <Text style={styles.progressText} numberOfLines={1}>
          {chapters.length > 0
            ? `${chapterIndex + 1}/${chapters.length}`
            : '--'}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="下一章"
          hitSlop={8}
          disabled={!canNext}
          style={[styles.chapterBtn, !canNext ? styles.btnDisabled : null]}
          onPress={goNext}
        >
          <Icon name="next" size={18} color={PURPLE} />
        </Pressable>
      </Animated.View>

      {/* 目录弹层 */}
      <Modal
        visible={tocVisible}
        transparent
        animationType="slide"
        statusBarTranslucent
        onRequestClose={() => setTocVisible(false)}
      >
        <View style={styles.modalRoot}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭目录"
            style={styles.modalBackdrop}
            onPress={() => setTocVisible(false)}
          />
          <View
            style={[
              styles.tocSheet,
              {paddingBottom: insets.bottom + 10},
            ]}
          >
            <View style={styles.tocHeader}>
              <View style={styles.tocHeaderCover}>
                <Cover
                  title={displayName}
                  seed={book.bookUrl}
                  kind="BOOK"
                  width={34}
                  height={46}
                  radius={6}
                  uri={info?.coverUrl ?? book.coverUrl}
                />
              </View>
              <View style={styles.tocHeaderMain}>
                <Text style={styles.tocHeaderTitle} numberOfLines={1}>
                  目录
                </Text>
                <Text style={styles.tocHeaderSub} numberOfLines={1}>
                  {`${displayName} · 共 ${chapters.length} 章`}
                </Text>
              </View>
              <CircleButton
                icon="close"
                accessibilityLabel="关闭目录"
                onPress={() => setTocVisible(false)}
              />
            </View>
            <FlatList
              data={tocData}
              keyExtractor={(item, index) => `${index}-${item.url}`}
              renderItem={renderTocItem}
              getItemLayout={(_, index) => ({
                length: TOC_ROW_HEIGHT,
                offset: TOC_ROW_HEIGHT * index,
                index,
              })}
              initialNumToRender={40}
              maxToRenderPerBatch={40}
              windowSize={7}
              showsVerticalScrollIndicator={false}
              ListFooterComponent={
                tocLimit < chapters.length ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() =>
                      setTocLimit(v => Math.min(chapters.length, v + TOC_PAGE_SIZE))
                    }
                    style={({pressed}) => [
                      styles.tocMoreBtn,
                      pressed ? styles.pressedSoft : null,
                    ]}
                  >
                    <Text style={styles.tocMoreText}>
                      {`加载更多（已显示 ${tocData.length} / ${chapters.length} 章）`}
                    </Text>
                  </Pressable>
                ) : (
                  <Text style={styles.tocEndText}>
                    {`已显示全部 ${chapters.length} 章`}
                  </Text>
                )
              }
            />
          </View>
        </View>
      </Modal>
    </View>
  );
}

/* ============================== 出口 ============================== */

export default function ReaderScreen(): React.ReactElement {
  const route = useRoute<ReaderRoute>();
  const bookParam = route.params?.book;
  if (bookParam) {
    return <OnlineReader book={bookParam} />;
  }
  return <MockReader idx={route.params?.idx ?? 0} />;
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: PAPER,
  },
  flex: {
    flex: 1,
  },
  /* 正文滚动容器：限宽居中，适配平板/折叠屏 */
  readerContent: {
    width: '100%',
    maxWidth: 680,
    alignSelf: 'center',
    paddingHorizontal: 22,
  },
  pressedSoft: {
    opacity: 0.8,
  },
  topBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingBottom: 8,
    backgroundColor: 'rgba(246,241,230,0.92)',
  },
  topTitle: {
    flex: 1,
    minWidth: 0,
    fontSize: fontSize.f15,
    fontWeight: '900',
    color: INK,
  },
  /* 章节标题：左侧紫色小竖条 + 左对齐弱化标题，最多两行 */
  chapterTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 4,
    marginBottom: 16,
  },
  chapterTitleBar: {
    width: 4,
    height: 22,
    borderRadius: 2,
    backgroundColor: PURPLE,
    flex: 0,
  },
  chapterTitle: {
    flex: 1,
    minWidth: 0,
    textAlign: 'left',
    fontSize: fontSize.f17,
    fontWeight: '800',
    color: colors.ink2,
    letterSpacing: 0.3,
  },
  paragraph: {
    fontSize: fontSize.f16,
    lineHeight: 27,
    color: INK,
    marginBottom: 10,
  },
  endNote: {
    marginTop: 10,
    textAlign: 'center',
    fontSize: fontSize.f13,
    lineHeight: 21,
    color: '#9AA094',
  },
  bottomBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingTop: 10,
    backgroundColor: 'rgba(246,241,230,0.97)',
    borderTopWidth: 1,
    borderTopColor: 'rgba(64,70,60,0.12)',
  },
  chapterBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: 'rgba(143,58,174,0.22)',
    alignItems: 'center',
    justifyContent: 'center',
    flex: 0,
  },
  btnDisabled: {
    opacity: 0.35,
  },
  tocBtn: {
    height: 36,
    paddingHorizontal: 10,
    borderRadius: 18,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: 'rgba(143,58,174,0.22)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    flex: 0,
  },
  tocBtnText: {
    fontSize: fontSize.f12,
    fontWeight: '800',
    color: PURPLE,
  },
  progressTrack: {
    flex: 1,
    height: 5,
    borderRadius: 3,
    backgroundColor: 'rgba(143,58,174,0.18)',
    overflow: 'hidden',
  },
  progressFill: {
    width: '42%',
    height: '100%',
    borderRadius: 3,
    backgroundColor: PURPLE,
  },
  progressText: {
    fontSize: fontSize.f11,
    fontWeight: '800',
    color: PURPLE,
    fontFamily: 'JetBrains Mono',
    flex: 0,
    minWidth: 44,
    textAlign: 'center',
  },

  /* 加载 / 错误态 */
  stateBox: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 42,
    paddingHorizontal: 18,
    gap: 10,
  },
  stateText: {
    fontSize: fontSize.f13,
    lineHeight: 21,
    color: '#8A9084',
    textAlign: 'center',
  },
  errorTitle: {
    fontSize: fontSize.f15,
    fontWeight: '800',
    color: PURPLE,
  },
  errorDesc: {
    fontSize: fontSize.f12,
    lineHeight: 20,
    color: '#8A9084',
    textAlign: 'center',
  },
  retryBtn: {
    marginTop: 4,
    paddingHorizontal: 20,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: PURPLE,
  },
  retryBtnText: {
    fontSize: fontSize.f13,
    fontWeight: '800',
    color: '#FFFFFF',
  },

  /* 目录弹层 */
  modalRoot: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  modalBackdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(24,18,10,0.42)',
  },
  tocSheet: {
    maxHeight: '76%',
    backgroundColor: PAPER,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingTop: 12,
    paddingHorizontal: 14,
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 18,
    shadowOffset: {width: 0, height: -8},
    elevation: 16,
  },
  tocHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(64,70,60,0.12)',
  },
  tocHeaderMain: {
    flex: 1,
    minWidth: 0,
  },
  tocHeaderCover: {
    width: 34,
    height: 46,
    borderRadius: 6,
    overflow: 'hidden',
    flex: 0,
    backgroundColor: '#FFFFFF',
  },
  tocHeaderTitle: {
    fontSize: fontSize.f18,
    fontWeight: '900',
    color: INK,
  },
  tocHeaderSub: {
    marginTop: 3,
    fontSize: fontSize.f11,
    color: '#8A9084',
  },
  tocRow: {
    height: TOC_ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 10,
    borderRadius: 10,
  },
  tocRowActive: {
    backgroundColor: colors.bookSoft,
  },
  tocRowPressed: {
    opacity: 0.75,
  },
  tocRowText: {
    flex: 1,
    minWidth: 0,
    fontSize: fontSize.f14,
    color: INK,
  },
  tocRowTextActive: {
    color: PURPLE,
    fontWeight: '800',
  },
  tocCurrentTag: {
    fontSize: fontSize.f10,
    fontWeight: '800',
    color: PURPLE,
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    overflow: 'hidden',
  },
  tocIndex: {
    fontSize: fontSize.f10,
    color: '#9AA094',
    fontFamily: 'JetBrains Mono',
    minWidth: 28,
    textAlign: 'right',
  },
  tocMoreBtn: {
    marginTop: 8,
    marginBottom: 6,
    paddingVertical: 12,
    borderRadius: 12,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: 'rgba(143,58,174,0.22)',
    alignItems: 'center',
  },
  tocMoreText: {
    fontSize: fontSize.f13,
    fontWeight: '800',
    color: PURPLE,
  },
  tocEndText: {
    textAlign: 'center',
    paddingVertical: 14,
    fontSize: fontSize.f11,
    color: '#9AA094',
  },
});
