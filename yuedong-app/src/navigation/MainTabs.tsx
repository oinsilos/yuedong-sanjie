/**
 * MainTabs —— 5 个主 Tab。
 *
 * 契约：以下 5 个屏幕文件由主 Tab 代理创建，必须 default export：
 *   @/screens/main/HomeScreen
 *   @/screens/main/VodScreen
 *   @/screens/main/MusicScreen
 *   @/screens/main/BookScreen
 *   @/screens/main/MeScreen
 *
 * 此刻文件可能尚不存在（其他代理并行开发），tsc 会在屏幕就位后通过。
 */
import React from 'react';
import {createBottomTabNavigator} from '@react-navigation/bottom-tabs';
import type {MainTabParamList} from '@/types';
import {CustomTabBar} from './CustomTabBar';
import {MiniPlayer} from '@/screens/main/MiniPlayer';

import HomeScreen from '@/screens/main/HomeScreen';
import VodScreen from '@/screens/main/VodScreen';
import MusicScreen from '@/screens/main/MusicScreen';
import BookScreen from '@/screens/main/BookScreen';
import MeScreen from '@/screens/main/MeScreen';

const Tab = createBottomTabNavigator<MainTabParamList>();

export default function MainTabs(): React.ReactElement {
  return (
    <Tab.Navigator
      tabBar={props => (
        <>
          <CustomTabBar {...props} />
          {/* 全局迷你播放器：内部自管 absolute 定位（Tab 栏上方） */}
          <MiniPlayer />
        </>
      )}
      screenOptions={{
        headerShown: false,
        lazy: true,
      }}
    >
      <Tab.Screen name="home" component={HomeScreen} />
      <Tab.Screen name="vod" component={VodScreen} />
      <Tab.Screen name="music" component={MusicScreen} />
      <Tab.Screen name="book" component={BookScreen} />
      <Tab.Screen name="me" component={MeScreen} />
    </Tab.Navigator>
  );
}
