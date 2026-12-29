/**
 * 悦动三界 · 应用根部
 * 手势处理副作用已在 index.js 首行引入 'react-native-gesture-handler'。
 *
 * Provider 顺序：SafeArea → AppStore → 导航 → 全局 Toast（Toast 依赖 safe-area）。
 */
import React, {useEffect} from 'react';
import {StatusBar} from 'react-native';
import {SafeAreaProvider} from 'react-native-safe-area-context';
import {AppStoreProvider} from '@/store/AppStore';
import RootNavigator from '@/navigation/RootNavigator';
import {ToastHost} from '@/components/ToastHost';
import UpdateHost from '@/components/UpdateHost';
import {colors} from '@/theme';
import {bootstrapSources} from '@/services/remoteSources';
import {hydrateVodSources} from '@/services/vodApi';

/**
 * 冷启动引导：优先从本地持久化恢复源定义（不自动网络刷新清单），
 * 首次安装才拉取一次默认服务器清单并缓存；随后用已恢复的源 hydrate 影视源。
 * 任何失败都静默回退到 vodApi 内联兜底。
 */
function useBootstrapRemoteSources(): void {
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        await bootstrapSources();
        if (cancelled) return;
        // bootstrap 已恢复内存/持久化域缓存，hydrate 不会重复发起源定义请求
        await hydrateVodSources();
      } catch {
        // 启动恢复失败：静默保留内联兜底
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);
}

export default function App(): React.ReactElement {
  useBootstrapRemoteSources();

  return (
    <SafeAreaProvider>
      <StatusBar barStyle="dark-content" backgroundColor={colors.bg} />
      <AppStoreProvider>
        <RootNavigator />
        <ToastHost />
        <UpdateHost />
      </AppStoreProvider>
    </SafeAreaProvider>
  );
}
