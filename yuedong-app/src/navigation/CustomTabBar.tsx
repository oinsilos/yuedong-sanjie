/**
 * CustomTabBar —— 复刻 main.css 浅色补丁版 .tabbar / .tab / .tab-indicator：
 * 高 62 + 底部安全区；白色 0.9 毛玻璃底 + 顶部 1px 细线；
 * 5 个 Tab 统一激活色 brand #C93A22；图标 23；
 * 顶部 26×2.5 圆角指示条用 Reanimated spring 跟随选中 Tab 中心
 * （对应 Web moveIndicator：offsetLeft + width/2 - 13）。
 */
import React, {useEffect} from 'react';
import {View, Text, Pressable, StyleSheet, useWindowDimensions} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import type {BottomTabBarProps} from '@react-navigation/bottom-tabs';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withSpring,
} from 'react-native-reanimated';
// 注：Animated.View 用于指示条与图标，命名 hook 与默认导出均需保留
import {colors, layout, fontSize} from '@/theme';
import {Icon} from '@/components/Icon';
import type {IconName} from '@/components/Icon';
import type {TabKey} from '@/types';

interface TabVisual {
  key: TabKey;
  label: string;
  icon: IconName;
}

const TABS: TabVisual[] = [
  {key: 'home', label: '首页', icon: 'home'},
  {key: 'vod', label: '片库', icon: 'film'},
  {key: 'music', label: '听音', icon: 'note'},
  {key: 'book', label: '书斋', icon: 'book'},
  {key: 'me', label: '我的', icon: 'user'},
];

const INDICATOR_WIDTH = 26;

function TabIcon({
  focused,
  name,
}: {
  focused: boolean;
  name: IconName;
}): React.ReactElement {
  const scale = useSharedValue(focused ? 1.12 : 1);
  const translateY = useSharedValue(focused ? -1 : 0);

  useEffect(() => {
    scale.value = withSpring(focused ? 1.12 : 1, {
      stiffness: 380,
      damping: 22,
    });
    translateY.value = withSpring(focused ? -1 : 0, {
      stiffness: 380,
      damping: 22,
    });
  }, [focused, scale, translateY]);

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{translateY: translateY.value}, {scale: scale.value}],
  }));

  return (
    <Animated.View style={animatedStyle}>
      <Icon
        name={name}
        size={23}
        color={focused ? colors.brand : colors.muted}
      />
    </Animated.View>
  );
}

export function CustomTabBar({
  state,
  descriptors,
  navigation,
}: BottomTabBarProps): React.ReactElement {
  const insets = useSafeAreaInsets();
  const {width} = useWindowDimensions();
  const tabWidth = width / TABS.length;

  const indicatorX = useSharedValue(
    state.index * tabWidth + tabWidth / 2 - INDICATOR_WIDTH / 2,
  );

  useEffect(() => {
    indicatorX.value = withSpring(
      state.index * tabWidth + tabWidth / 2 - INDICATOR_WIDTH / 2,
      {stiffness: 320, damping: 28, mass: 0.9},
    );
  }, [state.index, tabWidth, indicatorX]);

  const indicatorStyle = useAnimatedStyle(() => ({
    transform: [{translateX: indicatorX.value}],
  }));

  return (
    <View
      style={[
        styles.bar,
        {
          height: layout.tabBarHeight + insets.bottom,
          paddingBottom: insets.bottom,
        },
      ]}
    >
      <Animated.View
        pointerEvents="none"
        style={[styles.indicator, indicatorStyle]}
      />
      {state.routes.map((route, index) => {
        const visual = TABS[index];
        if (!visual) return null;
        const focused = state.index === index;
        const {options} = descriptors[route.key];

        const onPress = () => {
          const event = navigation.emit({
            type: 'tabPress',
            target: route.key,
            canPreventDefault: true,
          });
          if (!focused && !event.defaultPrevented) {
            navigation.navigate(route.name);
          }
        };

        const onLongPress = () => {
          navigation.emit({type: 'tabLongPress', target: route.key});
        };

        return (
          <Pressable
            key={route.key}
            accessibilityRole="button"
            accessibilityState={focused ? {selected: true} : {}}
            accessibilityLabel={options.tabBarAccessibilityLabel ?? visual.label}
            testID={options.tabBarTestID}
            onPress={onPress}
            onLongPress={onLongPress}
            style={({pressed}) => [styles.tab, pressed && styles.tabPressed]}
          >
            <TabIcon focused={focused} name={visual.icon} />
            <Text
              style={[styles.label, focused ? styles.labelActive : styles.labelIdle]}
            >
              {visual.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    backgroundColor: 'rgba(255,255,255,0.92)',
    borderTopWidth: 1,
    borderTopColor: colors.line,
  },
  indicator: {
    position: 'absolute',
    top: 0,
    left: 0,
    width: INDICATOR_WIDTH,
    height: 2.5,
    borderBottomLeftRadius: 3,
    borderBottomRightRadius: 3,
    backgroundColor: colors.brand,
    shadowColor: colors.brand,
    shadowOpacity: 0.55,
    shadowRadius: 6,
    shadowOffset: {width: 0, height: 0},
    elevation: 3,
  },
  tab: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
  },
  tabPressed: {
    opacity: 0.75,
  },
  label: {
    fontSize: fontSize.f10,
    fontWeight: '700',
    letterSpacing: 0.6,
  },
  labelActive: {
    color: colors.ink,
  },
  labelIdle: {
    color: colors.muted,
  },
});

export default CustomTabBar;
