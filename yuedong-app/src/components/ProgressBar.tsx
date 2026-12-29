/**
 * ProgressBar —— 进度条（下载 / 继续观看 / 历史共用）。
 * value 为 0-100；tone 默认 brand（下载渐变由 Download 行自行处理）。
 */
import React from 'react';
import {View, StyleSheet} from 'react-native';
import type {StyleProp, ViewStyle} from 'react-native';
import {colors} from '@/theme';

export interface ProgressBarProps {
  value: number;
  tone?: 'brand' | 'music' | 'book' | 'film' | 'live';
  /** 轨道高度，默认 4 */
  height?: number;
  style?: StyleProp<ViewStyle>;
  trackColor?: string;
}

const TONE_COLOR: Record<NonNullable<ProgressBarProps['tone']>, string> = {
  brand: colors.brand,
  music: colors.music,
  book: colors.book,
  film: colors.film,
  live: colors.live,
};

export function ProgressBar({
  value,
  tone = 'brand',
  height = 4,
  style,
  trackColor = colors.surface3,
}: ProgressBarProps): React.ReactElement {
  const clamped = Math.max(0, Math.min(100, value || 0));
  return (
    <View
      style={[
        styles.track,
        {height, borderRadius: height / 2, backgroundColor: trackColor},
        style,
      ]}
    >
      <View
        style={{
          width: `${clamped}%`,
          height: '100%',
          borderRadius: height / 2,
          backgroundColor: TONE_COLOR[tone],
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    width: '100%',
    overflow: 'hidden',
  },
});

export default ProgressBar;
