/**
 * PlaylistCard —— 歌单卡，还原 features.css .pl-card：
 * 默认宽 148（横轨）；方形封面 + 右上数量角标 + 右下 brand 悬浮播放钮，
 * 标题单行、owner · desc 单行。歌单广场双列网格传 style={{width:'100%'}}。
 */
import React from 'react';
import {View, Text, Pressable, StyleSheet} from 'react-native';
import type {StyleProp, ViewStyle} from 'react-native';
import {colors, radius, fontSize, shadow} from '@/theme';
import type {Playlist} from '@/types';
import {Cover} from './Cover';
import {Icon} from './Icon';

export interface PlaylistCardProps {
  playlist: Playlist;
  /** 实际展示数量（store.counts 覆盖后的计数）；不传用 playlist.count */
  count?: number;
  onPress?: (playlist: Playlist) => void;
  onPlay?: (playlist: Playlist) => void;
  style?: StyleProp<ViewStyle>;
}

export const PLAYLIST_CARD_WIDTH = 148;

export function PlaylistCard({
  playlist,
  count,
  onPress,
  onPlay,
  style,
}: PlaylistCardProps): React.ReactElement {
  const displayCount = count ?? playlist.count;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => onPress?.(playlist)}
      style={({pressed}) => [styles.card, style, pressed && styles.pressed]}
    >
      <View style={styles.coverWrap}>
        <Cover
          title={playlist.name}
          seed={playlist.id}
          kind={playlist.kind === 'DISC' ? 'DISC' : 'MUSIC'}
          width="100%"
          height="100%"
          radius={radius.m}
        />
        <View style={styles.countBadge} pointerEvents="none">
          <Icon name="note" size={10} color="#FFFFFF" />
          <Text style={styles.countText}>{displayCount}</Text>
        </View>
        {onPlay ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="播放全部"
            onPress={() => onPlay(playlist)}
            style={({pressed}) => [styles.playBtn, pressed && styles.playBtnPressed]}
          >
            <Icon name="play" size={16} color="#FFFFFF" />
          </Pressable>
        ) : null}
      </View>
      <Text style={styles.title} numberOfLines={1}>
        {playlist.name}
      </Text>
      <Text style={styles.desc} numberOfLines={1}>
        {`${playlist.owner ?? '悦动用户'}${playlist.desc ? ` · ${playlist.desc}` : ''}`}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    width: PLAYLIST_CARD_WIDTH,
    flex: 0,
  },
  pressed: {
    opacity: 0.94,
  },
  coverWrap: {
    width: '100%',
    aspectRatio: 1,
    borderRadius: radius.m,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface2,
  },
  countBadge: {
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
  countText: {
    color: '#FFFFFF',
    fontFamily: 'JetBrains Mono',
    fontSize: 9.5,
    fontWeight: '700',
  },
  playBtn: {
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
  playBtnPressed: {
    transform: [{scale: 0.9}],
  },
  title: {
    marginTop: 9,
    fontSize: fontSize.f13,
    fontWeight: '800',
    lineHeight: 18,
    color: colors.ink,
  },
  desc: {
    marginTop: 3,
    fontSize: 10.5,
    color: colors.muted,
  },
});

export default PlaylistCard;
