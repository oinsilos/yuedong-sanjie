/**
 * ServerPill —— 「源已就绪」状态胶囊，还原 main.css .server-pill（浅色补丁）：
 * musicSoft 底 + music 26% 边 + music 文字 + 呼吸圆点。
 */
import React, {useEffect} from 'react';
import {View, Text, StyleSheet} from 'react-native';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import {colors, fontSize} from '@/theme';

export interface ServerPillProps {
  label?: string;
  /** 圆点/文字色调，默认 music；首页品牌行按原型使用 music */
  tone?: 'music' | 'brand' | 'live';
}

const TONE = {
  music: {fg: colors.music, bg: colors.musicSoft, border: 'rgba(12,138,95,0.26)'},
  brand: {fg: colors.brand, bg: colors.brandSoft, border: 'rgba(201,58,34,0.26)'},
  live: {fg: colors.live, bg: colors.liveSoft, border: 'rgba(12,116,144,0.26)'},
} as const;

export function ServerPill({
  label = '源已就绪',
  tone = 'music',
}: ServerPillProps): React.ReactElement {
  const t = TONE[tone];
  const pulse = useSharedValue(0);

  useEffect(() => {
    pulse.value = withRepeat(
      withSequence(
        withTiming(1, {duration: 1100}),
        withTiming(0, {duration: 1100}),
      ),
      -1,
      false,
    );
  }, [pulse]);

  const dotStyle = useAnimatedStyle(() => ({
    opacity: 1 - pulse.value * 0.45,
    transform: [{scale: 1 + pulse.value * 0.35}],
  }));

  return (
    <View style={[styles.pill, {backgroundColor: t.bg, borderColor: t.border}]}>
      <Animated.View style={[styles.dot, {backgroundColor: t.fg}, dotStyle]} />
      <Text style={[styles.label, {color: t.fg}]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    height: 32,
    paddingHorizontal: 12,
    borderRadius: 999,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    flex: 0,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  label: {
    fontSize: fontSize.f11,
    fontWeight: '700',
  },
});

export default ServerPill;
