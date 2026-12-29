/**
 * RootNavigator —— 根 Stack 导航契约。
 *
 * 首屏 Main（底部 Tab），其余 10 个覆盖屏由覆盖层代理创建，必须 default export，
 * 路径与名称严格如下（参数类型见 @/types 的 RootStackParamList）：
 *
 *   SearchScreen         @/screens/overlay/SearchScreen
 *   VodDetailScreen      @/screens/overlay/VodDetailScreen      参数 {idx: string|number}
 *   VodPlayerScreen      @/screens/overlay/VodPlayerScreen      参数 {title; cover?; isLive?}
 *   MusicPlayerScreen    @/screens/overlay/MusicPlayerScreen    参数 undefined
 *   ReaderScreen         @/screens/overlay/ReaderScreen        参数 {idx: number}
 *   LiveScreen           @/screens/overlay/LiveScreen
 *   PlaylistsScreen      @/screens/overlay/PlaylistsScreen      参数 {tab?: 'mine'|'square'}
 *   PlaylistDetailScreen @/screens/overlay/PlaylistDetailScreen 参数 {id: string}
 *   DownloadsScreen      @/screens/overlay/DownloadsScreen     参数 {tab?: 'ing'|'done'|'set'}
 *   HistoryScreen        @/screens/overlay/HistoryScreen        参数 {tab?: 'all'|'vod'|'music'|'book'}
 *   AboutScreen          @/screens/overlay/AboutScreen          参数 undefined
 *
 * Web 原型的覆盖层是底部上滑全屏；RN 端统一使用 card，进入动效由各屏内部处理。
 */
import React from 'react';
import {NavigationContainer, DefaultTheme} from '@react-navigation/native';
import {createNativeStackNavigator} from '@react-navigation/native-stack';
import {colors} from '@/theme';
import type {RootStackParamList} from '@/types';
import MainTabs from './MainTabs';

import SearchScreen from '@/screens/overlay/SearchScreen';
import VodDetailScreen from '@/screens/overlay/VodDetailScreen';
import VodPlayerScreen from '@/screens/overlay/VodPlayerScreen';
import MusicPlayerScreen from '@/screens/overlay/MusicPlayerScreen';
import ReaderScreen from '@/screens/overlay/ReaderScreen';
import LiveScreen from '@/screens/overlay/LiveScreen';
import PlaylistsScreen from '@/screens/overlay/PlaylistsScreen';
import PlaylistDetailScreen from '@/screens/overlay/PlaylistDetailScreen';
import DownloadsScreen from '@/screens/overlay/DownloadsScreen';
import HistoryScreen from '@/screens/overlay/HistoryScreen';
import AboutScreen from '@/screens/overlay/AboutScreen';

const Stack = createNativeStackNavigator<RootStackParamList>();

const navigationTheme = {
  ...DefaultTheme,
  colors: {
    ...DefaultTheme.colors,
    primary: colors.brand,
    background: colors.bg,
    card: colors.surface,
    text: colors.ink,
    border: colors.line,
    notification: colors.brand,
  },
};

export default function RootNavigator(): React.ReactElement {
  return (
    <NavigationContainer theme={navigationTheme}>
      <Stack.Navigator
        initialRouteName="Main"
        screenOptions={{
          headerShown: false,
          contentStyle: {backgroundColor: colors.bg},
          animation: 'slide_from_bottom',
        }}
      >
        <Stack.Screen name="Main" component={MainTabs} />
        <Stack.Screen name="Search" component={SearchScreen} />
        <Stack.Screen name="VodDetail" component={VodDetailScreen} />
        <Stack.Screen name="VodPlayer" component={VodPlayerScreen} />
        <Stack.Screen name="MusicPlayer" component={MusicPlayerScreen} />
        <Stack.Screen name="Reader" component={ReaderScreen} />
        <Stack.Screen name="Live" component={LiveScreen} />
        <Stack.Screen name="Playlists" component={PlaylistsScreen} />
        <Stack.Screen name="PlaylistDetail" component={PlaylistDetailScreen} />
        <Stack.Screen name="Downloads" component={DownloadsScreen} />
        <Stack.Screen name="History" component={HistoryScreen} />
        <Stack.Screen name="About" component={AboutScreen} />
      </Stack.Navigator>
    </NavigationContainer>
  );
}
