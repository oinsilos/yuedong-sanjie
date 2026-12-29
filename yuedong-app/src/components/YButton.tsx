/**
 * YButton —— 胶囊按钮，还原 main.css .btn / .btn-primary / .btn-ghost / .btn-sm。
 * primary：brand 底白字 + 品牌投影；ghost：surface 底 + line 描边 + ink 文字。
 */
import React from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type {StyleProp, ViewStyle, TextStyle} from 'react-native';
import {colors, radius, shadow, fontSize} from '@/theme';
import {Icon} from './Icon';
import type {IconName} from './Icon';

export interface YButtonProps {
  title?: string;
  icon?: IconName;
  variant?: 'primary' | 'ghost';
  size?: 'md' | 'sm';
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
  disabled?: boolean;
  /** 完全自定义内容（传 children 时优先于 title/icon 排版） */
  children?: React.ReactNode;
  /** 主按钮色调，默认朱红；可传 music/film/book 等语义色 */
  tone?: 'brand' | 'music' | 'film' | 'book';
}

const TONE_BG: Record<NonNullable<YButtonProps['tone']>, string> = {
  brand: colors.brand,
  music: colors.music,
  film: colors.film,
  book: colors.book,
};

export function YButton({
  title,
  icon,
  variant = 'primary',
  size = 'md',
  onPress,
  style,
  textStyle,
  disabled = false,
  children,
  tone = 'brand',
}: YButtonProps): React.ReactElement {
  const isSm = size === 'sm';
  const isPrimary = variant === 'primary';
  const bg = TONE_BG[tone];

  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({pressed}) => [
        styles.base,
        isSm ? styles.sm : styles.md,
        isPrimary
          ? {backgroundColor: bg, ...shadow.brand}
          : styles.ghost,
        disabled ? styles.disabled : null,
        pressed && !disabled ? styles.pressed : null,
        style,
      ]}
    >
      {children ?? (
        <View style={styles.content}>
          {icon ? (
            <Icon
              name={icon}
              size={isSm ? 15 : 18}
              color={isPrimary ? colors.brandInk : colors.ink}
            />
          ) : null}
          {title ? (
            <Text
              numberOfLines={1}
              style={[
                styles.text,
                isSm ? styles.textSm : styles.textMd,
                isPrimary ? styles.textPrimary : styles.textGhost,
                textStyle,
              ]}
            >
              {title}
            </Text>
          ) : null}
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.pill,
    paddingHorizontal: 19,
  },
  md: {
    height: 42,
    gap: 7,
  },
  sm: {
    height: 34,
    paddingHorizontal: 14,
    gap: 6,
  },
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
  },
  primary: {
    backgroundColor: colors.brand,
  },
  ghost: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
  },
  text: {
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  textMd: {
    fontSize: fontSize.f14,
  },
  textSm: {
    fontSize: fontSize.f12,
  },
  textPrimary: {
    color: colors.brandInk,
  },
  textGhost: {
    color: colors.ink,
  },
  pressed: {
    transform: [{scale: 0.95}],
    opacity: 0.92,
  },
  disabled: {
    opacity: 0.45,
  },
});

export default YButton;
