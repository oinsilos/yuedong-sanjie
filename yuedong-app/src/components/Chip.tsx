/**
 * Chip —— 筛选胶囊，还原 main.css .chip 与浅色补丁（激活态统一 brand）。
 * tone 仅在 active 时生效，默认 brand；可用于 film/book 域强调。
 */
import React from 'react';
import {Pressable, StyleSheet, Text} from 'react-native';
import type {StyleProp, ViewStyle, TextStyle} from 'react-native';
import {colors, radius, fontSize} from '@/theme';
import {Icon} from './Icon';
import type {IconName} from './Icon';

export interface ChipProps {
  label: string;
  active?: boolean;
  tone?: 'brand' | 'film' | 'book';
  icon?: IconName;
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
}

const ACTIVE_BG: Record<NonNullable<ChipProps['tone']>, string> = {
  brand: colors.brand,
  film: colors.film,
  book: colors.book,
};

export function Chip({
  label,
  active = false,
  tone = 'brand',
  icon,
  onPress,
  style,
  textStyle,
}: ChipProps): React.ReactElement {
  const activeBg = ACTIVE_BG[tone];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{selected: active}}
      onPress={onPress}
      style={({pressed}) => [
        styles.chip,
        active
          ? {backgroundColor: activeBg, borderColor: activeBg}
          : styles.inactive,
        pressed ? styles.pressed : null,
        style,
      ]}
    >
      {icon ? (
        <Icon
          name={icon}
          size={14}
          color={active ? colors.brandInk : colors.muted}
        />
      ) : null}
      <Text
        numberOfLines={1}
        style={[
          styles.label,
          active ? styles.labelActive : styles.labelInactive,
          textStyle,
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: {
    height: 33,
    paddingHorizontal: 15,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderRadius: radius.pill,
    borderWidth: 1,
  },
  inactive: {
    backgroundColor: colors.surface,
    borderColor: colors.line,
  },
  label: {
    fontSize: fontSize.f12,
    fontWeight: '700',
  },
  labelActive: {
    color: colors.brandInk,
  },
  labelInactive: {
    color: colors.muted,
  },
  pressed: {
    transform: [{scale: 0.94}],
  },
});

export default Chip;
