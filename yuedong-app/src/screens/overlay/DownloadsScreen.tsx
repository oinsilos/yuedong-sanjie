/**
 * DownloadsScreen —— 下载中心（路由 Downloads，参数 {tab?:'ing'|'done'|'set'}）
 *
 * 数据流：store.tasks（真实任务由 RNFS 进度驱动；影视/无直链任务 1s 模拟推进）
 *        + store.settings（持久化）+ 下载目录文件列表（listDownloaded）。
 * 设置组：音质 seg-mini、仅 Wi-Fi、歌词、并发 1/2/3、文件命名 radio。
 */
import React, {useCallback, useEffect, useState} from 'react';
import {
  ActivityIndicator,
  View,
  Text,
  ScrollView,
  FlatList,
  Pressable,
  StyleSheet,
} from 'react-native';
import {useNavigation, useRoute} from '@react-navigation/native';
import type {RouteProp} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {colors, fontSize, radius} from '@/theme';
import type {
  DownloadNaming,
  DownloadQuality,
  DownloadTask,
  RootStackParamList,
} from '@/types';
import {useAppStore} from '@/store/AppStore';
import {Cover, Empty, Icon, ProgressBar, Switch, prefetchCovers, showToast} from '@/components';
import {
  formatBytes,
  getDownloadDir,
  listDownloaded,
} from '@/services/download/downloader';
import type {DownloadedFile} from '@/services/download/downloader';
import {CircleButton, PillTabs} from './widgets';

type Nav = NativeStackNavigationProp<RootStackParamList>;
type DownloadsRoute = RouteProp<RootStackParamList, 'Downloads'>;
type DlTab = 'ing' | 'done' | 'set';

const QUALITY_OPTIONS: DownloadQuality[] = ['标准', '较高', '无损'];
const CONCURRENT_OPTIONS: Array<1 | 2 | 3> = [1, 2, 3];
const NAMING_OPTIONS: Array<{value: DownloadNaming; label: string; demo: string}> = [
  {value: 'title-artist', label: '歌曲名 - 艺术家', demo: '绿色 - 陈雪凝'},
  {value: 'artist-title', label: '艺术家 - 歌曲名', demo: '陈雪凝 - 绿色'},
  {value: 'title', label: '仅歌曲名', demo: '绿色'},
];

function formatMtime(ms: number): string {
  if (!ms) return '';
  const d = new Date(ms);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(
    d.getHours(),
  )}:${p(d.getMinutes())}`;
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

/* ------------------------------ 小型分段控件 ------------------------------ */

interface SegOption<T extends string | number> {
  key: T;
  label: string;
}

function SegMini<T extends string | number>({
  options,
  value,
  onChange,
}: {
  options: Array<SegOption<T>>;
  value: T;
  onChange: (key: T) => void;
}): React.ReactElement {
  return (
    <View style={styles.segMini}>
      {options.map(o => {
        const active = o.key === value;
        return (
          <Pressable
            key={String(o.key)}
            accessibilityRole="button"
            accessibilityState={{selected: active}}
            onPress={() => onChange(o.key)}
            style={[styles.segMiniBtn, active ? styles.segMiniBtnActive : null]}
          >
            <Text style={[styles.segMiniText, active ? styles.segMiniTextActive : null]}>
              {o.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/* ------------------------------ 任务卡 ------------------------------ */

function TaskCard({
  task,
  onPause,
  onResume,
  onRemove,
  onPlayLocal,
  onPlayVodCache,
}: {
  task: DownloadTask;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onRemove: (id: string) => void;
  onPlayLocal: (id: string) => void;
  onPlayVodCache: (task: DownloadTask) => void;
}): React.ReactElement {
  const coverKind = task.kind === 'music' ? 'MUSIC' : task.kind === 'book' ? 'BOOK' : 'BACKDROP';
  const coverUri =
    task.kind === 'music' ? coverUriOf(task.seed?.song) : undefined;
  const qualityTag = (task.sub ?? '').split(' · ')[0];
  const isDone = task.status === 'done';
  const isPaused = task.status === 'pause';
  const isError = task.status === 'error';
  const isQueued = Boolean(task.queued) && task.status === 'ing';
  // 仅无真实直链的 mock 任务标「示例任务」；真实影视缓存任务不再标演示
  const isDemoTask = !task.real;
  const canPlayLocal =
    isDone && task.kind === 'music' && Boolean(task.filePath) && Boolean(task.real);
  const segTotal = task.segmentTotal ?? 0;
  const segIndex = task.segmentIndex ?? 0;
  // 音乐任务已下载字节（断点续传进度展示，如 `4.2 MB / 11.4 MB`）
  const musicBytesText =
    task.kind === 'music' &&
    !isDone &&
    typeof task.downloadedBytes === 'number' &&
    task.downloadedBytes > 0
      ? `${formatBytes(task.downloadedBytes)}${
          typeof task.totalBytes === 'number' && task.totalBytes > 0
            ? ` / ${formatBytes(task.totalBytes)}`
            : ' 已下载'
        }`
      : '';

  return (
    <View style={styles.taskCard}>
      <View style={styles.taskCover}>
        <Cover
          title={task.title}
          seed={task.id}
          kind={coverKind}
          width="100%"
          height="100%"
          radius={12}
          uri={coverUri}
        />
      </View>

      <View style={styles.taskMain}>
        <Text style={styles.taskTitle} numberOfLines={1}>
          {task.title}
        </Text>
        <View style={styles.metaRow}>
          {qualityTag ? (
            <View style={styles.qualityPill}>
              <Text style={styles.qualityText} numberOfLines={1}>
                {qualityTag}
              </Text>
            </View>
          ) : null}
          {isDemoTask ? (
            <View style={styles.demoPill}>
              <Text style={styles.demoText}>示例任务</Text>
            </View>
          ) : null}
          {isQueued ? (
            <View style={styles.queuePill}>
              <Text style={styles.queueText}>排队中</Text>
            </View>
          ) : null}
          <Text style={styles.sizeText} numberOfLines={1}>
            {task.size ?? '—'}
          </Text>
        </View>
        <ProgressBar
          value={task.progress}
          tone="brand"
          height={5}
          style={styles.taskBar}
        />
        <View style={styles.footRow}>
          <Text
            style={[
              styles.pctText,
              isDone ? styles.pctDone : null,
              isError ? styles.pctError : null,
            ]}
          >
            {isDone
              ? '已完成'
              : isError
                ? '下载失败'
                : isQueued
                  ? '排队中'
                  : `${Math.floor(task.progress)}%`}
          </Text>
          <Text style={styles.speedText} numberOfLines={1}>
            {isDone
              ? segTotal > 0
                ? `${segTotal} 个分片`
                : ''
              : isError
                ? ''
                : isPaused
                  ? `已暂停${musicBytesText ? ` · ${musicBytesText}` : ''}`
                  : isQueued
                    ? '等待空闲槽位'
                    : `${task.speed ?? ''}${
                        segTotal > 0
                          ? ` · 分片 ${Math.min(segIndex + 1, segTotal)}/${segTotal}`
                          : musicBytesText
                            ? ` · ${musicBytesText}`
                            : ''
                      }`}
          </Text>
        </View>
        {isError ? (
          <Text style={styles.errorText} numberOfLines={2}>
            下载失败，请重试
          </Text>
        ) : null}
        {isDone && task.filePath ? (
          <>
            {task.kind === 'music' ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="播放本地"
                onPress={() => onPlayLocal(task.id)}
                style={({pressed}) => [
                  styles.playLocalBtn,
                  pressed && styles.actionPressed,
                ]}
              >
                <Icon name="play" size={13} color={colors.music} />
                <Text style={styles.playLocalText}>播放本地</Text>
              </Pressable>
            ) : task.kind === 'vod' && task.real ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="播放缓存"
                onPress={() => onPlayVodCache(task)}
                style={({pressed}) => [
                  styles.playLocalBtn,
                  {backgroundColor: colors.surface2},
                  pressed && styles.actionPressed,
                ]}
              >
                <Icon name="play" size={13} color={colors.film} />
                <Text style={[styles.playLocalText, {color: colors.film}]}>
                  播放缓存
                </Text>
              </Pressable>
            ) : null}
          </>
        ) : null}
      </View>

      <View style={styles.taskActions}>
        {canPlayLocal ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="播放本地"
            style={({pressed}) => [styles.roundAction, styles.doneAction, pressed && styles.actionPressed]}
            onPress={() => onPlayLocal(task.id)}
          >
            <Icon name="play" size={18} color={colors.music} />
          </Pressable>
        ) : isDone ? (
          <View style={[styles.roundAction, styles.doneAction]}>
            <Icon name="check" size={18} color={colors.music} />
          </View>
        ) : isPaused || isError ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={isError ? '重试' : '继续'}
            style={({pressed}) => [styles.roundAction, pressed && styles.actionPressed]}
            onPress={() => onResume(task.id)}
          >
            <Icon
              name={isError ? 'repeat' : 'play'}
              size={isError ? 18 : 17}
              color={colors.brand}
            />
          </Pressable>
        ) : isQueued ? (
          <View style={[styles.roundAction, styles.queueAction]}>
            <Icon name="clock" size={17} color={colors.muted} />
          </View>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="暂停"
            style={({pressed}) => [styles.roundAction, pressed && styles.actionPressed]}
            onPress={() => onPause(task.id)}
          >
            <Icon name="pause" size={17} color={colors.brand} />
          </Pressable>
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="删除任务"
          style={({pressed}) => [styles.roundAction, styles.deleteAction, pressed && styles.actionPressed]}
          onPress={() => onRemove(task.id)}
        >
          <Icon name="close" size={16} color={colors.danger} />
        </Pressable>
      </View>
    </View>
  );
}

/* ------------------------------ 屏幕 ------------------------------ */

export default function DownloadsScreen(): React.ReactElement {
  const navigation = useNavigation<Nav>();
  const route = useRoute<DownloadsRoute>();
  const insets = useSafeAreaInsets();
  const {
    tasks,
    settings,
    pauseTask,
    resumeTask,
    removeTask,
    playLocalDownload,
    updateSettings,
  } = useAppStore();

  const [tab, setTab] = useState<DlTab>(route.params?.tab ?? 'ing');
  const [, setDir] = useState('');
  const [files, setFiles] = useState<DownloadedFile[]>([]);
  const [refreshing, setRefreshing] = useState(false);

  // 已挂载后再次从入口带 tab 跳转时同步分段
  useEffect(() => {
    if (route.params?.tab) setTab(route.params.tab);
  }, [route.params?.tab]);

  const ingTasks = tasks.filter(t => t.status !== 'done');
  const doneTasks = tasks.filter(t => t.status === 'done');
  const visibleTasks = tab === 'ing' ? ingTasks : doneTasks;
  const taskCoverKey = tasks
    .map(t => (t.kind === 'music' ? coverUriOf(t.seed?.song) ?? '' : ''))
    .join('|');

  /* 任务列表封面变化时预热前 12 张（进度刷新同一批封面不会重复触发） */
  useEffect(() => {
    const uris = tasks
      .map(t => (t.kind === 'music' ? coverUriOf(t.seed?.song) : undefined))
      .filter((u): u is string => Boolean(u))
      .slice(0, 12);
    if (uris.length > 0) prefetchCovers(uris, 4);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskCoverKey]);

  const refreshFiles = useCallback(async (): Promise<void> => {
    setRefreshing(true);
    try {
      setDir(getDownloadDir());
      const list = await listDownloaded();
      setFiles(list);
    } catch {
      setFiles([]);
    } finally {
      setRefreshing(false);
    }
  }, []);

  // 进入页面 + 完成任务数变化时刷新本地文件列表
  useEffect(() => {
    setDir(getDownloadDir());
    refreshFiles();
  }, [refreshFiles, doneTasks.length]);

  const handleRemove = (id: string): void => {
    removeTask(id);
    showToast('任务已删除');
  };

  /** 已完成的影视缓存：直接用本地 .ts 文件离线播放 */
  const handlePlayVodCache = (task: DownloadTask): void => {
    if (!task.filePath) {
      showToast('缓存文件不存在，请重新缓存', 'danger');
      return;
    }
    navigation.navigate('VodPlayer', {
      title: task.title,
      url: `file://${task.filePath}`,
      isLive: false,
      epIndex: 0,
    });
  };

  return (
    <View style={styles.root}>
      {/* 顶部 */}
      <View style={[styles.header, {paddingTop: insets.top + 6}]}>
        <CircleButton icon="back" accessibilityLabel="返回" onPress={() => navigation.goBack()} />
        <Text style={styles.headerTitle}>下载中心</Text>
        <CircleButton
          icon="sliders"
          accessibilityLabel="下载设置"
          iconColor={tab === 'set' ? colors.brand : colors.ink2}
          style={tab === 'set' ? styles.headerSettingActive : null}
          onPress={() => setTab('set')}
        />
      </View>

      <PillTabs
        style={styles.tabs}
        value={tab}
        onChange={setTab}
        options={[
          {key: 'ing', label: '下载中', count: ingTasks.length},
          {key: 'done', label: '已完成', count: doneTasks.length},
          {key: 'set', label: '下载设置'},
        ]}
      />

      {tab !== 'set' ? (
        /* 下载中 / 已完成：任务卡 FlatList 虚拟化；目录卡为头部，本地文件为尾部 */
        <FlatList
          style={styles.flex}
          contentContainerStyle={styles.scrollContent}
          data={visibleTasks}
          keyExtractor={(item, index) => `${item.id}-${index}`}
          renderItem={({item: t}) => (
            <TaskCard
              task={t}
              onPause={pauseTask}
              onResume={resumeTask}
              onRemove={handleRemove}
              onPlayLocal={playLocalDownload}
              onPlayVodCache={handlePlayVodCache}
            />
          )}
          ListHeaderComponent={
            tab === 'done' ? (
              <View style={styles.dirCard}>
                <View style={styles.dirHeader}>
                  <Text style={styles.dirTitle}>下载目录</Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="刷新文件列表"
                    disabled={refreshing}
                    onPress={() => {
                      refreshFiles();
                    }}
                    style={({pressed}) => [
                      styles.refreshBtn,
                      pressed && styles.actionPressed,
                    ]}
                  >
                    {refreshing ? (
                      <ActivityIndicator size="small" color={colors.brand} />
                    ) : (
                      <Text style={styles.refreshText}>刷新文件列表</Text>
                    )}
                  </Pressable>
                </View>
                <Text style={styles.dirMeta}>
                  {`本地文件 ${files.length} 个 · 已完成任务 ${doneTasks.length} 个`}
                </Text>
              </View>
            ) : null}
          ListEmptyComponent={
            <Empty
              icon="download"
              title={tab === 'ing' ? '没有进行中的下载' : '还没有已完成内容'}
              description={tab === 'ing' ? '歌曲、书籍与影视缓存会显示在这里' : '完成后可离线播放'}
            />
          }
          ListFooterComponent={
            tab === 'done' && files.length > 0 ? (
              <View style={styles.localSection}>
                <Text style={styles.groupTitle}>本地文件</Text>
                <View style={styles.groupCard}>
                  {files.map((f, i) => (
                    <View
                      key={f.path}
                      style={[
                        styles.fileRow,
                        i < files.length - 1 ? styles.fileBorder : null,
                      ]}
                    >
                      <View style={styles.fileIcon}>
                        <Icon
                          name={
                            f.name.toLowerCase().endsWith('.lrc')
                              ? 'note'
                              : f.name.toLowerCase().endsWith('.txt')
                                ? 'book'
                                : 'download'
                          }
                          size={16}
                          color={colors.muted}
                        />
                      </View>
                      <View style={styles.fileMain}>
                        <Text style={styles.fileName} numberOfLines={1}>
                          {f.name}
                        </Text>
                        <Text style={styles.fileMeta} numberOfLines={1}>
                          {`${formatBytes(f.size)}${
                            f.mtime ? ` · ${formatMtime(f.mtime)}` : ''
                          }`}
                        </Text>
                      </View>
                    </View>
                  ))}
                </View>
              </View>
            ) : null}
          showsVerticalScrollIndicator={false}
          removeClippedSubviews
          initialNumToRender={12}
          maxToRenderPerBatch={8}
          windowSize={5}
        />
      ) : (
        <ScrollView
          style={styles.flex}
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
        >
          <View>
            {/* 组 1：音质与开关 */}
            <View style={styles.groupCard}>
              <Text style={styles.groupTitle}>音质 / 画质</Text>

              <View style={styles.setRow}>
                <View style={styles.setTextWrap}>
                  <Text style={styles.setLabel}>音乐下载音质</Text>
                  <Text style={styles.setDesc}>
                    无损音质需要音源支持，不支持时会自动选择最佳可用音质。
                  </Text>
                </View>
                <SegMini
                  value={settings.quality}
                  onChange={q => updateSettings({quality: q})}
                  options={QUALITY_OPTIONS.map(q => ({key: q, label: q}))}
                />
              </View>

              <View style={styles.divider} />

              <View style={styles.setRow}>
                <View style={styles.setTextWrap}>
                  <Text style={styles.setLabel}>仅 Wi-Fi 下载</Text>
                  <Text style={styles.setDesc}>移动网络下暂停下载任务</Text>
                </View>
                <Switch
                  value={settings.wifiOnly}
                  onValueChange={v => updateSettings({wifiOnly: v})}
                />
              </View>

              <View style={styles.divider} />

              <View style={styles.setRow}>
                <View style={styles.setTextWrap}>
                  <Text style={styles.setLabel}>同时下载歌词</Text>
                  <Text style={styles.setDesc}>下载歌曲时一并保存歌词与封面</Text>
                </View>
                <Switch
                  value={settings.lyrics}
                  onValueChange={v => updateSettings({lyrics: v})}
                />
              </View>

              <View style={styles.divider} />

              <View style={styles.setRow}>
                <View style={styles.setTextWrap}>
                  <Text style={styles.setLabel}>同时任务数</Text>
                  <Text style={styles.setDesc}>
                    同时进行的下载数量，超出后会自动排队。
                  </Text>
                </View>
                <SegMini
                  value={settings.concurrent}
                  onChange={n => updateSettings({concurrent: n})}
                  options={CONCURRENT_OPTIONS.map(n => ({key: n, label: String(n)}))}
                />
              </View>
            </View>

            {/* 组 2：文件命名 */}
            <View style={styles.groupCard}>
              <Text style={styles.groupTitle}>文件命名方式</Text>
              {NAMING_OPTIONS.map((opt, i) => {
                const active = settings.naming === opt.value;
                return (
                  <Pressable
                    key={opt.value}
                    accessibilityRole="radio"
                    accessibilityState={{selected: active}}
                    onPress={() => updateSettings({naming: opt.value})}
                    style={[styles.radioRow, i < NAMING_OPTIONS.length - 1 ? styles.radioBorder : null]}
                  >
                    <View style={[styles.radioOuter, active ? styles.radioOuterActive : null]}>
                      {active ? <View style={styles.radioInner} /> : null}
                    </View>
                    <Text style={[styles.radioLabel, active ? styles.radioLabelActive : null]}>
                      {opt.label}
                    </Text>
                    <Text style={styles.radioDemo} numberOfLines={1}>
                      {opt.demo}
                    </Text>
                  </Pressable>
                );
              })}
              <Text style={styles.pathNote}>
                下载的音乐、章节与影视缓存仅保存在本机应用内，可在「已完成」中播放或删除。
              </Text>
            </View>
          </View>
        </ScrollView>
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
  headerSettingActive: {
    backgroundColor: colors.brandSoft,
    borderColor: 'rgba(201,58,34,0.3)',
  },
  tabs: {
    paddingHorizontal: 16,
    marginBottom: 6,
  },
  scrollContent: {
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 44,
  },
  /* 任务卡 */
  taskCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 13,
    backgroundColor: colors.surface,
    borderRadius: radius.l,
    borderWidth: 1,
    borderColor: colors.lineSoft,
    padding: 14,
    marginBottom: 14,
    shadowColor: '#172033',
    shadowOpacity: 0.06,
    shadowRadius: 12,
    shadowOffset: {width: 0, height: 8},
    elevation: 3,
  },
  taskCover: {
    width: 52,
    height: 52,
    borderRadius: 12,
    overflow: 'hidden',
    flex: 0,
    backgroundColor: colors.surface3,
  },
  taskMain: {
    flex: 1,
    minWidth: 0,
  },
  taskTitle: {
    fontSize: fontSize.f15,
    fontWeight: '900',
    color: colors.ink,
  },
  metaRow: {
    marginTop: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
  },
  qualityPill: {
    height: 20,
    paddingHorizontal: 8,
    borderRadius: 7,
    backgroundColor: colors.musicSoft,
    alignItems: 'center',
    justifyContent: 'center',
    flex: 0,
  },
  qualityText: {
    fontSize: fontSize.f11,
    fontWeight: '900',
    color: colors.music,
  },
  sizeText: {
    fontSize: fontSize.f11,
    color: colors.muted,
    fontFamily: 'JetBrains Mono',
  },
  taskBar: {
    marginTop: 9,
  },
  footRow: {
    marginTop: 7,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  pctText: {
    fontSize: fontSize.f12,
    fontWeight: '900',
    color: colors.brand,
    fontFamily: 'JetBrains Mono',
  },
  pctDone: {
    color: colors.music,
  },
  speedText: {
    fontSize: fontSize.f10,
    color: colors.muted2,
    fontFamily: 'JetBrains Mono',
  },
  taskActions: {
    gap: 10,
    flex: 0,
  },
  roundAction: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    alignItems: 'center',
    justifyContent: 'center',
  },
  doneAction: {
    backgroundColor: colors.musicSoft,
    borderColor: 'rgba(10,114,80,0.25)',
  },
  deleteAction: {
    borderColor: 'rgba(220,59,48,0.28)',
    backgroundColor: 'rgba(220,59,48,0.06)',
  },
  actionPressed: {
    transform: [{scale: 0.9}],
    opacity: 0.85,
  },
  /* 设置组 */
  groupCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.l,
    borderWidth: 1,
    borderColor: colors.lineSoft,
    paddingHorizontal: 16,
    paddingVertical: 16,
    marginBottom: 16,
  },
  groupTitle: {
    fontSize: fontSize.f14,
    fontWeight: '900',
    color: colors.muted,
    letterSpacing: 0.5,
    marginBottom: 6,
  },
  setRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 12,
  },
  setTextWrap: {
    flex: 1,
    minWidth: 0,
  },
  setLabel: {
    fontSize: fontSize.f16,
    fontWeight: '900',
    color: colors.ink,
  },
  setDesc: {
    marginTop: 4,
    fontSize: fontSize.f11,
    lineHeight: 17,
    color: colors.muted,
  },
  divider: {
    height: 1,
    backgroundColor: colors.lineSoft,
  },
  segMini: {
    flexDirection: 'row',
    backgroundColor: colors.surface3,
    borderRadius: radius.m,
    padding: 3,
    gap: 2,
    flex: 0,
  },
  segMiniBtn: {
    height: 32,
    minWidth: 46,
    paddingHorizontal: 12,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segMiniBtnActive: {
    backgroundColor: colors.surface,
    shadowColor: '#172033',
    shadowOpacity: 0.12,
    shadowRadius: 5,
    shadowOffset: {width: 0, height: 2},
    elevation: 2,
  },
  segMiniText: {
    fontSize: fontSize.f13,
    fontWeight: '800',
    color: colors.muted,
  },
  segMiniTextActive: {
    color: colors.brand,
    fontWeight: '900',
  },
  radioRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 15,
  },
  radioBorder: {
    borderBottomWidth: 1,
    borderBottomColor: colors.lineSoft,
  },
  radioOuter: {
    width: 21,
    height: 21,
    borderRadius: 11,
    borderWidth: 2,
    borderColor: '#C2CAD6',
    alignItems: 'center',
    justifyContent: 'center',
    flex: 0,
  },
  radioOuterActive: {
    borderColor: colors.brand,
  },
  radioInner: {
    width: 11,
    height: 11,
    borderRadius: 6,
    backgroundColor: colors.brand,
  },
  radioLabel: {
    fontSize: fontSize.f15,
    fontWeight: '800',
    color: colors.ink,
    flex: 0,
  },
  radioLabelActive: {
    color: colors.brand,
    fontWeight: '900',
  },
  radioDemo: {
    flex: 1,
    minWidth: 0,
    textAlign: 'right',
    fontSize: fontSize.f12,
    color: colors.muted2,
    fontFamily: 'JetBrains Mono',
  },
  pathNote: {
    marginTop: 12,
    fontSize: fontSize.f11,
    lineHeight: 19,
    color: colors.muted2,
  },
  /* 真实下载：示例任务标签 / 排队 / 错误 / 路径 */
  demoPill: {
    height: 20,
    paddingHorizontal: 7,
    borderRadius: 7,
    backgroundColor: colors.surface3,
    alignItems: 'center',
    justifyContent: 'center',
    flex: 0,
  },
  demoText: {
    fontSize: fontSize.f10,
    fontWeight: '900',
    color: colors.muted,
  },
  queuePill: {
    height: 20,
    paddingHorizontal: 7,
    borderRadius: 7,
    backgroundColor: colors.brandSoft,
    alignItems: 'center',
    justifyContent: 'center',
    flex: 0,
  },
  queueText: {
    fontSize: fontSize.f10,
    fontWeight: '900',
    color: colors.brand,
  },
  queueAction: {
    backgroundColor: colors.surface2,
    borderColor: colors.lineSoft,
  },
  playLocalBtn: {
    marginTop: 7,
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.pill,
    backgroundColor: colors.musicSoft,
  },
  playLocalText: {
    fontSize: fontSize.f11,
    fontWeight: '800',
    color: colors.music,
  },
  pctError: {
    color: colors.danger,
  },
  errorText: {
    marginTop: 6,
    fontSize: fontSize.f11,
    lineHeight: 16,
    color: colors.danger,
  },
  /* 已完成页：下载目录卡片 */
  dirCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.l,
    borderWidth: 1,
    borderColor: colors.lineSoft,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 14,
  },
  dirHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  dirTitle: {
    fontSize: fontSize.f13,
    fontWeight: '900',
    color: colors.ink,
  },
  refreshBtn: {
    height: 30,
    paddingHorizontal: 12,
    borderRadius: radius.pill,
    backgroundColor: colors.brandSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  refreshText: {
    fontSize: fontSize.f11,
    fontWeight: '800',
    color: colors.brand,
  },
  dirMeta: {
    marginTop: 4,
    fontSize: fontSize.f11,
    color: colors.muted2,
  },
  /* 本地文件小节 */
  localSection: {
    marginTop: 4,
  },
  fileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
  },
  fileBorder: {
    borderBottomWidth: 1,
    borderBottomColor: colors.lineSoft,
  },
  fileIcon: {
    width: 32,
    height: 32,
    borderRadius: 10,
    backgroundColor: colors.surface3,
    alignItems: 'center',
    justifyContent: 'center',
    flex: 0,
  },
  fileMain: {
    flex: 1,
    minWidth: 0,
  },
  fileName: {
    fontSize: fontSize.f13,
    fontWeight: '800',
    color: colors.ink,
  },
  fileMeta: {
    marginTop: 2,
    fontSize: fontSize.f11,
    color: colors.muted2,
    fontFamily: 'JetBrains Mono',
  },
});
