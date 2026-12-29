/**
 * MiniPlayer —— 全局迷你播放器（挂在 CustomTabBar 上方）
 * 像素参考：app-ui/preview/04-music-mini.png
 * 44 封面 + 标题/艺术家 + 播放暂停/关闭 + 底部 2.5 进度条；点主体进 MusicPlayer。
 * 定位由本组件自管：position:absolute / left:10 / right:10 / bottom:62+安全区。
 */
import React, {useEffect, useState} from 'react';
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  ActivityIndicator,
} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useNavigation} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {colors, fontSize, shadow, layout} from '@/theme';
import type {RootStackParamList} from '@/types';
import {useAppStore} from '@/store/AppStore';
import {usePlaybackProgress} from '@/services/playbackProgress';
import {Cover, Icon} from '@/components';

type RootNav = NativeStackNavigationProp<RootStackParamList>;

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

export function MiniPlayer(): React.ReactElement | null {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<RootNav>();
  const {player, togglePlay, remoteTrack, remoteStatus} = useAppStore();
  // 细进度条订阅独立高频 Store（500ms），无需 AppStore 心跳
  const pp = usePlaybackProgress();
  const [hidden, setHidden] = useState(false);

  const song = player.index >= 0 ? player.queue[player.index] : undefined;

  // 切到新曲目时重新出现（即使上一首被关闭）
  useEffect(() => {
    setHidden(false);
  }, [player.index, song?.id]);

  if (player.index < 0 || !song || hidden) return null;

  const remoteLoading = Boolean(remoteTrack) && remoteStatus === 'loading';
  const remoteError = Boolean(remoteTrack) && remoteStatus === 'error';
  // 远程插件曲目展示真实封面；本地文件 / 示例曲目保持排版封面
  const coverUri =
    remoteTrack && !remoteTrack.local
      ? coverUriOf(remoteTrack.song) ?? coverUriOf(song)
      : undefined;

  // 注意：remoteTrack.local 的「已下载本地文件」同样由全局 Video（file://）播放，
  // 其 500ms 进度也只写入 playbackProgress，故只要存在 remoteTrack 就用 pp；
  // 仅无 remoteTrack 的 mock/示例队列走 AppStore 的 1s PLAYER_TICK（player）
  const progressSource = remoteTrack ? pp : player;
  const percent =
    progressSource.duration > 0
      ? Math.max(
          0,
          Math.min(100, (progressSource.current / progressSource.duration) * 100),
        )
      : 0;

  return (
    <View
      pointerEvents="box-none"
      style={[
        styles.anchor,
        // 手势条真机留足间距：安全区不足 8 时按 8 兜底，再整体上移 8
        {bottom: layout.tabBarHeight + Math.max(insets.bottom, 8) + 8},
      ]}
    >
      <View style={styles.card}>
        {/* 主体：进入全屏播放器 */}
        <Pressable
          accessibilityRole="button"
          style={({pressed}) => [styles.main, pressed && styles.mainPressed]}
          onPress={() => navigation.navigate('MusicPlayer')}
        >
          <Cover
            title={song.title}
            seed={song.id}
            kind="MUSIC"
            width={44}
            height={44}
            radius={13}
            uri={coverUri}
          />
          <View style={styles.info}>
            <Text style={styles.title} numberOfLines={1}>
              {song.title}
            </Text>
            <Text style={styles.artist} numberOfLines={1}>
              {remoteTrack
                ? [
                    song.artist,
                    remoteTrack.local
                      ? '本地文件'
                      : friendlySourceName(remoteTrack.pluginName),
                  ]
                    .filter(Boolean)
                    .join(' · ')
                : song.artist}
            </Text>
          </View>
        </Pressable>

        {/* 播放 / 暂停 */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={player.playing ? '暂停' : '播放'}
          hitSlop={6}
          onPress={togglePlay}
          style={({pressed}) => [
            styles.playBtn,
            pressed && styles.iconBtnPressed,
          ]}
        >
          {remoteLoading ? (
            <ActivityIndicator size="small" color={colors.brand} />
          ) : (
            <Icon
              name={player.playing ? 'pause' : 'play'}
              size={19}
              color={remoteError ? colors.danger : colors.brand}
            />
          )}
        </Pressable>

        {/* 关闭（仅隐藏迷你条，不停止播放） */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="关闭迷你播放器"
          hitSlop={6}
          onPress={() => setHidden(true)}
          style={({pressed}) => [
            styles.closeBtn,
            pressed && styles.iconBtnPressed,
          ]}
        >
          <Icon name="close" size={15} color={colors.muted2} />
        </Pressable>

        {/* 底部进度条 */}
        <View style={styles.progressTrack} pointerEvents="none">
          <View style={[styles.progressFill, {width: `${percent}%`}]} />
        </View>
      </View>
    </View>
  );
}

export default MiniPlayer;

const styles = StyleSheet.create({
  anchor: {
    position: 'absolute',
    left: 10,
    right: 10,
  },
  card: {
    height: layout.miniPlayerHeight,
    borderRadius: 19,
    backgroundColor: 'rgba(255,255,255,0.96)',
    borderWidth: 1,
    borderColor: colors.line,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 7,
    paddingRight: 8,
    gap: 4,
    overflow: 'hidden',
    ...shadow.float,
  },
  main: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    height: '100%',
    paddingRight: 4,
  },
  mainPressed: {
    opacity: 0.85,
  },
  info: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    fontSize: fontSize.f14,
    fontWeight: '800',
    color: colors.ink,
  },
  artist: {
    marginTop: 2,
    fontSize: fontSize.f11,
    color: colors.muted,
  },
  playBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.brandSoft,
    flex: 0,
  },
  closeBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    flex: 0,
  },
  iconBtnPressed: {
    transform: [{scale: 0.88}],
    opacity: 0.7,
  },
  progressTrack: {
    position: 'absolute',
    left: 14,
    right: 14,
    bottom: 0,
    height: 2.5,
    borderRadius: 2,
    backgroundColor: colors.lineSoft,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 2,
    backgroundColor: colors.brand,
  },
});
