/**
 * PlaylistsScreen —— 音乐歌单中心（路由 Playlists，参数 {tab?:'mine'|'square'}）
 *
 * 数据流：store.playlists（内置 12 个 + store.customPlaylists 用户自建）、
 * store.counts 计数覆盖；新建歌单走 store.createPlaylist（AsyncStorage 持久化）。
 * 我的 = MINE_IDS 或 custom；广场 = 其余内置。
 */
import React, {useEffect, useMemo, useState} from 'react';
import {
  View,
  Text,
  ScrollView,
  Pressable,
  TextInput,
  Modal,
  StyleSheet,
  useWindowDimensions,
} from 'react-native';
import type {StyleProp, ViewStyle} from 'react-native';
import {useNavigation, useRoute} from '@react-navigation/native';
import type {RouteProp} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {colors, fontSize, radius, shadow} from '@/theme';
import type {
  Playlist,
  PlaylistTrack,
  RootStackParamList,
  UnifiedSong,
} from '@/types';
import {useAppStore} from '@/store/AppStore';
import {Cover, Icon, YButton, prefetchCovers, showToast} from '@/components';
import {extractSongCover} from '@/services/musicHost/pluginStore';
import {CircleButton, PillTabs} from './widgets';

type Nav = NativeStackNavigationProp<RootStackParamList>;
type PlaylistsRoute = RouteProp<RootStackParamList, 'Playlists'>;
type PlTab = 'mine' | 'square';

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

/** 歌单卡（与 PlaylistCard 同视觉，补充真实封面 uri；sample 为明确标注的原型示例歌单） */
function PlaylistGridCard({
  playlist,
  count,
  coverUri,
  sample = false,
  onPress,
  onPlay,
  style,
}: {
  playlist: Playlist;
  /** 真实曲目数；不传按 0 展示，绝不回退原型假 count */
  count?: number;
  coverUri?: string;
  /** 示例歌单：副标题不展示假的用户拥有信息 */
  sample?: boolean;
  onPress?: (playlist: Playlist) => void;
  onPlay?: (playlist: Playlist) => void;
  style?: StyleProp<ViewStyle>;
}): React.ReactElement {
  const displayCount = count ?? 0;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => onPress?.(playlist)}
      style={({pressed}) => [styles.plCard, style, pressed && styles.plPressed]}
    >
      <View style={styles.plCoverWrap}>
        <Cover
          title={playlist.name}
          seed={playlist.id}
          kind={playlist.kind === 'DISC' ? 'DISC' : 'MUSIC'}
          width="100%"
          height="100%"
          radius={radius.m}
          uri={coverUri}
        />
        <View style={styles.plCountBadge} pointerEvents="none">
          <Icon name="note" size={10} color="#FFFFFF" />
          <Text style={styles.plCountText}>{displayCount}</Text>
        </View>
        {onPlay ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="播放全部"
            onPress={() => onPlay(playlist)}
            style={({pressed}) => [
              styles.plPlayBtn,
              pressed && styles.plPlayBtnPressed,
            ]}
          >
            <Icon name="play" size={16} color="#FFFFFF" />
          </Pressable>
        ) : null}
      </View>
      <Text style={styles.plTitle} numberOfLines={1}>
        {playlist.name}
      </Text>
      <Text style={styles.plDesc} numberOfLines={1}>
        {sample
          ? `示例推荐${playlist.desc ? ` · ${playlist.desc}` : ''}`
          : `${playlist.owner ?? '我的歌单'}${
              playlist.desc ? ` · ${playlist.desc}` : ''
            }`}
      </Text>
    </Pressable>
  );
}

export default function PlaylistsScreen(): React.ReactElement {
  const navigation = useNavigation<Nav>();
  const route = useRoute<PlaylistsRoute>();
  const insets = useSafeAreaInsets();
  const {width: winW} = useWindowDimensions();
  const {
    playlists,
    getPlaylistTracks,
    createPlaylist,
    playPlaylist,
  } = useAppStore();

  const [tab, setTab] = useState<PlTab>(route.params?.tab ?? 'mine');
  const [modalVisible, setModalVisible] = useState(false);
  const [nameInput, setNameInput] = useState('');

  /**
   * 每个歌单的真实统计：count 只数真实曲目（插件种子 / 本地文件），
   * cover 取首条真实曲目封面（优先插件 raw 提取，其次歌曲字段归一），无封面走排版底。
   * 不使用 store.getPlaylistCount / playlist.count（内置歌单带 128 等原型假计数）。
   */
  const playlistStats = useMemo(() => {
    const out: Record<string, {count: number; cover?: string}> = {};
    playlists.forEach(p => {
      const realTracks = getPlaylistTracks(p.id).filter(isRealPlaylistTrack);
      let cover: string | undefined;
      for (const t of realTracks) {
        const fromRaw = t.raw ? extractSongCover(t.raw) : undefined;
        const uri =
          fromRaw && !PLACEHOLDER_COVER_RE.test(fromRaw)
            ? fromRaw
            : coverUriOf(t.song);
        if (uri) {
          cover = uri;
          break;
        }
      }
      out[p.id] = {count: realTracks.length, cover};
    });
    return out;
  }, [playlists, getPlaylistTracks]);

  /** 我的歌单：固定「我喜欢的音乐」+ 自建 + 已有真实曲目的内置歌单（去重） */
  const mineList = useMemo(() => {
    const like = playlists.find(p => p.id === 'pl-like');
    const customs = playlists.filter(p => p.custom);
    const usedBuiltins = playlists.filter(
      p => !p.custom && p.id !== 'pl-like' && (playlistStats[p.id]?.count ?? 0) > 0,
    );
    const out: Playlist[] = [];
    const seen = new Set<string>();
    [like, ...customs, ...usedBuiltins].forEach(p => {
      if (p && !seen.has(p.id)) {
        seen.add(p.id);
        out.push(p);
      }
    });
    return out;
  }, [playlists, playlistStats]);

  /** 歌单广场：剩余内置原型歌单，明确作为「推荐歌单（示例）」呈现，计数为真实曲目数（初始 0） */
  const squareList = useMemo(
    () =>
      playlists.filter(
        p =>
          !p.custom &&
          p.id !== 'pl-like' &&
          (playlistStats[p.id]?.count ?? 0) === 0,
      ),
    [playlists, playlistStats],
  );

  /** 我的歌单中真实歌曲总数（用于空态引导） */
  const mineRealTotal = useMemo(
    () => mineList.reduce((sum, p) => sum + (playlistStats[p.id]?.count ?? 0), 0),
    [mineList, playlistStats],
  );

  useEffect(() => {
    const uris = mineList
      .map(p => playlistStats[p.id]?.cover)
      .filter((u): u is string => Boolean(u))
      .slice(0, 12);
    if (uris.length > 0) prefetchCovers(uris, 4);
  }, [mineList, playlistStats]);

  const gap = 12;
  const colWidth = (winW - 36 - gap) / 2;

  const openCreate = (): void => {
    setNameInput('');
    setModalVisible(true);
  };

  const confirmCreate = (): void => {
    const created = createPlaylist(nameInput);
    setModalVisible(false);
    setNameInput('');
    setTab('mine');
    showToast(`歌单「${created.name}」已创建`, 'book');
  };

  return (
    <View style={styles.root}>
      {/* 顶部 */}
      <View style={[styles.header, {paddingTop: insets.top + 6}]}>
        <CircleButton icon="back" accessibilityLabel="返回" onPress={() => navigation.goBack()} />
        <Text style={styles.headerTitle}>音乐歌单</Text>
        <YButton title="新建" icon="spark" size="sm" onPress={openCreate} />
      </View>

      <PillTabs
        style={styles.tabs}
        value={tab}
        onChange={setTab}
        options={[
          {key: 'mine', label: '我的歌单', count: mineList.length},
          {key: 'square', label: '推荐示例', count: squareList.length},
        ]}
      />

      <ScrollView
        style={styles.flex}
        contentContainerStyle={styles.gridContent}
        showsVerticalScrollIndicator={false}
      >
        {tab === 'square' ? (
          <View style={styles.sampleHead}>
            <Text style={styles.sampleTitle}>推荐歌单（示例）</Text>
            <Text style={styles.sampleNotice}>
              以下为界面内置的示例歌单（初始 0 首真实歌曲）；在「听音」把搜索到的歌曲加入后，会出现在「我的歌单」。
            </Text>
          </View>
        ) : null}

        <View style={styles.grid}>
          {tab === 'mine' ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="新建歌单"
              onPress={openCreate}
              style={({pressed}) => [
                styles.createCard,
                {width: colWidth, height: colWidth + 46},
                pressed && styles.createCardPressed,
              ]}
            >
              <View style={styles.createIconCircle}>
                <Text style={styles.createPlus}>✦</Text>
              </View>
              <Text style={styles.createText}>新建歌单</Text>
            </Pressable>
          ) : null}

          {(tab === 'mine' ? mineList : squareList).map(p => {
            const stats = playlistStats[p.id] ?? {count: 0};
            return (
              <PlaylistGridCard
                key={p.id}
                playlist={p}
                count={stats.count}
                coverUri={stats.cover}
                sample={tab === 'square'}
                style={{width: colWidth}}
                onPress={pl => navigation.navigate('PlaylistDetail', {id: pl.id})}
                // 仅在有真实曲目时展示播放全部，避免空歌单触发原型 mock 播放
                onPlay={
                  stats.count > 0 ? pl => playPlaylist(pl.id) : undefined
                }
              />
            );
          })}
        </View>

        {tab === 'mine' && mineRealTotal === 0 ? (
          <View style={styles.emptyGuide}>
            <Text style={styles.emptyGuideTitle}>还没有收藏歌曲</Text>
            <Text style={styles.emptyGuideText}>
              到「听音」搜索歌曲（如《绿色》），点结果行右侧的歌单图标加入「我喜欢的音乐」。
            </Text>
            <YButton
              title="去搜索音乐"
              icon="search"
              size="sm"
              tone="music"
              onPress={() => navigation.navigate('Main', {screen: 'music'})}
            />
          </View>
        ) : (
          <Text style={styles.hint}>
            在「听音」搜索结果里可以把歌曲加入歌单；已下载的音乐也能离线播放。
          </Text>
        )}
      </ScrollView>

      {/* 新建歌单小弹窗 */}
      <Modal
        visible={modalVisible}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setModalVisible(false)}
      >
        <Pressable style={styles.modalMask} onPress={() => setModalVisible(false)}>
          <Pressable style={styles.modalCard} onPress={() => undefined}>
            <Text style={styles.modalTitle}>新建歌单</Text>
            <TextInput
              value={nameInput}
              onChangeText={setNameInput}
              placeholder="给歌单起个名字，如：通勤摇滚"
              placeholderTextColor={colors.muted2}
              maxLength={20}
              autoFocus
              style={styles.modalInput}
              onSubmitEditing={confirmCreate}
            />
            <View style={styles.modalActions}>
              <YButton
                title="取消"
                variant="ghost"
                style={styles.modalBtn}
                onPress={() => setModalVisible(false)}
              />
              <YButton title="创建" style={styles.modalBtn} onPress={confirmCreate} />
            </View>
          </Pressable>
        </Pressable>
      </Modal>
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
  gridContent: {
    paddingHorizontal: 18,
    paddingTop: 14,
    paddingBottom: 44,
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  createCard: {
    borderRadius: radius.l,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: 'rgba(151,160,173,0.65)',
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14,
  },
  createCardPressed: {
    backgroundColor: colors.surface2,
    borderColor: colors.brand,
  },
  createIconCircle: {
    width: 58,
    height: 58,
    borderRadius: 29,
    backgroundColor: colors.brandSoft,
    borderWidth: 1,
    borderColor: 'rgba(201,58,34,0.25)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  createPlus: {
    fontSize: 24,
    color: colors.brand,
  },
  createText: {
    fontSize: fontSize.f14,
    fontWeight: '800',
    color: colors.muted,
  },
  hint: {
    marginTop: 20,
    fontSize: fontSize.f11,
    lineHeight: 19,
    color: colors.muted2,
  },
  /* 示例歌单分区说明 */
  sampleHead: {
    marginBottom: 12,
    paddingHorizontal: 2,
    gap: 5,
  },
  sampleTitle: {
    fontSize: fontSize.f15,
    fontWeight: '900',
    color: colors.ink,
  },
  sampleNotice: {
    fontSize: fontSize.f11,
    lineHeight: 17,
    color: colors.muted2,
  },
  /* 我的歌单全空时的引导卡 */
  emptyGuide: {
    marginTop: 18,
    paddingVertical: 22,
    paddingHorizontal: 18,
    borderRadius: radius.l,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.lineSoft,
    alignItems: 'center',
    gap: 8,
  },
  emptyGuideTitle: {
    fontSize: fontSize.f14,
    fontWeight: '900',
    color: colors.ink,
  },
  emptyGuideText: {
    fontSize: fontSize.f12,
    lineHeight: 19,
    color: colors.muted,
    textAlign: 'center',
    marginBottom: 6,
  },
  modalMask: {
    flex: 1,
    backgroundColor: 'rgba(8,10,8,0.45)',
    justifyContent: 'center',
    paddingHorizontal: 34,
  },
  modalCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.l,
    padding: 22,
  },
  modalTitle: {
    fontSize: fontSize.f18,
    fontWeight: '900',
    color: colors.ink,
    marginBottom: 16,
  },
  modalInput: {
    height: 46,
    borderRadius: radius.m,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface2,
    paddingHorizontal: 14,
    fontSize: fontSize.f14,
    color: colors.ink,
  },
  modalActions: {
    marginTop: 18,
    flexDirection: 'row',
    gap: 12,
  },
  modalBtn: {
    flex: 1,
  },

  /* 歌单卡（与 PlaylistCard 同视觉） */
  plCard: {
    width: 148,
    flex: 0,
  },
  plPressed: {
    opacity: 0.94,
  },
  plCoverWrap: {
    width: '100%',
    aspectRatio: 1,
    borderRadius: radius.m,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface2,
  },
  plCountBadge: {
    position: 'absolute',
    top: 7,
    right: 7,
    height: 20,
    paddingHorizontal: 7,
    borderRadius: 7,
    backgroundColor: 'rgba(8,10,8,0.62)',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  plCountText: {
    color: '#FFFFFF',
    fontFamily: 'JetBrains Mono',
    fontSize: 9.5,
    fontWeight: '700',
  },
  plPlayBtn: {
    position: 'absolute',
    right: 8,
    bottom: 8,
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.brand,
    ...shadow.brandSm,
  },
  plPlayBtnPressed: {
    transform: [{scale: 0.9}],
  },
  plTitle: {
    marginTop: 9,
    fontSize: fontSize.f13,
    fontWeight: '800',
    lineHeight: 18,
    color: colors.ink,
  },
  plDesc: {
    marginTop: 3,
    fontSize: 10.5,
    color: colors.muted,
  },
});
