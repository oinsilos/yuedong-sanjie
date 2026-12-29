/**
 * ToastHost + showToast —— 全局轻提示（还原 main.css .toast：顶部浮条、白卡、
 * 细边、float 阴影、左侧 17px 图标，2200ms 自动消失）。
 *
 * 用法：在 App 根部挂一次 <ToastHost />，任意位置调用 showToast('已加入下载')。
 * 单 Host 模式：整个 App 只允许挂载一个 ToastHost。
 */
import React, {useEffect, useState} from 'react';
import {View, Text, StyleSheet, Pressable} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withTiming,
  withSpring,
  Easing,
} from 'react-native-reanimated';
import {colors, shadow, fontSize, motion} from '@/theme';
import {Icon} from './Icon';
import type {IconName} from './Icon';

export type ToastTone =
  | 'default'
  | 'brand'
  | 'film'
  | 'book'
  | 'music'
  | 'live'
  | 'danger';

export interface ToastOptions {
  tone?: ToastTone;
  icon?: IconName;
  duration?: number;
}

interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
  icon: IconName;
  duration: number;
}

type ToastListener = (item: ToastItem) => void;
let listener: ToastListener | null = null;
let seq = 1;

const TONE_ICON: Record<ToastTone, string> = {
  default: colors.brand,
  brand: colors.brand,
  film: colors.film,
  book: colors.book,
  music: colors.music,
  live: colors.live,
  danger: colors.danger,
};

/** 命令式全局 Toast */
export function showToast(message: string, options?: ToastOptions | ToastTone): void {
  const opts: ToastOptions =
    typeof options === 'string' ? {tone: options} : options ?? {};
  const item: ToastItem = {
    id: seq++,
    message,
    tone: opts.tone ?? 'default',
    icon: opts.icon ?? 'check',
    duration: opts.duration ?? motion.toastDuration,
  };
  if (listener) {
    listener(item);
  }
}

function ToastBubble({
  item,
  onDone,
}: {
  item: ToastItem;
  onDone: (id: number) => void;
}): React.ReactElement {
  const opacity = useSharedValue(0);
  const translateY = useSharedValue(-10);

  useEffect(() => {
    opacity.value = withTiming(1, {duration: 200, easing: Easing.out(Easing.ease)});
    translateY.value = withSpring(0, {stiffness: 380, damping: 24});
    const timer = setTimeout(() => {
      opacity.value = withTiming(0, {duration: 260});
      translateY.value = withTiming(-8, {duration: 260});
      setTimeout(() => onDone(item.id), 280);
    }, item.duration);
    return () => clearTimeout(timer);
  }, [item, opacity, translateY, onDone]);

  const animatedStyle = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{translateY: translateY.value}],
  }));

  const iconColor = TONE_ICON[item.tone];

  return (
    <Animated.View style={[styles.bubble, animatedStyle]}>
      <Icon name={item.icon} size={17} color={iconColor} />
      <Text style={styles.message} numberOfLines={3}>
        {item.message}
      </Text>
    </Animated.View>
  );
}

export function ToastHost(): React.ReactElement {
  const insets = useSafeAreaInsets();
  const [items, setItems] = useState<ToastItem[]>([]);

  useEffect(() => {
    listener = item => {
      setItems(prev => [...prev.slice(-2), item]);
    };
    return () => {
      listener = null;
    };
  }, []);

  const handleDone = React.useCallback((id: number) => {
    setItems(prev => prev.filter(i => i.id !== id));
  }, []);

  return (
    <View
      pointerEvents="box-none"
      style={[styles.host, {top: insets.top + 10}]}
    >
      {items.map(item => (
        <Pressable key={item.id} pointerEvents="none">
          <ToastBubble item={item} onDone={handleDone} />
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  host: {
    position: 'absolute',
    left: 0,
    right: 0,
    zIndex: 999,
    alignItems: 'center',
    gap: 9,
    paddingHorizontal: 30,
  },
  bubble: {
    maxWidth: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingVertical: 11,
    paddingHorizontal: 15,
    borderRadius: 16,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    ...shadow.float,
  },
  message: {
    flexShrink: 1,
    fontSize: fontSize.f13,
    fontWeight: '700',
    color: colors.ink,
    lineHeight: 18,
  },
});

export default ToastHost;
