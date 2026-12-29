/**
 * SectionHeader —— 区块标题，还原 main.css .sec-head h2::before：
 * 左侧 4×17 圆角竖条（accent，默认 music 翡翠；影视传 film、书斋传 book）。
 */
import React from 'react';
import {View, Text, Pressable, StyleSheet} from 'react-native';
import type {StyleProp, ViewStyle} from 'react-native';
import {colors, fontSize} from '@/theme';
import {Icon} from './Icon';

export interface SectionHeaderProps {
  title: string;
  /** 竖条颜色；Web 端各区块按域传 var(--film)/var(--book)，默认 music */
  accent?: string;
  actionText?: string;
  onAction?: () => void;
  style?: StyleProp<ViewStyle>;
}

export function SectionHeader({
  title,
  accent = colors.music,
  actionText,
  onAction,
  style,
}: SectionHeaderProps): React.ReactElement {
  return (
    <View style={[styles.head, style]}>
      <View style={styles.titleRow}>
        <View style={[styles.bar, {backgroundColor: accent}]} />
        <Text style={styles.title} numberOfLines={1}>
          {title}
        </Text>
      </View>
      {actionText ? (
        <Pressable
          accessibilityRole="button"
          onPress={onAction}
          hitSlop={8}
          style={({pressed}) => [styles.action, pressed && styles.actionPressed]}
        >
          <Text style={styles.actionText} numberOfLines={1}>
            {actionText}
          </Text>
          <Icon name="chevronRight" size={14} color={colors.muted} />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 26,
    marginBottom: 13,
    marginHorizontal: 2,
    gap: 10,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 1,
  },
  bar: {
    width: 4,
    height: 17,
    borderRadius: 2,
  },
  title: {
    fontSize: fontSize.f19,
    fontWeight: '900',
    color: colors.ink,
    letterSpacing: 0.2,
    flexShrink: 1,
  },
  action: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    flexShrink: 0,
  },
  actionPressed: {
    opacity: 0.6,
  },
  actionText: {
    fontSize: fontSize.f12,
    color: colors.muted,
    fontWeight: '600',
  },
});

export default SectionHeader;
