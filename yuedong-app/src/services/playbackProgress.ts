/**
 * playbackProgress —— 播放进度的轻量外部 Store
 *
 * 背景：远程音乐由全局 react-native-video 每 500ms 回调 onProgress，
 * 若直接 dispatch 进 AppStore，会让整个 useAppStore 树每秒重渲染 2 次
 * （片库/书斋/首页等并不需要进度）。这里把高频进度独立成极小的订阅源，
 * 只有真正展示进度的组件（全屏播放器进度行、MiniPlayer 细进度条、
 * 听音页正在播放卡）通过 usePlaybackProgress() 订阅，局部刷新。
 *
 * 切歌 / 暂停 / seek 等低频状态仍走 AppStore；本 Store 只承载时间轴高频值。
 */
import {useSyncExternalStore} from 'react';

export interface PlaybackProgressSnapshot {
  /** 当前播放时间（秒） */
  current: number;
  /** 总时长（秒，未知为 0） */
  duration: number;
}

const INITIAL: PlaybackProgressSnapshot = {current: 0, duration: 0};

let snapshot: PlaybackProgressSnapshot = INITIAL;
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach(listener => {
    try {
      listener();
    } catch {
      // 单个订阅者异常不影响其他组件
    }
  });
}

export const playbackProgress = {
  getSnapshot(): PlaybackProgressSnapshot {
    return snapshot;
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  /** 合并更新（仅变化字段）；值未变化时不通知 */
  set(patch: Partial<PlaybackProgressSnapshot>): void {
    const next: PlaybackProgressSnapshot = {
      current:
        typeof patch.current === 'number' && Number.isFinite(patch.current)
          ? patch.current
          : snapshot.current,
      duration:
        typeof patch.duration === 'number' && Number.isFinite(patch.duration)
          ? patch.duration
          : snapshot.duration,
    };
    if (next.current === snapshot.current && next.duration === snapshot.duration) {
      return;
    }
    snapshot = next;
    emit();
  },
  /** 切歌时归零（duration 可在 onLoad 后再写入） */
  reset(duration = 0): void {
    snapshot = {current: 0, duration};
    emit();
  },
};

/** 订阅高频播放进度（仅进度 UI 组件使用） */
export function usePlaybackProgress(): PlaybackProgressSnapshot {
  return useSyncExternalStore(
    playbackProgress.subscribe,
    playbackProgress.getSnapshot,
    playbackProgress.getSnapshot,
  );
}
