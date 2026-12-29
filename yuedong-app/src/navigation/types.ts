/**
 * 导航类型统一从全局契约 re-export，屏幕代理也可直接：
 *   import type {RootStackParamList, MainTabParamList} from '@/navigation/types';
 */
export type {
  TabKey,
  MainTabParamList,
  RootStackParamList,
} from '@/types';
