/**
 * PlaylistDetailScreen —— 歌单详情（路由 PlaylistDetail，参数 {id:string}）
 *
 * 数据流：store.playlists / store.favs + 歌单真实曲目 store.getPlaylistTracks
 *（搜索加入 / 播放器「喜欢」写入 / 已下载本地文件）。
 * 列表只渲染真实曲目（插件种子 / 本地文件）；历史遗留的无种子 mock 条目进入页面即清理。
 * 「播放全部」/ 单曲播放走 store.playPlaylistTracks（远程种子取链 / 本地文件）；
 * 单曲下载：远程种子走 downloadMusic（按设置音质重新取链），无可用源时明确提示，不造示例任务。
 */
import React, {useEffect, useMemo, useState} from 'react';
import {View, Text, FlatList, Pressable, StyleSheet} from 'react-native';
import {useNavigation, useRoute} from '@react-navigation/native';
import type {RouteProp} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {colors, fontSize, radius, shadow} from '@/theme';
import type {PlaylistTrack, RootStackParamList, UnifiedSong} from '@/types';
import {useAppStore} from '@/store/AppStore';
import {Cover, Empty, Icon, YButton, prefetchCovers, showToast} from '@/components';
import type {IconName} from '@/components';
import {extractSongCover} from '@/services/musicHost/pluginStore';
import {CircleButton} from './widgets';

type Nav = NativeStackNavigationProp<RootStackParamList>;
type DetailRoute = RouteProp<RootStackParamList, 'PlaylistDetail'>;
type DetailTab = 'songs' | 'intro' | 'comments';

/** 占位生成图链接特征（原型 text_to_image 服务会返回 “image is generating” 占位图） */
const PLACEHOLDER_COVER_RE = /text_to_image|image[ -]?generating|mchost\.guru\/api\/ide\/v1\/text_to_image/i;

/** 取可渲染的远程封面地址（仅 http/https；占位生成链接忽略） */
function coverUriOf(song?: UnifiedSong | null): string | undefined {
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

function RoundIcon({
  name,
  color = colors.muted2,
  onPress,
  label,
}: {
  name: IconName;
  color?: string;
  onPress: () => void;
  label: string;
}): React.ReactElement {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={6}
      onPress={onPress}
      style={({pressed}) => [styles.roundIcon, pressed && styles.roundIconPressed]}
    >
      <Icon name={name} size={18} color={color} />
    </Pressable>
  );
}

export default function PlaylistDetailScreen(): React.ReactElement {
  const navigation = useNavigation<Nav>();
  const route = useRoute<DetailRoute>();
  const insets = useSafeAreaInsets();
  const {
    playlists,
    favs,
    getPlaylistTracks,
    removeTrackFromPlaylist,
    toggleFav,
    playPlaylistTracks,
    downloadMusic,
    settings,
  } = useAppStore();

  const playlistId = route.params.id;
  const [tab, setTab] = useState<DetailTab>('songs');
  const [busySongId, setBusySongId] = useState<string | null>(null);

  // 歌单必须来自 store 真实列表；找不到时渲染「不存在」空态（不回退 mock 歌单）
  const playlist = useMemo(
    () => playlists.find(p => p.id === playlistId) ?? null,
    [playlists, playlistId],
  );
  const fav = favs.includes(playlistId);
  const storedTracks = getPlaylistTracks(playlistId);

  /*
   * 清理历史遗留的无种子条目（播放器未选曲时自动播放的 mock《绿色》被点「喜欢」等）：
   * 这类条目既不能取链也不是本地文件，进入详情即通过现有 action 移除并持久化，
   * 保证列表、计数与播放队列完全一致。
   */
  useEffect(() => {
    storedTracks.forEach(t => {
      if (!isRealPlaylistTrack(t)) {
        removeTrackFromPlaylist(playlistId, t.song.id);
      }
    });
  }, [playlistId, storedTracks, removeTrackFromPlaylist]);

  // 渲染/播放/计数统一只认真实曲目（清理完成前也不会闪现 mock 行）
  const tracks = useMemo(
    () => storedTracks.filter(isRealPlaylistTrack),
    [storedTracks],
  );
  const count = tracks.length;

  const headCoverUri = useMemo(() => {
    for (const t of tracks) {
      const fromRaw = t.raw ? extractSongCover(t.raw) : undefined;
      const uri =
        fromRaw && !PLACEHOLDER_COVER_RE.test(fromRaw)
          ? fromRaw
          : coverUriOf(t.song);
      if (uri) return uri;
    }
    return undefined;
  }, [tracks]);

  /* 歌单曲目到达后预热前 12 张真实封面（失败静默） */
  useEffect(() => {
    if (tracks.length === 0) return;
    const uris = tracks
      .map(t => coverUriOf(t.song))
      .filter((u): u is string => Boolean(u))
      .slice(0, 12);
    if (uris.length > 0) prefetchCovers(uris, 4);
  }, [tracks]);

  const handlePlayAll = (): void => {
    if (!playlist || tracks.length === 0) {
      showToast('歌单还没有歌曲，先到「听音」搜索并加入吧', 'danger');
      return;
    }
    showToast(`开始播放歌单：${playlist.name}`);
    void playPlaylistTracks(playlistId, 0);
  };

  const handleRemove = (track: PlaylistTrack): void => {
    removeTrackFromPlaylist(playlistId, track.song.id);
    showToast(`已从歌单移除「${track.song.title}」`);
  };

  const handleDownloadTrack = async (track: PlaylistTrack): Promise<void> => {
    if (busySongId) return;
    if (track.pluginId && track.raw) {
      setBusySongId(track.song.id);
      try {
        const res = await downloadMusic(track.song, {
          quality: settings.quality,
          lyric: {pluginId: track.pluginId, raw: track.raw},
          seed: {
            song: track.song,
            pluginId: track.pluginId,
            pluginName: track.pluginName ?? track.pluginId,
            raw: track.raw,
            quality: settings.quality,
          },
        });
        if (res.real) {
          showToast(`已开始下载：${track.song.title}`, 'music');
        } else {
          // 无真实直链时 store 会回退模拟任务；UI 明确告知不是真实下载
          showToast(`「${track.song.title}」暂时没有可用下载源`, 'danger');
        }
      } catch {
        showToast('下载失败，请稍后重试', 'danger');
      } finally {
        setBusySongId(null);
      }
      return;
    }
    if (track.localPath) {
      showToast('该曲目已是本地文件，无需重复下载', 'music');
      return;
    }
    // 无远程种子 / 非本地文件的条目不进入列表（见清理 effect），兜底明确提示
    showToast('该曲目暂无可用下载源', 'danger');
  };

  const trackSub = (t: PlaylistTrack): string => {
    const parts: Array<string | undefined> = [t.song.artist];
    if (t.pluginId && t.raw) {
      parts.push(friendlySourceName(t.pluginName));
    } else if (t.localPath) {
      parts.push('本地文件');
    }
    if (t.song.durationText) parts.push(t.song.durationText);
    return parts.filter(Boolean).join(' · ');
  };

  const tabs: Array<{key: DetailTab; label: string}> = [
    {key: 'songs', label: `歌曲 ${tracks.length}`},
    {key: 'intro', label: '简介'},
    {key: 'comments', label: '评论'},
  ];

  /* 歌单不存在（如旧链接 / 已被移除）：真实空态，不回退任何 mock 歌单 */
  if (!playlist) {
    return (
      <View style={styles.root}>
        <View style={[styles.header, {paddingTop: insets.top + 6}]}>
          <CircleButton
            icon="back"
            accessibilityLabel="返回歌单中心"
            onPress={() => navigation.navigate('Playlists')}
          />
          <Text style={styles.headerTitle}>歌单详情</Text>
          <View style={styles.headerSidePlaceholder} />
        </View>
        <Empty
          icon="note"
          title="歌单不存在或已被移除"
          description="返回歌单中心查看你的真实歌单，或到「听音」搜索并收藏歌曲。"
          actionText="去搜索音乐"
          onAction={() => navigation.navigate('Main', {screen: 'music'})}
        />
      </View>
    );
  }

  // 头部身份文案：固定喜欢歌单 / 自建歌单明确为「我的」，其余保留来源名
  const ownerLabel =
    playlist.id === 'pl-like'
      ? '我的喜欢'
      : playlist.custom
        ? (playlist.owner ?? '我创建的')
        : (playlist.owner ?? '精选歌单');
  const kickerLabel =
    playlist.id === 'pl-like' || playlist.custom ? '我的歌单' : '精选歌单';

  return (
    <View style={styles.root}>
      {/* 顶部导航 */}
      <View style={[styles.header, {paddingTop: insets.top + 6}]}>
        <CircleButton
          icon="back"
          accessibilityLabel="返回歌单中心"
          onPress={() => navigation.navigate('Playlists')}
        />
        <Text style={styles.headerTitle}>歌单详情</Text>
        <CircleButton
          icon="list"
          accessibilityLabel="分享歌单"
          onPress={() => showToast('歌单链接已复制')}
        />
      </View>

      {/* 曲目 FlatList 虚拟化；头部歌单卡/分段在 ListHeader，简介评论走空态槽位 */}
      <FlatList
        style={styles.flex}
        contentContainerStyle={styles.scrollContent}
        data={tab === 'songs' ? tracks : []}
        keyExtractor={(item, index) => `${item.song.id}-${index}`}
        renderItem={({item: t, index: i}) => (
          <View style={styles.songItemWrap}>
            <Pressable
              accessibilityRole="button"
              style={({pressed}) => [styles.songRow, pressed && styles.songRowPressed]}
              onPress={() => {
                void playPlaylistTracks(playlistId, i);
              }}
            >
              <Text style={styles.songIndex}>{String(i + 1).padStart(2, '0')}</Text>
              <View style={styles.songCover}>
                <Cover
                  title={t.song.title}
                  seed={t.song.id}
                  kind="MUSIC"
                  width="100%"
                  height="100%"
                  radius={12}
                  uri={coverUriOf(t.song)}
                />
              </View>
              <View style={styles.songMain}>
                <Text style={styles.songTitle} numberOfLines={1}>
                  {t.song.title}
                </Text>
                <Text style={styles.songSub} numberOfLines={2}>
                  {trackSub(t)}
                </Text>
              </View>
              <View style={styles.songActions}>
                <RoundIcon
                  label="从歌单移除"
                  name="close"
                  onPress={() => handleRemove(t)}
                />
                <RoundIcon
                  label="下载"
                  name="download"
                  onPress={() => {
                    void handleDownloadTrack(t);
                  }}
                />
              </View>
            </Pressable>
          </View>
        )}
        ListHeaderComponent={
          <>
        {/* 头部白卡 */}
        <View style={styles.headCard}>
          <View style={styles.headCover}>
            <Cover
              title={playlist.name}
              seed={playlist.id}
              kind={playlist.kind === 'DISC' ? 'DISC' : 'MUSIC'}
              width="100%"
              height="100%"
              radius={radius.m}
              uri={headCoverUri}
            />
          </View>
          <View style={styles.headInfo}>
            <Text style={styles.kicker} numberOfLines={1}>
              {kickerLabel}
            </Text>
            <Text style={styles.plName} numberOfLines={2}>
              {playlist.name}
            </Text>
            <Text style={styles.plMeta} numberOfLines={1}>
              {`${ownerLabel} · ${count} 首`}
            </Text>
            <Text style={styles.plDesc} numberOfLines={2}>
              {playlist.desc ?? ''}
            </Text>
            <View style={styles.headActions}>
              <YButton
                title="播放全部"
                icon="play"
                onPress={handlePlayAll}
                style={styles.playAllBtn}
              />
              <YButton
                title={fav ? '已收藏' : '收藏'}
                icon="heart"
                variant="ghost"
                onPress={() => {
                  toggleFav(playlistId);
                  showToast(fav ? '已取消收藏' : '已收藏歌单', 'book');
                }}
                style={[
                  styles.favBtn,
                  fav ? {borderColor: colors.book, backgroundColor: colors.bookSoft} : null,
                ]}
                textStyle={fav ? {color: colors.book} : undefined}
              />
            </View>
          </View>
        </View>

        {/* 歌曲 / 简介 / 评论 分段 */}
        <View style={styles.segRow}>
          {tabs.map(t => {
            const active = tab === t.key;
            return (
              <Pressable
                key={t.key}
                accessibilityRole="button"
                accessibilityState={{selected: active}}
                onPress={() => setTab(t.key)}
                style={[styles.segPill, active ? styles.segPillActive : styles.segPillIdle]}
              >
                <Text style={[styles.segText, active ? styles.segTextActive : styles.segTextIdle]}>
                  {t.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {tab === 'songs' && tracks.length > 0 ? (
          <View style={styles.songTopSpacer} />
        ) : null}
          </>
        }
        ListEmptyComponent={
          tab === 'songs' ? (
            <Empty
              icon="note"
              title="还没有歌曲"
              description="去「听音」搜索歌曲，点击结果行右侧的歌单图标加入；或在播放器点「喜欢」收藏当前歌曲。"
              actionText="去搜索音乐"
              onAction={() => navigation.navigate('Main', {screen: 'music'})}
            />
          ) : (
            <View style={styles.placeholderCard}>
              <Text style={styles.placeholderTitle}>
                {tab === 'intro' ? '歌单简介' : '评论区'}
              </Text>
              <Text style={styles.placeholderText}>
                {tab === 'intro'
                  ? `${playlist.name} · ${ownerLabel} · 共 ${count} 首。${
                      playlist.desc ?? ''
                    }`
                  : '评论功能即将上线，敬请期待。'}
              </Text>
            </View>
          )
        }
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
    paddingBottom: 8,
  },
  headerTitle: {
    flex: 1,
    fontSize: fontSize.f21,
    fontWeight: '900',
    color: colors.ink,
  },
  /* 歌单不存在空态下，与右侧圆形按钮等宽的占位，保证标题居中 */
  headerSidePlaceholder: {
    width: 36,
    height: 36,
    flex: 0,
  },
  scrollContent: {
    paddingBottom: 48,
  },
  headCard: {
    marginHorizontal: 16,
    marginTop: 8,
    backgroundColor: colors.surface,
    borderRadius: radius.l,
    borderWidth: 1,
    borderColor: colors.lineSoft,
    padding: 16,
    flexDirection: 'row',
    gap: 15,
    ...shadow.card,
  },
  headCover: {
    width: 118,
    height: 118,
    borderRadius: radius.m,
    overflow: 'hidden',
    flex: 0,
    backgroundColor: colors.surface3,
  },
  headInfo: {
    flex: 1,
    minWidth: 0,
  },
  kicker: {
    fontSize: fontSize.f10,
    fontWeight: '900',
    letterSpacing: 2,
    color: colors.brand,
  },
  plName: {
    marginTop: 5,
    fontSize: fontSize.f21,
    fontWeight: '900',
    color: colors.ink,
    lineHeight: 27,
  },
  plMeta: {
    marginTop: 6,
    fontSize: fontSize.f12,
    color: colors.muted,
  },
  plDesc: {
    marginTop: 4,
    fontSize: fontSize.f11,
    lineHeight: 17,
    color: colors.muted2,
  },
  headActions: {
    marginTop: 10,
    gap: 8,
  },
  playAllBtn: {
    height: 42,
  },
  favBtn: {
    height: 42,
  },
  segRow: {
    flexDirection: 'row',
    gap: 10,
    paddingHorizontal: 16,
    marginTop: 18,
    marginBottom: 6,
  },
  segPill: {
    height: 38,
    paddingHorizontal: 18,
    borderRadius: radius.pill,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segPillActive: {
    backgroundColor: colors.brand,
    borderColor: colors.brand,
    shadowColor: colors.brand,
    shadowOpacity: 0.25,
    shadowRadius: 8,
    shadowOffset: {width: 0, height: 6},
    elevation: 4,
  },
  segPillIdle: {
    backgroundColor: colors.surface,
    borderColor: colors.line,
  },
  segText: {
    fontSize: fontSize.f13,
    fontWeight: '800',
  },
  segTextActive: {
    color: '#FFFFFF',
  },
  segTextIdle: {
    color: colors.muted,
  },
  songItemWrap: {
    paddingHorizontal: 10,
  },
  songTopSpacer: {
    height: 4,
  },
  songRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    paddingVertical: 9,
    paddingHorizontal: 8,
    borderRadius: radius.m,
  },
  songRowPressed: {
    backgroundColor: colors.surface2,
  },
  songIndex: {
    width: 24,
    textAlign: 'center',
    fontSize: fontSize.f12,
    color: colors.muted2,
    fontFamily: 'JetBrains Mono',
    flex: 0,
  },
  songCover: {
    width: 46,
    height: 46,
    borderRadius: 12,
    overflow: 'hidden',
    flex: 0,
    backgroundColor: colors.surface3,
  },
  songMain: {
    flex: 1,
    minWidth: 0,
  },
  songTitle: {
    fontSize: fontSize.f15,
    fontWeight: '800',
    color: colors.ink,
  },
  songSub: {
    marginTop: 3,
    fontSize: 11.5,
    color: colors.muted,
  },
  songActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    flex: 0,
  },
  roundIcon: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  roundIconPressed: {
    backgroundColor: colors.surface3,
    transform: [{scale: 0.9}],
  },
  placeholderCard: {
    marginHorizontal: 16,
    marginTop: 10,
    backgroundColor: colors.surface,
    borderRadius: radius.l,
    borderWidth: 1,
    borderColor: colors.lineSoft,
    padding: 18,
  },
  placeholderTitle: {
    fontSize: fontSize.f15,
    fontWeight: '900',
    color: colors.ink,
    marginBottom: 8,
  },
  placeholderText: {
    fontSize: fontSize.f13,
    lineHeight: 22,
    color: colors.muted,
  },
});
