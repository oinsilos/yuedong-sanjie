/**
 * Avatar —— 「悦」渐变方块，还原 main.css .me-avatar：
 * 62×62 / 圆角 20 / 翡翠渐变 / 白色 Syne 风「悦」字 + 绿色投影。
 */
import React from 'react';
import {Text, StyleSheet} from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import {colors} from '@/theme';

export interface AvatarProps {
  size?: number;
  char?: string;
  radius?: number;
}

export function Avatar({
  size = 62,
  char = '悦',
  radius = 20,
}: AvatarProps): React.ReactElement {
  return (
    <LinearGradient
      colors={[colors.music, '#087A36']}
      start={{x: 0.2, y: 0}}
      end={{x: 0.85, y: 1}}
      style={[
        styles.avatar,
        {
          width: size,
          height: size,
          borderRadius: radius,
          shadowRadius: size * 0.45,
        },
      ]}
    >
      <Text
        style={[
          styles.char,
          {fontSize: Math.round(size * 0.42), lineHeight: Math.round(size * 0.5)},
        ]}
      >
        {char}
      </Text>
    </LinearGradient>
  );
}

const styles = StyleSheet.create({
  avatar: {
    alignItems: 'center',
    justifyContent: 'center',
    flex: 0,
    shadowColor: 'rgba(10,228,72,0.28)',
    shadowOpacity: 1,
    shadowOffset: {width: 0, height: 12},
    elevation: 8,
  },
  char: {
    color: colors.musicInk,
    fontWeight: '800',
    includeFontPadding: false,
  },
});

export default Avatar;
