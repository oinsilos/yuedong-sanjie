/**
 * PosterCard —— 影视横卡，还原 .poster-card：固定宽 118，封面 3:4.2，
 * 左上 tag 角标 + 标题（单行省略）+ 副标题。点击整卡 onPress。
 * 父容器为网格时可传 style={{width:'100%'}} 覆盖固定宽度。
 */
import React from 'react';
import {View, Text, Pressable, StyleSheet} from 'react-native';
import type {StyleProp, ViewStyle} from 'react-native';
import {colors, radius, fontSize} from '@/theme';
import type {VodItem} from '@/types';
import {Cover} from './Cover';
import {Tag} from './Tag';
import {Icon} from './Icon';

export interface PosterCardProps {
  item: VodItem;
  onPress?: (item: VodItem) => void;
  style?: StyleProp<ViewStyle>;
  /** 是否显示右下角播放小钮（默认仅展示，点击整卡进入详情） */
  showPlayHint?: boolean;
}

export const POSTER_CARD_WIDTH = 118;

export function PosterCard({
  item,
  onPress,
  style,
  showPlayHint = false,
}: PosterCardProps): React.ReactElement {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => onPress?.(item)}
      style={({pressed}) => [styles.card, style, pressed && styles.pressed]}
    >
      <View style={styles.coverWrap}>
        <Cover
          title={item.title}
          seed={item.idx != null ? String(item.idx) : item.title}
          kind="FILM"
          width="100%"
          height="100%"
          radius={radius.m}
        />
        {item.tag ? (
          <View style={styles.tagWrap} pointerEvents="none">
            <Tag label={item.tag} variant="media" />
          </View>
        ) : null}
        {showPlayHint ? (
          <View style={styles.playHint} pointerEvents="none">
            <Icon name="play" size={15} color="#FFFFFF" />
          </View>
        ) : null}
      </View>
      <Text style={styles.title} numberOfLines={1}>
        {item.title}
      </Text>
      {item.sub ? (
        <Text style={styles.sub} numberOfLines={1}>
          {item.sub}
        </Text>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    width: POSTER_CARD_WIDTH,
    flex: 0,
  },
  pressed: {
    opacity: 0.92,
  },
  coverWrap: {
    width: '100%',
    aspectRatio: 3 / 4.2,
    borderRadius: radius.m,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface2,
  },
  tagWrap: {
    position: 'absolute',
    top: 7,
    left: 7,
  },
  playHint: {
    position: 'absolute',
    right: 7,
    bottom: 7,
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(5,7,6,0.62)',
    borderWidth: 1,
    borderColor: 'rgba(242,244,239,0.25)',
  },
  title: {
    marginTop: 8,
    fontSize: fontSize.f13,
    fontWeight: '700',
    lineHeight: 18,
    color: colors.ink,
  },
  sub: {
    marginTop: 2,
    fontSize: 10.5,
    color: colors.muted,
  },
});

export default PosterCard;
