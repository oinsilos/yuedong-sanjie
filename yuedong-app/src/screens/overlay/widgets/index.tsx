/**
 * 悦动三界 · 覆盖屏共享小组件（仅 overlay 屏幕使用）
 *
 * - CircleButton：圆形图标钮（浅色纸面 / 深色媒体玻璃两种形态）
 * - PillTabs：分段胶囊（下载中心 / 歌单中心 / 历史共用）
 * - MiniEq：播放中三段均衡器小动画（直播行）
 */
import React, {useEffect} from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import type {StyleProp, ViewStyle} from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import {colors, fontSize, radius} from '@/theme';
import {Icon} from '@/components';
import type {IconName} from '@/components';

/* ------------------------------ CircleButton ------------------------------ */

export interface CircleButtonProps {
  icon: IconName;
  size?: number;
  iconSize?: number;
  onPress?: () => void;
  /** paper=浅色页面白圆钮；glass=压在封面/视频上的深色玻璃钮 */
  variant?: 'paper' | 'glass';
  iconColor?: string;
  style?: StyleProp<ViewStyle>;
  disabled?: boolean;
  accessibilityLabel?: string;
}

export function CircleButton({
  icon,
  size = 40,
  iconSize,
  onPress,
  variant = 'paper',
  iconColor,
  style,
  disabled = false,
  accessibilityLabel,
}: CircleButtonProps): React.ReactElement {
  const isGlass = variant === 'glass';
  const radiusSize = size / 2;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      disabled={disabled}
      onPress={onPress}
      hitSlop={6}
      style={({pressed}) => [
        styles.circle,
        {
          width: size,
          height: size,
          borderRadius: radiusSize,
          backgroundColor: isGlass ? 'rgba(8,10,8,0.34)' : colors.surface,
          borderColor: isGlass ? 'rgba(255,255,255,0.28)' : colors.line,
        },
        pressed && !disabled ? styles.circlePressed : null,
        disabled ? styles.circleDisabled : null,
        style,
      ]}
    >
      <Icon
        name={icon}
        size={iconSize ?? Math.round(size * 0.48)}
        color={iconColor ?? (isGlass ? '#FFFFFF' : colors.ink2)}
      />
    </Pressable>
  );
}

/* ------------------------------ PillTabs ------------------------------ */

export interface PillTabOption<T extends string> {
  key: T;
  label: string;
  count?: number;
}

export interface PillTabsProps<T extends string> {
  options: Array<PillTabOption<T>>;
  value: T;
  onChange: (key: T) => void;
  style?: StyleProp<ViewStyle>;
}

export function PillTabs<T extends string>({
  options,
  value,
  onChange,
  style,
}: PillTabsProps<T>): React.ReactElement {
  return (
    <View style={[styles.tabsRow, style]}>
      {options.map(opt => {
        const active = opt.key === value;
        return (
          <Pressable
            key={opt.key}
            accessibilityRole="button"
            accessibilityState={{selected: active}}
            onPress={() => onChange(opt.key)}
            style={({pressed}) => [
              styles.tab,
              active ? styles.tabActive : styles.tabInactive,
              pressed ? styles.tabPressed : null,
            ]}
          >
            <Text style={[styles.tabText, active ? styles.tabTextActive : styles.tabTextInactive]}>
              {opt.label}
            </Text>
            {opt.count != null ? (
              <Text
                style={[
                  styles.tabCount,
                  active ? styles.tabCountActive : styles.tabCountInactive,
                ]}
              >
                {opt.count}
              </Text>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

/* ------------------------------ MiniEq ------------------------------ */

function EqBar({delay, active, color}: {delay: number; active: boolean; color: string}): React.ReactElement {
  const height = useSharedValue(4);
  useEffect(() => {
    height.value = active
      ? withDelay(delay, withRepeat(withTiming(13, {duration: 430}), -1, true))
      : withTiming(4, {duration: 180});
  }, [active, delay, height]);
  const barStyle = useAnimatedStyle(() => ({height: height.value}));
  return <Animated.View style={[styles.eqBar, barStyle, {backgroundColor: color}]} />;
}

export function MiniEq({
  active = true,
  color = colors.brand,
}: {
  active?: boolean;
  color?: string;
}): React.ReactElement {
  return (
    <View style={styles.eqWrap}>
      <EqBar delay={0} active={active} color={color} />
      <EqBar delay={150} active={active} color={color} />
      <EqBar delay={300} active={active} color={color} />
    </View>
  );
}

/* ------------------------------ styles ------------------------------ */

const styles = StyleSheet.create({
  circle: {
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    flex: 0,
  },
  circlePressed: {
    transform: [{scale: 0.92}],
    opacity: 0.88,
  },
  circleDisabled: {
    opacity: 0.45,
  },
  tabsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 9,
  },
  tab: {
    height: 37,
    paddingHorizontal: 17,
    borderRadius: radius.pill,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderWidth: 1,
  },
  tabActive: {
    backgroundColor: colors.brand,
    borderColor: colors.brand,
    shadowColor: colors.brand,
    shadowOpacity: 0.28,
    shadowRadius: 10,
    shadowOffset: {width: 0, height: 7},
    elevation: 5,
  },
  tabInactive: {
    backgroundColor: colors.surface,
    borderColor: colors.line,
  },
  tabPressed: {
    transform: [{scale: 0.95}],
  },
  tabText: {
    fontSize: fontSize.f13,
    fontWeight: '800',
    letterSpacing: 0.3,
  },
  tabTextActive: {
    color: colors.brandInk,
  },
  tabTextInactive: {
    color: colors.muted,
  },
  tabCount: {
    fontSize: fontSize.f11,
    fontWeight: '700',
  },
  tabCountActive: {
    color: 'rgba(255,255,255,0.82)',
  },
  tabCountInactive: {
    color: colors.muted2,
  },
  eqWrap: {
    height: 14,
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 2,
    justifyContent: 'center',
  },
  eqBar: {
    width: 3,
    borderRadius: 2,
  },
});

export default {CircleButton, PillTabs, MiniEq};
