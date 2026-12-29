/**
 * Switch —— 复刻 main.css .switch（46×28，圆点 22，位移 18）。
 * 浅色补丁激活态：brand 20% 底 + brand 45% 边 + brand 圆点（弹簧位移）。
 */
import React, {useEffect} from 'react';
import {Pressable, StyleSheet} from 'react-native';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import {colors} from '@/theme';

export interface SwitchProps {
  value: boolean;
  onValueChange: (next: boolean) => void;
  disabled?: boolean;
}

const WIDTH = 46;
const HEIGHT = 28;
const KNOB = 22;
const TRAVEL = WIDTH - KNOB - 4; // 18

export function Switch({
  value,
  onValueChange,
  disabled = false,
}: SwitchProps): React.ReactElement {
  const progress = useSharedValue(value ? 1 : 0);

  useEffect(() => {
    progress.value = withSpring(value ? 1 : 0, {
      stiffness: 420,
      damping: 30,
      mass: 0.9,
    });
  }, [value, progress]);

  const trackStyle = useAnimatedStyle(() => ({
    backgroundColor: value
      ? withTiming('rgba(201,58,34,0.20)', {duration: 200})
      : withTiming(colors.surface3, {duration: 200}),
    borderColor: value
      ? withTiming('rgba(201,58,34,0.45)', {duration: 200})
      : withTiming(colors.line, {duration: 200}),
  }));

  const knobStyle = useAnimatedStyle(() => ({
    transform: [{translateX: progress.value * TRAVEL}],
    backgroundColor: value
      ? withTiming(colors.brand, {duration: 200})
      : withTiming('#9AA39A', {duration: 200}),
  }));

  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityState={{checked: value, disabled}}
      disabled={disabled}
      onPress={() => onValueChange(!value)}
      hitSlop={6}
      style={disabled ? styles.disabled : null}
    >
      <Animated.View style={[styles.track, trackStyle]}>
        <Animated.View style={[styles.knob, knobStyle]} />
      </Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  track: {
    width: WIDTH,
    height: HEIGHT,
    borderRadius: 999,
    borderWidth: 1,
    justifyContent: 'center',
    paddingHorizontal: 2,
  },
  knob: {
    width: KNOB,
    height: KNOB,
    borderRadius: KNOB / 2,
    shadowColor: '#000',
    shadowOpacity: 0.18,
    shadowRadius: 3,
    shadowOffset: {width: 0, height: 2},
    elevation: 2,
  },
  disabled: {
    opacity: 0.45,
  },
});

export default Switch;
