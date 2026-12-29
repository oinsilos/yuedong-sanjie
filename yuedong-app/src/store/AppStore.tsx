/**
 * AppStore —— 全局状态（React Context + useReducer）
 *
 * 状态构成：
 * 1. player    播放队列 / 当前 index / 播放态 / 秒级进度，Provider 内 1s tick 自动切歌；初始空队列
 * 2. playlists 内置歌单元数据 + 用户自建 + 真实曲目映射 + 收藏，AsyncStorage 持久化
 * 3. downloads 初始为空（真实任务由 AsyncStorage 水合）+ 设置持久化；兼容旧模拟任务进度
 * 4. history   初始为空，仅由真实播放/阅读写入并持久化，支持 clearHistory
 *
 * 用法：
 *   const {player, playlists, playTrack, addDownload, ...} = useAppStore();
 */
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
} from 'react';
import type {ReactNode} from 'react';
import {StyleSheet} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Video from 'react-native-video';
import type {
  OnLoadData,
  OnProgressData,
  OnVideoErrorData,
} from 'react-native-video';
import type {
  DownloadKind,
  DownloadSettings,
  DownloadTask,
  HistoryItem,
  PlayerState,
  Playlist,
  PlaylistTrack,
  RemotePlaybackStatus,
  RemoteTrack,
  RemoteTrackSeed,
  UnifiedSong,
} from '@/types';
import {
  DEFAULT_DOWNLOAD_SETTINGS,
  MINE_IDS,
  PLAYLISTS,
  parseDuration,
} from '@/data/mock';
import {showToast} from '@/components/ToastHost';
import {
  DownloadCancelledError,
  allocateTaskId,
  audioExtFromUrl,
  buildFileName,
  cleanupAudioTempFiles,
  dedupeTaskIds,
  downloadAudioTask,
  downloadTextFile,
  fileExists,
  formatBytes,
  formatSpeed,
  getAudioPartBytes,
  loadDownloadTasks,
  nextTaskSeq,
  persistDownloadTasks,
  qualityLabel,
  resumeProgressPercent,
  safeFileName,
  sanitizeFileName,
  stripExt,
  utf8ByteLength,
} from '@/services/download/downloader';
import type {DownloadHandle} from '@/services/download/downloader';
import {
  deleteVodJobArtifacts,
  startVodDownload,
} from '@/services/download/vodDownloader';
import type {
  VodDownloadHandle,
  VodDownloadInput,
} from '@/services/download/vodDownloader';
import {getLyric, resolveUrl} from '@/services/musicHost/pluginStore';
import type {HostSongRef} from '@/services/musicHost/pluginStore';
// 高频播放进度独立 Store：远程 Video 每 500ms 的进度不再进 reducer/Context
import {playbackProgress} from '@/services/playbackProgress';

const PL_STORAGE_KEY = 'ydsj_playlists_v1';
const PL_TRACKS_STORAGE_KEY = 'ydsj_playlist_tracks_v1';
const DL_SETTINGS_KEY = 'ydsj_dl_settings_v1';
const HISTORY_STORAGE_KEY = 'ydsj_history_v1';
const HISTORY_MOCK_CLEARED_KEY = 'ydsj_history_mock_cleared_v1';

/**
 * 影视历史聚合 id：每部剧只保留一条「最新观看」。
 * 有真实 vodId 用 `vod:<vodId>`，否则退回 `vod:<剧名>`；
 * 兼容旧版本按每集写入的 id（水合/写入时统一归并）。
 */
function vodHistoryAggId(item: {
  id?: string;
  type: string;
  title: string;
  nav?: HistoryItem['nav'];
}): string {
  if (item.type !== 'vod') return item.id ?? `${item.type}:${item.title}`;
  const vodId = item.nav?.vodId;
  return `vod:${
    vodId !== undefined && vodId !== null && String(vodId) !== ''
      ? String(vodId)
      : item.title
  }`;
}

/** 旧版本把集名写进了剧名（如「明日乐园 第01集」），水合时剥掉尾部集段 */
const LEGACY_TITLE_EP_SUFFIX = /[\s·\-—:：|]*第\s*\d+\s*[集期][^]*$/;
function canonicalVodTitle(title: string): string {
  const cleaned = String(title ?? '').replace(LEGACY_TITLE_EP_SUFFIX, '').trim();
  return cleaned || String(title ?? '').trim();
}

/** 净化旧版副标题：剔除 gsm3u8/m3u8/URL 等内部 token，回收集名与进度 */
function normalizeLegacyVodSub(rawSub: unknown): {
  epName?: string;
  epIndex?: number;
  progress?: number;
} {
  if (typeof rawSub !== 'string' || !rawSub) return {};
  const parts = rawSub.split(/[·/|]/).map(s => s.trim()).filter(Boolean);
  let epName: string | undefined;
  let epIndex: number | undefined;
  let progress: number | undefined;
  for (const p of parts) {
    if (/^(gsm\w*|hnm\w*|m3u8|mp4|https?:|file:|ac=)/i.test(p)) continue;
    const epM = p.match(/^第\s*0*(\d+)\s*[集期]/);
    if (epM) {
      epIndex = Number(epM[1]) - 1;
      epName = p;
      continue;
    }
    const pctM = p.match(/看到\s*(\d{1,3})\s*%/) || p.match(/^(\d{1,3})\s*%$/);
    if (pctM) {
      progress = Math.min(100, Math.max(0, Number(pctM[1])));
    }
  }
  return {epName, epIndex, progress};
}

/** 影视历史统一展示副标题（与新版写入口径一致，幂等） */
function formatVodHistorySub(h: HistoryItem): string {
  const ep =
    h.epName ||
    (typeof h.epIndex === 'number' && h.epIndex >= 0
      ? `第${String(h.epIndex + 1).padStart(2, '0')}集`
      : '');
  const pct =
    typeof h.progress === 'number' && Number.isFinite(h.progress)
      ? Math.min(100, Math.max(0, h.progress))
      : undefined;
  if (pct !== undefined && pct >= 98) return [ep, '已看完'].filter(Boolean).join(' · ');
  if (pct !== undefined && pct > 0) {
    return [ep, `看到 ${Math.round(pct)}%`].filter(Boolean).join(' · ');
  }
  return ep || '继续观看';
}

/**
 * 水合历史归一化：
 * - 全部标记 real:true；
 * - 影视旧标题剥集名、旧副标题去内部 token 并回收 epName/progress；
 * - 影视旧「每集一条」按聚合 id 去重，同剧只留 ts/updatedAt 最新一条；
 * - 旧数据缺 updatedAt 时用 ts 补齐（不崩、不丢进度）。
 * 输入已通过基本字段校验。
 */
function normalizeHydratedHistory(list: HistoryItem[]): HistoryItem[] {
  const sorted = [...list].sort(
    (a, b) => (b.ts ?? b.updatedAt ?? 0) - (a.ts ?? a.updatedAt ?? 0),
  );
  const seen = new Set<string>();
  const out: HistoryItem[] = [];
  for (const raw0 of sorted) {
    let h: HistoryItem = {...raw0, real: true};
    if (h.type === 'vod') {
      const legacy = normalizeLegacyVodSub(h.sub);
      const cleanTitle = canonicalVodTitle(h.title);
      h = {
        ...h,
        title: cleanTitle,
        epName: h.epName ?? legacy.epName,
        epIndex: h.epIndex ?? legacy.epIndex,
        progress:
          typeof h.progress === 'number' && h.progress > 0
            ? h.progress
            : legacy.progress ?? h.progress,
        updatedAt: h.updatedAt ?? h.ts,
      };
      h = {...h, sub: formatVodHistorySub(h), id: vodHistoryAggId(h)};
    }
    if (seen.has(h.id)) continue;
    seen.add(h.id);
    out.push(h);
  }
  return out.slice(0, 100);
}

/* ============================== State ============================== */

interface StoreState {
  player: PlayerState;
  customPlaylists: Playlist[];
  /** playlistId -> 覆盖后的曲目数（加入歌单时累加） */
  counts: Record<string, number>;
  /** 歌单真实曲目：playlistId -> PlaylistTrack[] */
  playlistTracks: Record<string, PlaylistTrack[]>;
  /** 收藏的歌单 id */
  favs: string[];
  tasks: DownloadTask[];
  settings: DownloadSettings;
  /** 真实历史（新→旧）；初始为空，AsyncStorage 水合覆盖 */
  history: HistoryItem[];
  /** 旧版本 mock 初始历史是否已被清空（保留标记兼容持久化，新版不再注入 mock 种子） */
  historyMockCleared: boolean;
  /** AsyncStorage 水合是否完成（完成后才允许回写，避免覆盖本地数据） */
  hydrated: boolean;
  /** 远程插件音源当前播放曲目（null 表示 mock 播放模式） */
  remoteTrack: RemoteTrack | null;
  /** 远程音源加载状态 */
  remoteStatus: RemotePlaybackStatus;
  /** 远程音源错误信息 */
  remoteError: string | null;
  /** 远程音源重载计数（驱动 Video 重新挂载） */
  remoteReloadKey: number;
  /** 远程插件队列（来自搜索结果列表；切歌 / 队列弹层用） */
  remoteQueue: RemoteTrackSeed[];
  /** 当前远程队列下标 */
  remoteQueueIndex: number;
  /** 随机播放开关（本地队列与远程队列均生效） */
  shuffle: boolean;
  /** 单曲循环开关 */
  repeatOne: boolean;
}

const initialPlayer: PlayerState = {
  // 全新安装不预置 mock 队列：只有用户显式点歌 / 播放歌单后才有队列
  queue: [],
  index: -1,
  playing: false,
  current: 0,
  duration: 0,
};

const initialState: StoreState = {
  player: initialPlayer,
  customPlaylists: [],
  counts: {},
  playlistTracks: {},
  favs: [],
  // 下载中心初始必须为空态：不再注入「示例任务/模拟下载」；
  // 真实任务由 AsyncStorage 水合（HYDRATE.tasks）与下载流程写入。
  tasks: [],
  settings: DEFAULT_DOWNLOAD_SETTINGS,
  // 全新安装历史为空态；水合 effect 读取 AsyncStorage 后通过 HYDRATE 覆盖
  history: [],
  historyMockCleared: false,
  hydrated: false,
  remoteTrack: null,
  remoteStatus: 'idle',
  remoteError: null,
  remoteReloadKey: 0,
  remoteQueue: [],
  remoteQueueIndex: -1,
  shuffle: false,
  repeatOne: false,
};

/* ============================== Actions ============================== */

type Action =
  | {
      type: 'HYDRATE';
      payload: {
        counts?: Record<string, number>;
        favs?: string[];
        custom?: Playlist[];
        playlistTracks?: Record<string, PlaylistTrack[]>;
        settings?: Partial<DownloadSettings>;
        tasks?: DownloadTask[];
        history?: HistoryItem[];
        historyMockCleared?: boolean;
      };
    }
  | {type: 'PLAYER_PLAY_INDEX'; index: number; queue?: UnifiedSong[]}
  | {type: 'PLAYER_TOGGLE'}
  | {type: 'PLAYER_NEXT'}
  | {type: 'PLAYER_PREV'}
  | {type: 'PLAYER_TICK'}
  | {type: 'PLAYER_SEEK'; sec: number}
  | {type: 'PLAYER_STOP'}
  | {type: 'PLAYER_TOGGLE_SHUFFLE'}
  | {type: 'PLAYER_TOGGLE_REPEAT'}
  | {type: 'PL_CREATE'; playlist: Playlist}
  | {type: 'PL_ADD_TRACK'; id: string}
  | {type: 'PL_TRACK_ADD'; playlistId: string; track: PlaylistTrack}
  | {type: 'PL_TRACK_REMOVE'; playlistId: string; songId: string}
  | {type: 'PL_TOGGLE_FAV'; id: string}
  | {type: 'DL_ADD'; task: DownloadTask}
  | {type: 'DL_UPDATE'; id: string; patch: Partial<DownloadTask>}
  | {type: 'DL_PAUSE'; id: string}
  | {type: 'DL_RESUME'; id: string}
  | {type: 'DL_REMOVE'; id: string}
  | {type: 'DL_REPLACE_TASKS'; tasks: DownloadTask[]}
  | {type: 'DL_UPDATE_SETTINGS'; patch: Partial<DownloadSettings>}
  | {type: 'HISTORY_ADD'; item: HistoryItem}
  | {type: 'HISTORY_CLEAR'}
  | {
      type: 'REMOTE_PLAY';
      track: RemoteTrack;
      queue?: RemoteTrackSeed[];
      queueIndex?: number;
    }
  | {type: 'REMOTE_LOADING'}
  | {type: 'REMOTE_RETRY'; url?: string; headers?: Record<string, string>}
  | {type: 'REMOTE_LOADED'; duration: number}
  | {type: 'REMOTE_PROGRESS'; current: number}
  | {type: 'REMOTE_END'}
  | {type: 'REMOTE_ERROR'; message: string};

function resolveDuration(song: UnifiedSong | undefined): number {
  if (!song) return 0;
  return song.duration ?? parseDuration(song.durationText) ?? 0;
}

/** 随机取一个不同于当前的下标（队列 > 1 时保证换歌） */
function randomOtherIndex(length: number, current: number): number {
  if (length <= 1) return 0;
  let next = current;
  while (next === current) {
    next = Math.floor(Math.random() * length);
  }
  return next;
}

/** 计算切歌后的播放器状态（循环队列） */
function switchTrack(
  player: PlayerState,
  nextIndex: number,
  queue?: UnifiedSong[],
): PlayerState {
  const q = queue && queue.length > 0 ? queue : player.queue;
  if (q.length === 0) return player;
  const index = ((nextIndex % q.length) + q.length) % q.length;
  const song = q[index];
  return {
    queue: q,
    index,
    playing: true,
    current: 0,
    duration: resolveDuration(song),
  };
}

function reducer(state: StoreState, action: Action): StoreState {
  switch (action.type) {
    case 'HYDRATE': {
      const {
        counts,
        favs,
        custom,
        playlistTracks,
        settings,
        tasks,
        history,
        historyMockCleared,
      } = action.payload;
      // 历史只保留真实记录：持久化数据在水合前已归一化为 real:true，
      // 无持久化记录时即为空数组（不再拼接任何 mock 种子）
      const realHistory = history ?? state.history.filter(h => h.real);
      const mockCleared = historyMockCleared ?? state.historyMockCleared;
      return {
        ...state,
        counts: counts ?? state.counts,
        favs: favs ?? state.favs,
        customPlaylists: custom ?? state.customPlaylists,
        playlistTracks: playlistTracks ?? state.playlistTracks,
        settings: settings ? {...state.settings, ...settings} : state.settings,
        tasks: tasks ?? state.tasks,
        history: realHistory,
        historyMockCleared: mockCleared,
        hydrated: true,
      };
    }

    case 'PLAYER_PLAY_INDEX':
      return {
        ...state,
        player: switchTrack(state.player, action.index, action.queue),
        remoteTrack: null,
        remoteStatus: 'idle',
        remoteError: null,
        remoteQueue: [],
        remoteQueueIndex: -1,
      };

    case 'PLAYER_TOGGLE': {
      const p = state.player;
      // 远程插件音源：播放/暂停驱动全局 Video；出错态下点击播放等价于重试
      if (state.remoteTrack) {
        if (state.remoteStatus === 'error') {
          return {
            ...state,
            remoteStatus: 'loading',
            remoteError: null,
            remoteReloadKey: state.remoteReloadKey + 1,
            player: {...p, playing: true, current: 0},
          };
        }
        return {...state, player: {...p, playing: !p.playing}};
      }
      // 尚未选曲时，toggle 等价于从第 0 首开始播放
      if (p.index < 0 || p.queue.length === 0) {
        return {...state, player: switchTrack(p, 0)};
      }
      return {...state, player: {...p, playing: !p.playing}};
    }

    case 'PLAYER_NEXT': {
      if (state.remoteTrack) return state;
      const cur = state.player.index;
      const len = state.player.queue.length;
      const target =
        state.shuffle && len > 1 ? randomOtherIndex(len, cur) : cur + 1;
      return {
        ...state,
        player: switchTrack(state.player, target),
      };
    }

    case 'PLAYER_PREV': {
      if (state.remoteTrack) return state;
      const cur = state.player.index;
      const len = state.player.queue.length;
      const target =
        state.shuffle && len > 1 ? randomOtherIndex(len, cur) : cur - 1;
      return {
        ...state,
        player: switchTrack(state.player, target),
      };
    }

    case 'PLAYER_TICK': {
      const p = state.player;
      if (state.remoteTrack) return state;
      if (!p.playing || p.index < 0) return state;
      const nextSec = p.current + 1;
      if (p.duration > 0 && nextSec >= p.duration) {
        if (state.repeatOne) {
          // 单曲循环：回到开头继续播放
          return {...state, player: {...p, current: 0, playing: true}};
        }
        // 播完自动下一首（随机 / 循环队列）
        const len = p.queue.length;
        const target =
          state.shuffle && len > 1
            ? randomOtherIndex(len, p.index)
            : p.index + 1;
        return {
          ...state,
          player: switchTrack(p, target),
        };
      }
      return {...state, player: {...p, current: nextSec}};
    }

    case 'PLAYER_SEEK':
      return {
        ...state,
        player: {...state.player, current: Math.max(0, action.sec)},
      };

    case 'PLAYER_STOP':
      return {
        ...state,
        player: {...initialPlayer, queue: state.player.queue},
        remoteTrack: null,
        remoteStatus: 'idle',
        remoteError: null,
        remoteQueue: [],
        remoteQueueIndex: -1,
      };

    case 'PLAYER_TOGGLE_SHUFFLE':
      return {...state, shuffle: !state.shuffle};

    case 'PLAYER_TOGGLE_REPEAT':
      return {...state, repeatOne: !state.repeatOne};

    case 'PL_CREATE':
      return {
        ...state,
        customPlaylists: [...state.customPlaylists, action.playlist],
      };

    case 'PL_ADD_TRACK': {
      const base =
        state.counts[action.id] ??
        PLAYLISTS.find(p => p.id === action.id)?.count ??
        0;
      return {
        ...state,
        counts: {...state.counts, [action.id]: base + 1},
      };
    }

    case 'PL_TRACK_ADD': {
      const {playlistId, track} = action;
      const list = state.playlistTracks[playlistId] ?? [];
      if (list.some(t => t.song.id === track.song.id)) return state;
      const base =
        state.counts[playlistId] ??
        PLAYLISTS.find(p => p.id === playlistId)?.count ??
        state.customPlaylists.find(p => p.id === playlistId)?.count ??
        0;
      return {
        ...state,
        playlistTracks: {
          ...state.playlistTracks,
          [playlistId]: [...list, track],
        },
        counts: {...state.counts, [playlistId]: base + 1},
      };
    }

    case 'PL_TRACK_REMOVE': {
      const {playlistId, songId} = action;
      const list = state.playlistTracks[playlistId] ?? [];
      if (!list.some(t => t.song.id === songId)) return state;
      const base =
        state.counts[playlistId] ??
        PLAYLISTS.find(p => p.id === playlistId)?.count ??
        state.customPlaylists.find(p => p.id === playlistId)?.count ??
        0;
      return {
        ...state,
        playlistTracks: {
          ...state.playlistTracks,
          [playlistId]: list.filter(t => t.song.id !== songId),
        },
        counts: {...state.counts, [playlistId]: Math.max(0, base - 1)},
      };
    }

    case 'PL_TOGGLE_FAV': {
      const exists = state.favs.includes(action.id);
      return {
        ...state,
        favs: exists
          ? state.favs.filter(id => id !== action.id)
          : [...state.favs, action.id],
      };
    }

    case 'DL_ADD':
      return {...state, tasks: [action.task, ...state.tasks]};

    case 'DL_UPDATE':
      return {
        ...state,
        tasks: state.tasks.map(t =>
          t.id === action.id ? {...t, ...action.patch} : t,
        ),
      };

    case 'DL_PAUSE':
      return {
        ...state,
        tasks: state.tasks.map(t =>
          t.id === action.id
            ? {...t, status: 'pause', speed: '已暂停', queued: false}
            : t,
        ),
      };

    case 'DL_RESUME':
      return {
        ...state,
        tasks: state.tasks.map(t =>
          t.id === action.id
            ? {
                ...t,
                status: 'ing',
                speed: `${(0.6 + Math.random() * 2).toFixed(1)} MB/s`,
              }
            : t,
        ),
      };

    case 'DL_REMOVE':
      return {...state, tasks: state.tasks.filter(t => t.id !== action.id)};

    case 'DL_REPLACE_TASKS':
      return {...state, tasks: action.tasks};

    case 'DL_UPDATE_SETTINGS':
      return {...state, settings: {...state.settings, ...action.patch}};

    case 'HISTORY_ADD': {
      const real = state.history.filter(h => h.real);
      const nextReal = [
        action.item,
        ...real.filter(h => h.id !== action.item.id),
      ].slice(0, 100);
      // 新历史直接作为唯一数据源（mock 种子已移除）
      return {
        ...state,
        history: nextReal,
      };
    }

    case 'HISTORY_CLEAR':
      return {...state, history: [], historyMockCleared: true};

    case 'REMOTE_PLAY': {
      const song = action.track.song;
      return {
        ...state,
        remoteTrack: action.track,
        remoteStatus: 'loading',
        remoteError: null,
        remoteReloadKey: state.remoteReloadKey + 1,
        remoteQueue: action.queue ?? state.remoteQueue,
        remoteQueueIndex:
          action.queueIndex ??
          (action.queue ? (action.queueIndex ?? 0) : state.remoteQueueIndex),
        player: {
          queue: [song],
          index: 0,
          playing: true,
          current: 0,
          duration: song.duration ?? parseDuration(song.durationText) ?? 0,
        },
      };
    }

    case 'REMOTE_LOADING': {
      if (!state.remoteTrack) return state;
      // 切歌取链中：暂停当前音频，等待新链就绪后由 REMOTE_PLAY 接管
      return {
        ...state,
        remoteStatus: 'loading',
        remoteError: null,
        player: {...state.player, playing: false, current: 0},
      };
    }

    case 'REMOTE_RETRY': {
      if (!state.remoteTrack) return state;
      const nextTrack: RemoteTrack = {
        ...state.remoteTrack,
        ...(action.url ? {url: action.url} : {}),
        ...(action.headers ? {headers: action.headers} : {}),
      };
      return {
        ...state,
        remoteTrack: nextTrack,
        remoteStatus: 'loading',
        remoteError: null,
        remoteReloadKey: state.remoteReloadKey + 1,
        player: {...state.player, playing: true, current: 0},
      };
    }

    case 'REMOTE_LOADED': {
      if (!state.remoteTrack) return state;
      const duration =
        action.duration > 0 ? action.duration : state.player.duration;
      return {
        ...state,
        remoteStatus: 'ready',
        remoteError: null,
        player: {...state.player, duration, current: 0},
      };
    }

    case 'REMOTE_PROGRESS': {
      // 高频进度已改走 playbackProgress 独立 Store，正常播放不再 dispatch 本 action；
      // case 与 action 类型保留仅为兼容既有类型定义（避免联合类型收窄引发引用报错）
      if (!state.remoteTrack || state.remoteStatus === 'error') return state;
      return {
        ...state,
        player: {...state.player, current: action.current},
      };
    }

    case 'REMOTE_END': {
      if (!state.remoteTrack) return state;
      if (state.repeatOne) {
        // 单曲循环：保持播放态（Video repeat 原生循环；此处兼容 onEnd 触发）
        return {
          ...state,
          player: {...state.player, playing: true, current: 0},
        };
      }
      return {
        ...state,
        player: {
          ...state.player,
          playing: false,
          current: state.player.duration,
        },
      };
    }

    case 'REMOTE_ERROR': {
      if (!state.remoteTrack) return state;
      return {
        ...state,
        remoteStatus: 'error',
        remoteError: action.message,
        player: {...state.player, playing: false},
      };
    }

    default:
      return state;
  }
}

/* ============================== Context ============================== */

/** 音乐真实下载参数（来自当前播放的 remoteTrack 或歌单真实曲目） */
export interface MusicDownloadStream {
  url?: string;
  headers?: Record<string, string>;
  quality?: string;
  /** 歌词来源（pluginStore.getLyric 入参） */
  lyric?: {pluginId: string; raw: unknown};
  /** 远程种子：下载时按 settings.quality 重新取链，并写入任务供重试/离线播放复用 */
  seed?: RemoteTrackSeed;
}

/** 通用真实下载入参 */
export interface StartDownloadInput {
  kind: DownloadKind;
  title: string;
  artist?: string;
  url?: string;
  headers?: Record<string, string>;
  /** 文本内容（章节 / 歌词等，直接写 UTF-8 文件） */
  text?: string;
  /** 指定文件名（含扩展名）；缺省按命名规则推导 */
  fileName?: string;
  sub?: string;
  quality?: string;
  lyric?: {pluginId: string; raw: unknown};
  /** 远程种子（任务重试/离线播放/歌单复用） */
  seed?: RemoteTrackSeed;
}

export interface DownloadStartResult {
  taskId: string;
  /** 是否真实落盘（false 表示示例模拟任务） */
  real: boolean;
  fileName: string;
}

/** 单个真实任务的运行时状态 */
type JobState = 'queued' | 'running' | 'paused' | 'done' | 'error';

/** 单个真实任务的运行时句柄（不持久化） */
interface JobRuntime {
  kind: DownloadKind;
  title: string;
  sub?: string;
  fileName: string;
  baseName: string;
  url?: string;
  headers?: Record<string, string>;
  text?: string;
  lyric?: {pluginId: string; raw: unknown};
  seed?: RemoteTrackSeed;
  /** 重试/续传前先用 seed 按 settings.quality 重新取链 */
  preferResolve?: boolean;
  /** vod 任务源地址 */
  vodUrl?: string;
  state: JobState;
  /** 是否已派发过「排队中」状态补丁 */
  queuedMarked?: boolean;
  handle?: DownloadHandle;
  vodHandle?: VodDownloadHandle;
  cancel?: () => void;
  cancelled?: boolean;
  runId?: number;
}

export interface AppStoreValue extends StoreState {
  /** 内置 12 个 + 用户自建歌单 */
  playlists: Playlist[];
  /** 「我的歌单」默认 id（MINE_IDS） */
  mineIds: string[];
  /** 歌单展示数量（本地覆盖优先） */
  getPlaylistCount: (id: string) => number;
  /* player */
  playTrack: (index: number, queue?: UnifiedSong[]) => void;
  togglePlay: () => void;
  nextTrack: () => void;
  prevTrack: () => void;
  seek: (sec: number) => void;
  stopPlayer: () => void;
  playPlaylist: (id: string) => void;
  /* remote playback (MusicFree 插件音源) */
  remoteTrack: RemoteTrack | null;
  remoteStatus: RemotePlaybackStatus;
  remoteError: string | null;
  remoteReloadKey: number;
  /** 远程插件队列（搜索结果）与当前下标 */
  remoteQueue: RemoteTrackSeed[];
  remoteQueueIndex: number;
  playRemoteTrack: (
    track: RemoteTrack,
    queue?: RemoteTrackSeed[],
    queueIndex?: number,
  ) => void;
  /** 播放远程队列中第 index 首（取链后播放） */
  playRemoteSeedAt: (index: number) => Promise<void>;
  /** 远程队列下一首 / 上一首 */
  nextRemoteTrack: () => Promise<void>;
  prevRemoteTrack: () => Promise<void>;
  retryRemoteTrack: (url?: string, headers?: Record<string, string>) => void;
  /* 播放模式 */
  shuffle: boolean;
  repeatOne: boolean;
  toggleShuffle: () => void;
  toggleRepeat: () => void;
  /* playlists */
  createPlaylist: (name: string) => Playlist;
  addToPlaylist: (playlistId: string, songIndex?: number) => void;
  /** 歌单真实曲目（在线搜索/插件播放/已下载本地文件） */
  getPlaylistTracks: (playlistId: string) => PlaylistTrack[];
  /** 追加真实曲目（按 song.id 去重；歌单不存在返回 false） */
  addTrackToPlaylist: (playlistId: string, track: PlaylistTrack) => boolean;
  removeTrackFromPlaylist: (playlistId: string, songId: string) => void;
  /** 播放歌单真实曲目（远程种子取链 / 本地文件 / mock 回退） */
  playPlaylistTracks: (playlistId: string, startIndex?: number) => Promise<void>;
  toggleFav: (id: string) => void;
  /* downloads */
  addDownload: (
    songOrTitle: UnifiedSong | string,
    kind?: DownloadKind,
  ) => DownloadTask;
  /** 真实下载入口（音乐直链 / 章节文本 / 影视直链；无直链回退示例任务） */
  startDownload: (input: StartDownloadInput) => Promise<DownloadStartResult>;
  /** 影视 HLS 分片缓存下载（子代理 B 的 vodDownloader） */
  downloadVod: (input: VodDownloadInput) => Promise<void>;
  /** 全屏播放器「下载」：按 settings.quality 重新取链并真实下载音频（可选 .lrc） */
  downloadMusic: (
    song: UnifiedSong,
    stream?: MusicDownloadStream,
  ) => Promise<DownloadStartResult>;
  /** 阅读器「下载本章」：把章节纯文本写为 txt 并计入任务列表 */
  downloadChapter: (input: {
    bookName: string;
    chapterName: string;
    text: string;
  }) => Promise<{taskId: string; fileName: string}>;
  /** 播放已完成下载的本地音乐文件（全局 <Video> 音频宿主） */
  playLocalDownload: (taskId: string) => void;
  pauseTask: (id: string) => void;
  resumeTask: (id: string) => void;
  removeTask: (id: string) => void;
  updateSettings: (patch: Partial<DownloadSettings>) => void;
  /* history */
  addHistory: (
    item: Omit<HistoryItem, 'ts' | 'real' | 'id'> & {id?: string},
  ) => void;
  clearHistory: () => void;
}

const AppStoreContext = createContext<AppStoreValue | null>(null);

/* ============================== Provider ============================== */

export function AppStoreProvider({children}: {children: ReactNode}): React.ReactElement {
  const [state, dispatch] = useReducer(reducer, initialState);
  const stateRef = useRef(state);
  stateRef.current = state;
  const dlSeqRef = useRef(100);
  const jobsRef = useRef<Map<string, JobRuntime>>(new Map());
  const pumpRef = useRef<() => void>(() => undefined);

  /**
   * 唯一任务 id 生成器：基于当前 tasks + 运行时任务（已创建但尚未进入 state 的任务）取号。
   * 序号单调推进并跳过一切已占用 id，避免重启后 dlSeqRef 重置与持久化任务（如 d100）撞车。
   */
  const takeTaskId = useCallback((): string => {
    const existing = stateRef.current.tasks.map(t => t.id);
    jobsRef.current.forEach((_rt, id) => existing.push(id));
    const {id, nextSeq} = allocateTaskId(
      existing,
      Math.max(100, dlSeqRef.current),
    );
    dlSeqRef.current = Math.max(dlSeqRef.current, nextSeq);
    return id;
  }, []);

  /* ---------- 水合：歌单状态 + 真实曲目 + 下载设置 + 下载任务 + 历史（失败静默回退默认） ---------- */
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [
          plRaw,
          settingsRaw,
          storedTasks,
          tracksRaw,
          historyRaw,
          mockClearedRaw,
        ] = await Promise.all([
          AsyncStorage.getItem(PL_STORAGE_KEY),
          AsyncStorage.getItem(DL_SETTINGS_KEY),
          loadDownloadTasks(),
          AsyncStorage.getItem(PL_TRACKS_STORAGE_KEY),
          AsyncStorage.getItem(HISTORY_STORAGE_KEY),
          AsyncStorage.getItem(HISTORY_MOCK_CLEARED_KEY),
        ]);
        if (cancelled) return;

        let plPatch: {
          counts?: Record<string, number>;
          favs?: string[];
          custom?: Playlist[];
        } = {};
        if (plRaw) {
          const parsed = JSON.parse(plRaw) as {
            counts?: Record<string, number>;
            favs?: string[];
            custom?: Array<Partial<Playlist> & {id: string; name: string}>;
          };
          plPatch = {
            counts: parsed.counts ?? {},
            favs: Array.isArray(parsed.favs) ? parsed.favs : [],
            custom: Array.isArray(parsed.custom)
              ? parsed.custom.map((p, i) => ({
                  id: p.id ?? `pl-custom-${Date.now()}-${i}`,
                  name: p.name ?? '未命名歌单',
                  owner: p.owner ?? '我创建的',
                  count: p.count ?? 0,
                  kind: p.kind ?? 'MUSIC',
                  tone: p.tone ?? 1,
                  desc: p.desc ?? '自建歌单',
                  custom: true,
                }))
              : [],
          };
        }

        // 歌单真实曲目（离线兼容：解析失败时忽略）
        let playlistTracksPatch: Record<string, PlaylistTrack[]> | undefined;
        if (tracksRaw) {
          try {
            const parsedTracks = JSON.parse(tracksRaw) as unknown;
            if (parsedTracks && typeof parsedTracks === 'object') {
              const out: Record<string, PlaylistTrack[]> = {};
              Object.keys(parsedTracks as Record<string, unknown>).forEach(
                key => {
                  const list = (parsedTracks as Record<string, unknown>)[key];
                  if (!Array.isArray(list)) return;
                  const valid = list.filter(
                    (t): t is PlaylistTrack =>
                      !!t &&
                      typeof t === 'object' &&
                      !!(t as PlaylistTrack).song &&
                      typeof (t as PlaylistTrack).song.id === 'string',
                  );
                  if (valid.length > 0) out[key] = valid;
                },
              );
              playlistTracksPatch = out;
            }
          } catch {
            // 解析失败忽略，视为暂无真实曲目
          }
        }

        // 真实播放/阅读历史（最新在前，最多 100 条）
        let historyPatch: HistoryItem[] | undefined;
        if (historyRaw) {
          try {
            const parsedHistory = JSON.parse(historyRaw) as unknown;
            if (Array.isArray(parsedHistory)) {
              const validHistory = parsedHistory.filter(
                (h): h is HistoryItem =>
                  !!h &&
                  typeof h === 'object' &&
                  typeof (h as HistoryItem).id === 'string' &&
                  typeof (h as HistoryItem).title === 'string' &&
                  typeof (h as HistoryItem).type === 'string',
              );
              // 影视按剧聚合去重（旧每集 id 归一），其余原样保留
              historyPatch = normalizeHydratedHistory(validHistory);
            }
          } catch {
            // 解析失败忽略
          }
        }
        const mockClearedFlag = mockClearedRaw === '1';

        let settingsPatch: Partial<DownloadSettings> | undefined;
        if (settingsRaw) {
          settingsPatch = JSON.parse(settingsRaw) as Partial<DownloadSettings>;
        }

        // 下载任务：先修复历史重复 id；进行中（含排队）的真实任务不恢复，标记为暂停等待手动继续；模拟任务照常恢复
        let tasksPatch: DownloadTask[] | undefined;
        if (storedTasks) {
          // 修复历史损坏数据（例如音乐任务与影视任务同为 d100）：
          // 同 id 多条时优先保留带 filePath/sizeBytes 的完成项原 id，其余重复项重新分配唯一 id，所有任务保留
          const deduped = dedupeTaskIds(
            storedTasks,
            Math.max(100, dlSeqRef.current),
          );
          const uniqueIds = deduped.tasks.map(t => t.id);
          // 推进取号器：>= max(100, 现有 d<N> 最大值 + 1)
          dlSeqRef.current = Math.max(
            100,
            dlSeqRef.current,
            deduped.nextSeq,
            nextTaskSeq(uniqueIds, Math.max(100, dlSeqRef.current)),
          );
          const normalized = deduped.tasks.map<DownloadTask>(t => {
            if (t.status === 'ing') {
              if (t.real) {
                return {
                  ...t,
                  status: 'pause',
                  queued: false,
                  speed: '已暂停',
                  error: '应用重启导致任务中断，点击继续重新下载',
                };
              }
              return {...t, queued: false};
            }
            return t;
          });
          tasksPatch = await Promise.all(
            normalized.map(async t => {
              if (t.real && t.status === 'done' && t.filePath) {
                const exists = await fileExists(t.filePath);
                if (!exists) {
                  return {
                    ...t,
                    status: 'error' as const,
                    speed: '',
                    error: '本地文件已不存在，可重试重新下载',
                  };
                }
              }
              return t;
            }),
          );
        } else {
          // 无持久化任务：也按当前初始任务推进一次序号（防御性）
          dlSeqRef.current = Math.max(
            100,
            dlSeqRef.current,
            nextTaskSeq(
              stateRef.current.tasks.map(t => t.id),
              Math.max(100, dlSeqRef.current),
            ),
          );
        }

        dispatch({
          type: 'HYDRATE',
          payload: {
            ...plPatch,
            playlistTracks: playlistTracksPatch,
            settings: settingsPatch,
            tasks: tasksPatch,
            history: historyPatch,
            historyMockCleared:
              historyRaw || mockClearedRaw ? mockClearedFlag : undefined,
          },
        });
      } catch {
        // 读取/解析失败：静默使用内置默认值，并标记水合完成
        if (!cancelled) dispatch({type: 'HYDRATE', payload: {}});
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  /* ---------- 持久化：歌单 ---------- */
  useEffect(() => {
    if (!state.hydrated) return;
    AsyncStorage.setItem(
      PL_STORAGE_KEY,
      JSON.stringify({
        counts: state.counts,
        favs: state.favs,
        custom: state.customPlaylists,
      }),
    ).catch(() => undefined);
  }, [state.hydrated, state.counts, state.favs, state.customPlaylists]);

  /* ---------- 持久化：歌单真实曲目 ---------- */
  useEffect(() => {
    if (!state.hydrated) return;
    AsyncStorage.setItem(
      PL_TRACKS_STORAGE_KEY,
      JSON.stringify(state.playlistTracks),
    ).catch(() => undefined);
  }, [state.hydrated, state.playlistTracks]);

  /* ---------- 持久化：真实历史（最新在前，最多 100 条）+ mock 清空标记 ---------- */
  useEffect(() => {
    if (!state.hydrated) return;
    const real = state.history.filter(h => h.real).slice(0, 100);
    AsyncStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(real)).catch(
      () => undefined,
    );
    AsyncStorage.setItem(
      HISTORY_MOCK_CLEARED_KEY,
      state.historyMockCleared ? '1' : '0',
    ).catch(() => undefined);
  }, [state.hydrated, state.history, state.historyMockCleared]);

  /* ---------- 并发设置变化时重新调度排队任务 ---------- */
  useEffect(() => {
    if (!state.hydrated) return;
    pumpRef.current();
  }, [state.hydrated, state.settings.concurrent]);

  /* ---------- 持久化：下载设置 ---------- */
  useEffect(() => {
    if (!state.hydrated) return;
    AsyncStorage.setItem(DL_SETTINGS_KEY, JSON.stringify(state.settings)).catch(
      () => undefined,
    );
  }, [state.hydrated, state.settings]);

  /* ---------- 持久化：下载任务（600ms 防抖，进度高频更新时不频繁写盘） ---------- */
  useEffect(() => {
    if (!state.hydrated) return;
    const timer = setTimeout(() => {
      persistDownloadTasks(stateRef.current.tasks);
    }, 600);
    return () => clearTimeout(timer);
  }, [state.hydrated, state.tasks]);

  /* ---------- 播放器 1s tick（mock 模式；远程音源由 Video onProgress 驱动） ---------- */
  useEffect(() => {
    const timer = setInterval(() => {
      if (stateRef.current.player.playing && !stateRef.current.remoteTrack) {
        dispatch({type: 'PLAYER_TICK'});
      }
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  /* ---------- 模拟任务 1s 推进（仅 !real 的演示任务；真实任务由 RNFS 进度驱动） ---------- */
  useEffect(() => {
    const timer = setInterval(() => {
      const current = stateRef.current.tasks;
      if (!current.some(t => t.status === 'ing' && !t.real)) return;
      const finished: DownloadTask[] = [];
      const next = current.map(t => {
        if (t.status !== 'ing' || t.real) return t;
        const progress = Math.min(100, t.progress + Math.random() * 3.2 + 0.6);
        if (progress >= 100) {
          const done: DownloadTask = {...t, progress: 100, status: 'done', speed: ''};
          finished.push(done);
          return done;
        }
        return {
          ...t,
          progress,
          speed: `${(0.5 + Math.random() * 2.4).toFixed(1)} MB/s`,
        };
      });
      dispatch({type: 'DL_REPLACE_TASKS', tasks: next});
      finished.forEach(t => {
        showToast(`下载完成：${t.title.slice(0, 18)}`);
      });
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  /* ============================== Actions ============================== */

  const playTrack = useCallback((index: number, queue?: UnifiedSong[]) => {
    dispatch({type: 'PLAYER_PLAY_INDEX', index, queue});
  }, []);

  const togglePlay = useCallback(() => dispatch({type: 'PLAYER_TOGGLE'}), []);
  const nextTrack = useCallback(() => dispatch({type: 'PLAYER_NEXT'}), []);
  const prevTrack = useCallback(() => dispatch({type: 'PLAYER_PREV'}), []);
  const seek = useCallback((sec: number) => dispatch({type: 'PLAYER_SEEK', sec}), []);
  const stopPlayer = useCallback(() => dispatch({type: 'PLAYER_STOP'}), []);

  /* ---------- 历史写入（按 id upsert 置顶；真实记录 real:true） ----------
   * 影视统一聚合 id `vod:<vodId|title>`：切集/进度更新覆盖同一条，
   * 不再出现「标题第01集、副标题第02集」的每集多条矛盾。 */
  const addHistory = useCallback(
    (item: Omit<HistoryItem, 'ts' | 'real' | 'id'> & {id?: string}) => {
      const now = Date.now();
      const fallbackId = item.id ?? `${item.type}:${item.title}`;
      const id =
        item.type === 'vod'
          ? vodHistoryAggId({...item, id: fallbackId})
          : fallbackId;
      const next: HistoryItem = {
        ...item,
        id,
        time: '刚刚',
        ts: now,
        updatedAt: item.updatedAt ?? now,
        real: true,
      };
      dispatch({type: 'HISTORY_ADD', item: next});
    },
    [],
  );

  const playRemoteTrack = useCallback(
    (track: RemoteTrack, queue?: RemoteTrackSeed[], queueIndex?: number) => {
      // 新曲目开始：高频进度立即归零（真实时长在 onLoad 后写入）
      playbackProgress.reset(0);
      dispatch({type: 'REMOTE_PLAY', track, queue, queueIndex});
      const s = track.song;
      addHistory({
        type: 'music',
        id: `music:${s.id}`,
        title: s.title,
        sub: s.artist,
        cover: s.cover,
      });
    },
    [addHistory],
  );

  /** 远程队列切歌并发保护（取链期间忽略重复触发） */
  const remoteSwitchRef = useRef(false);

  const playRemoteSeedAt = useCallback(async (index: number): Promise<void> => {
    const st = stateRef.current;
    const queue = st.remoteQueue;
    if (index < 0 || index >= queue.length) return;
    if (remoteSwitchRef.current) {
      showToast('正在切换音源，请稍候');
      return;
    }
    if (
      index === st.remoteQueueIndex &&
      st.remoteTrack &&
      st.remoteStatus !== 'error'
    ) {
      return;
    }
    remoteSwitchRef.current = true;
    // 切歌取链开始：进度先归零，避免新曲载入前闪现上一首的时间
    playbackProgress.reset(0);
    dispatch({type: 'REMOTE_LOADING'});
    const seed = queue[index];
    try {
      const stream = await resolveUrl(
        {pluginId: seed.pluginId, raw: seed.raw as HostSongRef['raw']},
        seed.quality ?? 'standard',
      );
      const nextTrack: RemoteTrack = {
        song: seed.song,
        url: stream.url,
        headers: stream.headers,
        userAgent: stream.userAgent,
        pluginId: seed.pluginId,
        pluginName: seed.pluginName,
        quality: seed.quality ?? 'standard',
        raw: seed.raw,
        resolvedBy: stream.resolvedBy,
        resolvedSource: stream.resolvedSource,
      };
      dispatch({
        type: 'REMOTE_PLAY',
        track: nextTrack,
        queue,
        queueIndex: index,
      });
      addHistory({
        type: 'music',
        id: `music:${seed.song.id}`,
        title: seed.song.title,
        sub: seed.song.artist,
        cover: seed.song.cover,
      });
      const label =
        stream.resolvedSource === 'lx'
          ? `LX 回退 ${stream.resolvedBy ?? ''}`.trim()
          : seed.pluginName;
      showToast(`开始播放：${seed.song.title} · ${label}`, 'music');
    } catch (err) {
      dispatch({
        type: 'REMOTE_ERROR',
        message: err instanceof Error ? err.message : String(err),
      });
      showToast(
        `取链失败：${err instanceof Error ? err.message : String(err)}`,
        'danger',
      );
    } finally {
      remoteSwitchRef.current = false;
    }
  }, [addHistory]);

  const nextRemoteTrack = useCallback(async (): Promise<void> => {
    const st = stateRef.current;
    const len = st.remoteQueue.length;
    if (len <= 1) {
      showToast('当前没有可切换的歌曲');
      return;
    }
    const next = st.shuffle
      ? randomOtherIndex(len, st.remoteQueueIndex)
      : (st.remoteQueueIndex + 1) % len;
    await playRemoteSeedAt(next);
  }, [playRemoteSeedAt]);

  const prevRemoteTrack = useCallback(async (): Promise<void> => {
    const st = stateRef.current;
    const len = st.remoteQueue.length;
    if (len <= 1) {
      showToast('当前没有可切换的歌曲');
      return;
    }
    const prev = st.shuffle
      ? randomOtherIndex(len, st.remoteQueueIndex)
      : (st.remoteQueueIndex - 1 + len) % len;
    await playRemoteSeedAt(prev);
  }, [playRemoteSeedAt]);

  const toggleShuffle = useCallback(
    () => dispatch({type: 'PLAYER_TOGGLE_SHUFFLE'}),
    [],
  );
  const toggleRepeat = useCallback(
    () => dispatch({type: 'PLAYER_TOGGLE_REPEAT'}),
    [],
  );

  const retryRemoteTrack = useCallback(
    (url?: string, headers?: Record<string, string>) => {
      // 重试会重建 Video 宿主，进度同步归零（onLoad 后写入真实时长）
      playbackProgress.reset(0);
      dispatch({type: 'REMOTE_RETRY', url, headers});
    },
    [],
  );

  /* ---------- 全局音频宿主事件（react-native-video） ---------- */
  const handleAudioLoad = useCallback((e: OnLoadData) => {
    const duration = e?.duration ?? 0;
    // 低频：时长仍写入 AppStore（REMOTE_LOADED 同时把 store.current 归零）
    dispatch({type: 'REMOTE_LOADED', duration});
    // 高频 Store 同步归零并写入真实时长，供进度行/MiniPlayer 订阅
    playbackProgress.reset(duration);
  }, []);
  const handleAudioProgress = useCallback((e: OnProgressData) => {
    // 500ms 高频进度不再 dispatch（否则整个 useAppStore 树每秒重渲染 2 次），
    // 只写入极小的 playbackProgress，由进度 UI 局部订阅刷新
    playbackProgress.set({current: e?.currentTime ?? 0});
  }, []);
  const handleAudioEnd = useCallback(() => {
    dispatch({type: 'REMOTE_END'});
  }, []);
  const handleAudioError = useCallback((e: OnVideoErrorData) => {
    const err = e?.error;
    const message =
      err?.localizedDescription ||
      err?.errorString ||
      err?.error ||
      err?.errorException ||
      '音频播放失败';
    dispatch({type: 'REMOTE_ERROR', message: String(message)});
  }, []);

  const createPlaylist = useCallback((name: string): Playlist => {
    const finalName = name.trim() || '未命名歌单';
    const playlist: Playlist = {
      id: `pl-custom-${Date.now()}`,
      name: finalName,
      owner: '我创建的',
      count: 0,
      kind: 'MUSIC',
      tone: 1,
      desc: '自建歌单',
      custom: true,
    };
    dispatch({type: 'PL_CREATE', playlist});
    return playlist;
  }, []);

  const addToPlaylist = useCallback((playlistId: string, _songIndex?: number) => {
    // 兼容旧调用：仅累加目标歌单计数（真实曲目走 addTrackToPlaylist）
    dispatch({type: 'PL_ADD_TRACK', id: playlistId});
  }, []);

  const playlistExists = useCallback((playlistId: string): boolean => {
    const st = stateRef.current;
    return (
      PLAYLISTS.some(p => p.id === playlistId) ||
      st.customPlaylists.some(p => p.id === playlistId)
    );
  }, []);

  const addTrackToPlaylist = useCallback(
    (playlistId: string, track: PlaylistTrack): boolean => {
      if (!track || !track.song || typeof track.song.id !== 'string') {
        return false;
      }
      if (!playlistExists(playlistId)) return false;
      const list = stateRef.current.playlistTracks[playlistId] ?? [];
      if (list.some(t => t.song.id === track.song.id)) return false;
      dispatch({type: 'PL_TRACK_ADD', playlistId, track});
      return true;
    },
    [playlistExists],
  );

  const removeTrackFromPlaylist = useCallback(
    (playlistId: string, songId: string) => {
      if (!playlistId || !songId) return;
      const list = stateRef.current.playlistTracks[playlistId] ?? [];
      if (!list.some(t => t.song.id === songId)) return;
      dispatch({type: 'PL_TRACK_REMOVE', playlistId, songId});
    },
    [],
  );

  const toggleFav = useCallback((id: string) => {
    dispatch({type: 'PL_TOGGLE_FAV', id});
  }, []);

  /** 兼容旧调用：仅创建示例任务（无直链场景）；真实下载走 startDownload / downloadMusic */
  const addDownload = useCallback(
    (songOrTitle: UnifiedSong | string, kind?: DownloadKind): DownloadTask => {
      const isSong = typeof songOrTitle === 'object' && songOrTitle !== null;
      const title = isSong
        ? `${songOrTitle.title} · ${songOrTitle.artist}`
        : songOrTitle;
      const q = stateRef.current.settings.quality;
      const qLabel =
        q === '无损' ? 'FLAC 无损' : q === '较高' ? '320K MP3' : '128K AAC';
      const lyrics = stateRef.current.settings.lyrics;
      const task: DownloadTask = {
        id: takeTaskId(),
        kind: kind ?? (isSong ? 'music' : 'vod'),
        title,
        sub: isSong
          ? `${qLabel}${lyrics ? ' · 含歌词' : ''} · 示例任务`
          : '示例任务（无可用直链）',
        progress: 0,
        speed: '0 KB/s',
        status: 'ing',
        size: '—',
      };
      dispatch({type: 'DL_ADD', task});
      return task;
    },
    [takeTaskId],
  );

  /* ---------- 真实下载任务执行器 ---------- */

  const dispatchTaskPatch = useCallback(
    (id: string, patch: Partial<DownloadTask>) =>
      dispatch({type: 'DL_UPDATE', id, patch}),
    [],
  );

  const completeTask = useCallback(
    async (taskId: string, rt: JobRuntime, path: string, size: number) => {
      rt.state = 'done';
      rt.queuedMarked = false;
      rt.cancel = undefined;
      rt.handle = undefined;
      rt.vodHandle = undefined;
      dispatch({
        type: 'DL_UPDATE',
        id: taskId,
        patch: {
          status: 'done',
          progress: 100,
          speed: '',
          queued: false,
          size: formatBytes(size),
          sizeBytes: size,
          downloadedBytes: size,
          filePath: path,
          error: undefined,
        },
      });
      showToast(
        `下载完成：${rt.title.slice(0, 18)}`,
        rt.kind === 'book' ? 'book' : rt.kind === 'music' ? 'music' : 'film',
      );
      // 释放并发槽位，自动启动下一个排队任务
      pumpRef.current();
      // 设置开启「同时下载歌词」时，音乐完成后写同名 .lrc（失败静默）
      if (rt.kind !== 'music' || !stateRef.current.settings.lyrics) return;
      if (!rt.lyric) return;
      try {
        const result = await getLyric({
          pluginId: rt.lyric.pluginId,
          raw: rt.lyric.raw as HostSongRef['raw'],
        });
        const lyricText = result?.lyric?.trim();
        if (lyricText) {
          await downloadTextFile(lyricText, `${rt.baseName}.lrc`);
        }
      } catch {
        // 歌词获取/写入失败静默忽略
      }
    },
    [],
  );

  const failTask = useCallback((taskId: string, rt: JobRuntime, err: unknown) => {
    rt.state = 'error';
    rt.queuedMarked = false;
    rt.cancel = undefined;
    rt.handle = undefined;
    rt.vodHandle = undefined;
    const raw = err instanceof Error ? err.message : String(err);
    const message =
      raw && raw.length > 120 ? `${raw.slice(0, 120)}…` : raw || '下载失败';
    dispatch({
      type: 'DL_UPDATE',
      id: taskId,
      patch: {status: 'error', speed: '', queued: false, error: message},
    });
    showToast(`下载失败：${message.slice(0, 30)}`, 'danger');
    pumpRef.current();
  }, []);

  const markRunning = useCallback((taskId: string) => {
    dispatch({
      type: 'DL_UPDATE',
      id: taskId,
      patch: {status: 'ing', queued: false, speed: '0 KB/s', error: undefined},
    });
  }, []);

  /** 启动音乐/章节真实任务（调用前 processQueue 已判定并发槽位） */
  const launchMediaJob = useCallback(
    (taskId: string, rt: JobRuntime) => {
      const runId = (rt.runId ?? 0) + 1;
      rt.runId = runId;
      rt.cancelled = false;
      rt.queuedMarked = false;
      const stale = (): boolean => rt.runId !== runId || !!rt.cancelled;
      markRunning(taskId);

      // 文本任务（章节 txt）：直接 UTF-8 写文件
      if (rt.kind === 'book' || typeof rt.text === 'string') {
        rt.cancel = () => {
          rt.cancelled = true;
        };
        downloadTextFile(rt.text ?? '', rt.fileName)
          .then(res => {
            if (stale()) return;
            completeTask(taskId, rt, res.path, res.size);
          })
          .catch(err => {
            if (stale()) return;
            failTask(taskId, rt, err);
          });
        return;
      }

      const begin = async (): Promise<void> => {
        // 重试 / 重启后恢复：先用种子按当前设置音质重新取链（失败回退原直链）
        if (rt.preferResolve && rt.seed) {
          try {
            const stream = await resolveUrl(
              {
                pluginId: rt.seed.pluginId,
                raw: rt.seed.raw as HostSongRef['raw'],
              },
              stateRef.current.settings.quality,
            );
            if (stale()) return;
            if (stream.url) {
              rt.url = stream.url;
              rt.headers = stream.headers;
            }
          } catch {
            // 重新取链失败：继续尝试已持久化的原地址
          }
          rt.preferResolve = false;
        }
        if (stale()) return;
        if (!rt.url) {
          failTask(taskId, rt, new Error('缺少下载地址'));
          return;
        }
        // 进入下载前检测同名 .part（断点续传）：刷新已下载字节与进度
        const partBytes = await getAudioPartBytes(rt.fileName);
        if (stale()) return;
        const curTask = stateRef.current.tasks.find(t => t.id === taskId);
        const knownTotal =
          curTask && typeof curTask.totalBytes === 'number' && curTask.totalBytes > 0
            ? curTask.totalBytes
            : 0;
        if (partBytes > 0) {
          dispatch({
            type: 'DL_UPDATE',
            id: taskId,
            patch: {
              downloadedBytes: partBytes,
              size: formatBytes(partBytes),
              ...(knownTotal > 0
                ? {progress: resumeProgressPercent(partBytes, knownTotal, 99.5)}
                : {}),
            },
          });
        } else if (curTask && (curTask.downloadedBytes ?? 0) > 0) {
          // .part 已不存在（已被删除）：从头下载，清空旧字节
          dispatch({
            type: 'DL_UPDATE',
            id: taskId,
            patch: {downloadedBytes: 0, progress: 0},
          });
        }
        let lastEmit = 0;
        let lastBytes = partBytes > 0 ? partBytes : 0;
        let lastTime = Date.now();
        let lastProgress =
          partBytes > 0 && knownTotal > 0
            ? resumeProgressPercent(partBytes, knownTotal, 99.5)
            : 0;
        // 说明：下载器内部会基于 .part 自动做 HTTP Range 分块续传（不支持 Range 的源回退从头重下）
        const handle = downloadAudioTask({
          url: rt.url,
          headers: rt.headers,
          fileName: rt.fileName,
          onProgress: info => {
            if (stale()) return;
            const now = Date.now();
            if (now - lastEmit < 300) return;
            const dt = now - lastTime;
            const db = info.bytesWritten - lastBytes;
            lastEmit = now;
            lastTime = now;
            lastBytes = info.bytesWritten;
            const speed =
              dt > 0 && db > 0 ? formatSpeed((db * 1000) / dt) : undefined;
            const progress =
              info.contentLength > 0
                ? Math.min(99.5, (info.bytesWritten / info.contentLength) * 100)
                : Math.min(95, lastProgress + 1);
            lastProgress = progress;
            dispatch({
              type: 'DL_UPDATE',
              id: taskId,
              patch: {
                progress,
                ...(speed ? {speed} : {}),
                size: formatBytes(info.bytesWritten),
                downloadedBytes: info.bytesWritten,
                ...(info.contentLength > 0
                  ? {totalBytes: info.contentLength}
                  : {}),
              },
            });
          },
        });
        rt.handle = handle;
        rt.cancel = () => {
          rt.cancelled = true;
          handle.cancel();
        };
        handle.promise
          .then(res => {
            if (stale()) return;
            completeTask(taskId, rt, res.path, res.size);
          })
          .catch(err => {
            if (stale()) return;
            if (err instanceof DownloadCancelledError) return;
            failTask(taskId, rt, err);
          });
      };
      void begin();
    },
    [completeTask, failTask, markRunning],
  );

  /** 启动影视 HLS 分片缓存任务（同一时间最多 1 个运行） */
  const launchVodJob = useCallback(
    (taskId: string, rt: JobRuntime) => {
      const runId = (rt.runId ?? 0) + 1;
      rt.runId = runId;
      rt.cancelled = false;
      rt.queuedMarked = false;
      const stale = (): boolean => rt.runId !== runId || !!rt.cancelled;
      markRunning(taskId);
      let lastEmit = 0;
      let lastBytes = 0;
      let lastTime = Date.now();
      let lastProgress = 0;
      try {
        const handle = startVodDownload(
          {
            title: rt.title,
            url: rt.vodUrl ?? rt.url ?? '',
            headers: rt.headers,
            sub: rt.sub,
            taskId,
          },
          info => {
            if (stale()) return;
            const now = Date.now();
            if (now - lastEmit < 300) return;
            const downloaded = Math.max(0, info.downloadedBytes || 0);
            const dt = now - lastTime;
            const db = downloaded - lastBytes;
            lastEmit = now;
            lastTime = now;
            lastBytes = downloaded;
            const speed =
              dt > 0 && db > 0 ? formatSpeed((db * 1000) / dt) : undefined;
            let progress = lastProgress;
            if (info.totalBytes && info.totalBytes > 0 && downloaded > 0) {
              progress = Math.min(99.5, (downloaded / info.totalBytes) * 100);
            } else if (
              info.segmentTotal &&
              info.segmentTotal > 0 &&
              typeof info.segmentIndex === 'number' &&
              info.segmentIndex >= 0
            ) {
              progress = Math.min(
                99.5,
                (info.segmentIndex / info.segmentTotal) * 100,
              );
            }
            lastProgress = progress;
            dispatch({
              type: 'DL_UPDATE',
              id: taskId,
              patch: {
                progress,
                downloadedBytes: downloaded,
                ...(info.totalBytes && info.totalBytes > 0
                  ? {totalBytes: info.totalBytes}
                  : {}),
                ...(typeof info.segmentIndex === 'number'
                  ? {segmentIndex: info.segmentIndex}
                  : {}),
                ...(typeof info.segmentTotal === 'number'
                  ? {segmentTotal: info.segmentTotal}
                  : {}),
                ...(speed ? {speed} : {}),
                ...(downloaded > 0 ? {size: formatBytes(downloaded)} : {}),
              },
            });
          },
        );
        rt.vodHandle = handle;
        rt.cancel = () => {
          handle.cancel();
        };
        handle.promise
          .then(res => {
            if (stale()) return;
            completeTask(taskId, rt, res.filePath, res.sizeBytes);
          })
          .catch(err => {
            if (stale()) return;
            const message = err instanceof Error ? err.message : String(err);
            if (/CANCEL/i.test(message)) return;
            failTask(taskId, rt, err);
          });
      } catch (err) {
        failTask(taskId, rt, err);
      }
    },
    [completeTask, failTask, markRunning],
  );

  /** 并发调度：音乐/章节受 settings.concurrent 限制；影视同时最多 1 个 */
  const processQueue = useCallback(() => {
    const limit = Math.max(
      1,
      Math.min(3, stateRef.current.settings.concurrent || 1),
    );
    let runningOther = 0;
    let runningVod = 0;
    jobsRef.current.forEach(rt => {
      if (rt.state !== 'running') return;
      if (rt.kind === 'vod') runningVod += 1;
      else runningOther += 1;
    });
    const toStart: Array<{id: string; rt: JobRuntime}> = [];
    jobsRef.current.forEach((rt, id) => {
      if (rt.state !== 'queued') return;
      if (rt.kind === 'vod') {
        if (runningVod < 1) {
          runningVod += 1;
          rt.state = 'running';
          toStart.push({id, rt});
        }
      } else if (runningOther < limit) {
        runningOther += 1;
        rt.state = 'running';
        toStart.push({id, rt});
      }
    });
    const startIds = new Set(toStart.map(x => x.id));
    jobsRef.current.forEach((rt, id) => {
      if (rt.state !== 'queued' || startIds.has(id) || rt.queuedMarked) return;
      rt.queuedMarked = true;
      dispatch({
        type: 'DL_UPDATE',
        id,
        patch: {status: 'ing', queued: true, speed: '排队中'},
      });
    });
    toStart.forEach(({id, rt}) => {
      if (rt.kind === 'vod') launchVodJob(id, rt);
      else launchMediaJob(id, rt);
    });
  }, [launchMediaJob, launchVodJob]);

  useEffect(() => {
    pumpRef.current = processQueue;
  }, [processQueue]);

  const enqueueVod = useCallback(
    (input: VodDownloadInput): string => {
      const st = stateRef.current;
      // 传入 taskId 与现有任务或运行时任务冲突时，一律改用唯一生成器分配新 id
      const conflicts = (candidate: string): boolean =>
        st.tasks.some(t => t.id === candidate) ||
        jobsRef.current.has(candidate);
      const id =
        input.taskId && !conflicts(input.taskId) ? input.taskId : takeTaskId();
      const sub = input.sub ?? '影视缓存 · HLS 分片';
      const task: DownloadTask = {
        id,
        kind: 'vod',
        title: input.title,
        sub,
        progress: 0,
        speed: '0 KB/s',
        status: 'ing',
        size: '—',
        real: true,
        url: input.url,
        headers: input.headers,
        downloadedBytes: 0,
      };
      const rt: JobRuntime = {
        kind: 'vod',
        title: input.title,
        sub,
        fileName: '',
        baseName: '',
        vodUrl: input.url,
        url: input.url,
        headers: input.headers,
        state: 'queued',
      };
      jobsRef.current.set(id, rt);
      dispatch({type: 'DL_ADD', task});
      pumpRef.current();
      return id;
    },
    [takeTaskId],
  );

  const downloadVod = useCallback(
    async (input: VodDownloadInput): Promise<void> => {
      enqueueVod(input);
    },
    [enqueueVod],
  );

  const startDownload = useCallback(
    async (input: StartDownloadInput): Promise<DownloadStartResult> => {
      const settings = stateRef.current.settings;
      const id = takeTaskId();
      const hasUrl = typeof input.url === 'string' && input.url.length > 0;
      const hasText = typeof input.text === 'string';

      // 影视直链：交给影视缓存队列（真实分片下载，同一时间最多 1 个运行）
      if (input.kind === 'vod' && hasUrl) {
        const taskId = enqueueVod({
          title: input.title,
          url: input.url as string,
          headers: input.headers,
          sub: input.sub,
          taskId: id,
        });
        return {taskId, real: true, fileName: input.fileName ?? ''};
      }

      // 无真实直链（mock 曲目 / 旧调用）：创建示例任务（模拟进度）
      if (!hasUrl && !hasText) {
        const task: DownloadTask = {
          id,
          kind: input.kind,
          title: input.title,
          sub: input.sub ?? '示例任务（无可用直链）',
          progress: 0,
          speed: '0 KB/s',
          status: 'ing',
          size: '—',
          ...(input.seed ? {seed: input.seed} : {}),
        };
        dispatch({type: 'DL_ADD', task});
        return {taskId: id, real: false, fileName: input.fileName ?? ''};
      }

      const isBook = input.kind === 'book' || hasText;
      let fileName: string;
      if (isBook) {
        const base = input.fileName
          ? input.fileName.replace(/\.txt$/i, '')
          : sanitizeFileName(input.title);
        fileName = `${sanitizeFileName(base)}.txt`;
      } else {
        const base = input.fileName
          ? stripExt(input.fileName)
          : buildFileName(
              {title: input.title, artist: input.artist},
              settings.naming,
            );
        fileName = safeFileName(
          `${base}${audioExtFromUrl(input.url, input.quality ?? settings.quality)}`,
        );
      }
      const baseName = stripExt(fileName);
      const sub =
        input.sub ??
        (isBook
          ? `TXT · ${formatBytes(utf8ByteLength(input.text ?? ''))}`
          : `${qualityLabel(input.quality ?? settings.quality)}${
              settings.lyrics ? ' · 含歌词' : ''
            }`);

      // 音乐任务：检测同名 `.part`（断点续传），若存在则恢复已下载字节与进度
      let partBytes = 0;
      let partTotalHint = 0;
      if (!isBook) {
        try {
          partBytes = await getAudioPartBytes(fileName);
        } catch {
          partBytes = 0;
        }
        if (partBytes > 0) {
          const prev = stateRef.current.tasks.find(
            t =>
              t.kind === 'music' &&
              t.fileName === fileName &&
              typeof t.totalBytes === 'number' &&
              t.totalBytes > 0,
          );
          if (prev && prev.totalBytes) partTotalHint = prev.totalBytes;
        }
      }
      const initialProgress =
        partBytes > 0
          ? resumeProgressPercent(partBytes, partTotalHint, 99.5)
          : 0;

      const task: DownloadTask = {
        id,
        kind: input.kind,
        title: input.title,
        sub,
        progress: initialProgress,
        speed: '0 KB/s',
        status: 'ing',
        size: isBook
          ? formatBytes(utf8ByteLength(input.text ?? ''))
          : partBytes > 0
            ? formatBytes(partBytes)
            : '—',
        real: true,
        url: input.url,
        headers: input.headers,
        fileName,
        artist: input.artist,
        ...(input.seed ? {seed: input.seed} : {}),
        downloadedBytes: partBytes,
        ...(partTotalHint > 0 ? {totalBytes: partTotalHint} : {}),
      };
      const rt: JobRuntime = {
        kind: input.kind,
        title: input.title,
        sub,
        fileName,
        baseName,
        url: input.url,
        headers: input.headers,
        text: input.text,
        lyric: input.lyric,
        seed: input.seed,
        state: 'queued',
      };
      jobsRef.current.set(id, rt);
      dispatch({type: 'DL_ADD', task});
      pumpRef.current();
      return {taskId: id, real: true, fileName};
    },
    [enqueueVod, takeTaskId],
  );

  const downloadMusic = useCallback(
    async (
      song: UnifiedSong,
      stream?: MusicDownloadStream,
    ): Promise<DownloadStartResult> => {
      const settings = stateRef.current.settings;
      // 音质以设置项为准：标准 / 较高 / 无损（pluginStore.mapRequestedQuality 兼容）
      const requestedQuality = settings.quality;
      const seed = stream?.seed;
      let url = stream?.url;
      let headers = stream?.headers;
      let actualQuality: string = requestedQuality;

      // 有远程种子时按设置音质重新取链（无损等由插件/LX 实际能力决定）
      if (seed && seed.pluginId && seed.raw) {
        try {
          const resolved = await resolveUrl(
            {pluginId: seed.pluginId, raw: seed.raw as HostSongRef['raw']},
            requestedQuality,
          );
          if (resolved.url) {
            url = resolved.url;
            headers = resolved.headers;
            if (resolved.quality) actualQuality = resolved.quality;
          }
        } catch (err) {
          if (!url) {
            throw new Error(
              `取链失败：${err instanceof Error ? err.message : String(err)}`,
            );
          }
          // 重新取链失败但有已解析直链：回退使用原直链
        }
      }

      if (!url) {
        // mock 曲目无真实直链：回退示例任务（模拟进度）
        const task = addDownload(song, 'music');
        return {
          taskId: task.id,
          real: false,
          fileName: buildFileName(
            {title: song.title, artist: song.artist},
            settings.naming,
          ),
        };
      }
      const base = buildFileName(
        {title: song.title, artist: song.artist},
        settings.naming,
      );
      const fileName = safeFileName(
        `${base}${audioExtFromUrl(url, actualQuality)}`,
      );
      return startDownload({
        kind: 'music',
        title: `${song.title} · ${song.artist}`,
        artist: song.artist,
        url,
        headers,
        fileName,
        quality: actualQuality,
        lyric:
          stream?.lyric ??
          (seed ? {pluginId: seed.pluginId, raw: seed.raw} : undefined),
        seed: seed ? {...seed, quality: actualQuality} : undefined,
        sub: `${qualityLabel(actualQuality)}${
          settings.lyrics ? ' · 含歌词' : ''
        }`,
      });
    },
    [addDownload, startDownload],
  );

  const downloadChapter = useCallback(
    async ({
      bookName,
      chapterName,
      text,
    }: {
      bookName: string;
      chapterName: string;
      text: string;
    }): Promise<{taskId: string; fileName: string}> => {
      const chapterLabel = chapterName || '正文';
      const fileName = `${sanitizeFileName(
        `${bookName} - ${chapterLabel}`,
      )}.txt`;
      const res = await startDownload({
        kind: 'book',
        title: `${bookName} · ${chapterLabel}`,
        text,
        fileName,
        sub: `TXT · ${formatBytes(utf8ByteLength(text))}`,
      });
      return {taskId: res.taskId, fileName};
    },
    [startDownload],
  );

  const cancelRuntime = useCallback((rt: JobRuntime) => {
    rt.cancelled = true;
    rt.runId = (rt.runId ?? 0) + 1;
    rt.queuedMarked = false;
    const cancel = rt.cancel;
    rt.cancel = undefined;
    rt.handle = undefined;
    rt.vodHandle = undefined;
    try {
      cancel?.();
    } catch {
      // 忽略取消失败（影视分片取消同样忽略）
    }
  }, []);

  const pauseTask = useCallback(
    (id: string) => {
      const task = stateRef.current.tasks.find(t => t.id === id);
      if (task?.real) {
        const rt = jobsRef.current.get(id);
        if (rt) {
          rt.state = 'paused';
          cancelRuntime(rt);
        }
      }
      dispatch({type: 'DL_PAUSE', id});
      pumpRef.current();
    },
    [cancelRuntime],
  );

  const resumeTask = useCallback(
    (id: string) => {
      const task = stateRef.current.tasks.find(t => t.id === id);
      if (!task) return;
      if (!task.real) {
        // 示例任务：恢复模拟进度
        dispatch({type: 'DL_RESUME', id});
        return;
      }
      const existing = jobsRef.current.get(id);
      if (existing) {
        existing.state = 'queued';
        existing.cancelled = false;
        existing.runId = (existing.runId ?? 0) + 1;
        existing.queuedMarked = false;
        if (existing.kind === 'music' && existing.seed) {
          existing.preferResolve = true;
        }
        // 音乐：保留已下载字节与进度，下载器按 .part 自动 Range 续传；影视：保留分片进度等待续传
        dispatchTaskPatch(id, {
          status: 'ing',
          speed: '排队中',
          queued: true,
          error: undefined,
        });
        pumpRef.current();
        return;
      }

      // 应用重启后重建运行时参数
      if (task.kind === 'vod') {
        if (!task.url) {
          dispatchTaskPatch(id, {
            status: 'error',
            speed: '',
            error: '缺少下载地址，请重新发起下载',
          });
          return;
        }
        const rtVod: JobRuntime = {
          kind: 'vod',
          title: task.title,
          sub: task.sub,
          fileName: '',
          baseName: '',
          vodUrl: task.url,
          url: task.url,
          headers: task.headers,
          state: 'queued',
        };
        jobsRef.current.set(id, rtVod);
        dispatchTaskPatch(id, {
          status: 'ing',
          speed: '排队中',
          queued: true,
          error: undefined,
        });
        pumpRef.current();
        return;
      }

      if (!task.url || task.kind === 'book') {
        dispatchTaskPatch(id, {
          status: 'error',
          speed: '',
          error:
            task.kind === 'book'
              ? '章节正文未缓存，请在阅读页重新下载'
              : '缺少下载地址，请重新发起下载',
        });
        return;
      }
      const settings = stateRef.current.settings;
      const fallbackName = task.filePath
        ? task.filePath.split('/').pop() ?? ''
        : safeFileName(
            `${buildFileName(
              {title: task.title, artist: task.artist},
              settings.naming,
            )}${audioExtFromUrl(task.url)}`,
          );
      const fileName = task.fileName || fallbackName;
      if (!fileName) {
        dispatchTaskPatch(id, {
          status: 'error',
          speed: '',
          error: '无法确定文件名，请重新发起下载',
        });
        return;
      }
      const rt: JobRuntime = {
        kind: task.kind,
        title: task.title,
        sub: task.sub,
        fileName,
        baseName: stripExt(fileName),
        url: task.url,
        headers: task.headers,
        seed: task.seed,
        preferResolve: Boolean(task.seed),
        state: 'queued',
      };
      jobsRef.current.set(id, rt);
      // 保留持久化的 progress / downloadedBytes（暂停或重启后的音乐任务按 .part 续传）
      dispatchTaskPatch(id, {
        status: 'ing',
        speed: '排队中',
        queued: true,
        error: undefined,
      });
      pumpRef.current();
    },
    [dispatchTaskPatch],
  );

  const removeTask = useCallback(
    (id: string) => {
      const task = stateRef.current.tasks.find(t => t.id === id);
      const rt = jobsRef.current.get(id);
      const fileName = rt?.fileName || task?.fileName;
      if (rt) {
        rt.state = 'paused';
        cancelRuntime(rt);
        jobsRef.current.delete(id);
      }
      // 删除音乐任务时清理临时文件（.part/.chunk/.probe），避免残留垃圾；延时二次清理避免取消竞态重建
      if (fileName && (task?.kind === 'music' || rt?.kind === 'music')) {
        void cleanupAudioTempFiles(fileName);
        setTimeout(() => {
          void cleanupAudioTempFiles(fileName);
        }, 800);
      }
      // 删除影视任务：清理 vod/<id> 分片目录（seg/.part/key）与已合并的 .ts 文件；
      // 不 await 阻塞 UI，函数内部全静默；延时二次清理规避取消瞬间的在途写入竞态
      if (task?.kind === 'vod' || rt?.kind === 'vod') {
        const vodArtifactsRef = {
          jobId: id,
          ...(task?.filePath ? {filePath: task.filePath} : {}),
        };
        void deleteVodJobArtifacts(vodArtifactsRef).catch(() => undefined);
        setTimeout(() => {
          void deleteVodJobArtifacts(vodArtifactsRef).catch(() => undefined);
        }, 800);
      }
      dispatch({type: 'DL_REMOVE', id});
      pumpRef.current();
    },
    [cancelRuntime],
  );

  /* ---------- 离线播放：已完成音乐任务用全局 <Video> 播放本地文件 ---------- */
  const playLocalDownload = useCallback(
    (taskId: string): void => {
      void (async () => {
        const st = stateRef.current;
        const task = st.tasks.find(t => t.id === taskId);
        if (!task || task.kind !== 'music') {
          showToast('该任务不支持本地播放', 'danger');
          return;
        }
        if (task.status !== 'done' || !task.filePath) {
          showToast('文件尚未下载完成', 'danger');
          return;
        }
        const exists = await fileExists(task.filePath);
        if (!exists) {
          dispatch({
            type: 'DL_UPDATE',
            id: taskId,
            patch: {
              status: 'error',
              speed: '',
              error: '本地文件已不存在，可重试重新下载',
            },
          });
          showToast('本地文件已丢失，请重新下载', 'danger');
          return;
        }
        const seedSong = task.seed?.song;
        const parts = task.title.split(' · ');
        const title = seedSong?.title ?? parts[0] ?? task.title;
        const artist =
          task.artist ??
          seedSong?.artist ??
          (parts.length > 1 ? parts.slice(1).join(' · ') : '未知艺术家');
        const song: UnifiedSong = {
          id: `local-${task.id}`,
          platform: '本地文件',
          title,
          artist,
          duration: seedSong?.duration,
          durationText: seedSong?.durationText,
          cover: seedSong?.cover ?? title,
          coverRemote: seedSong?.coverRemote,
          badge: '本地文件',
        };
        const track: RemoteTrack = {
          song,
          url: `file://${task.filePath}`,
          pluginName: '本地文件',
          local: true,
        };
        // 本地下载曲目同样经全局 Video 播放：高频进度先归零，onLoad 后写时长
        playbackProgress.reset(0);
        dispatch({type: 'REMOTE_PLAY', track, queue: [], queueIndex: -1});
        addHistory({
          type: 'music',
          id: `music:${song.id}`,
          title: song.title,
          sub: `${song.artist} · 本地文件`,
          cover: song.cover,
        });
        showToast(`正在播放本地文件：${song.title}`, 'music');
      })().catch(err => {
        showToast(
          `本地播放失败：${err instanceof Error ? err.message : String(err)}`,
          'danger',
        );
      });
    },
    [addHistory],
  );

  /* ---------- 歌单真实曲目播放（远程种子 / 本地文件 / mock 回退） ---------- */
  const playPlaylistTracks = useCallback(
    async (playlistId: string, startIndex = 0): Promise<void> => {
      const st = stateRef.current;
      const tracks = st.playlistTracks[playlistId] ?? [];
      const target = tracks[startIndex];
      if (!target) {
        showToast('歌单暂无可播放曲目', 'danger');
        return;
      }
      if (target.pluginId && target.raw) {
        const seeds: RemoteTrackSeed[] = [];
        let seedIndex = -1;
        tracks.forEach((t, i) => {
          if (!t.pluginId || !t.raw) return;
          if (i === startIndex) seedIndex = seeds.length;
          seeds.push({
            song: t.song,
            pluginId: t.pluginId,
            pluginName: t.pluginName ?? t.pluginId,
            raw: t.raw,
            quality: t.quality ?? 'standard',
          });
        });
        const seed = seeds[seedIndex];
        if (!seed) return;
        try {
          const stream = await resolveUrl(
            {pluginId: seed.pluginId, raw: seed.raw as HostSongRef['raw']},
            seed.quality ?? 'standard',
          );
          const nextTrack: RemoteTrack = {
            song: seed.song,
            url: stream.url,
            headers: stream.headers,
            userAgent: stream.userAgent,
            pluginId: seed.pluginId,
            pluginName: seed.pluginName,
            quality: seed.quality ?? 'standard',
            raw: seed.raw,
            resolvedBy: stream.resolvedBy,
            resolvedSource: stream.resolvedSource,
          };
          dispatch({
            type: 'REMOTE_PLAY',
            track: nextTrack,
            queue: seeds,
            queueIndex: seedIndex,
          });
          addHistory({
            type: 'music',
            id: `music:${seed.song.id}`,
            title: seed.song.title,
            sub: seed.song.artist,
            cover: seed.song.cover,
          });
          const label =
            stream.resolvedSource === 'lx'
              ? `LX 回退 ${stream.resolvedBy ?? ''}`.trim()
              : seed.pluginName;
          showToast(`开始播放：${seed.song.title} · ${label}`, 'music');
        } catch (err) {
          showToast(
            `取链失败：${err instanceof Error ? err.message : String(err)}`,
            'danger',
          );
        }
        return;
      }
      if (target.localPath) {
        const task = st.tasks.find(t => t.filePath === target.localPath);
        if (task) {
          playLocalDownload(task.id);
          return;
        }
        showToast('本地文件已不在下载列表中，请重新下载', 'danger');
        return;
      }
      // 无插件种子 / 本地文件的旧 mock 曲目：不再回退 ALL_SONGS 假队列
      showToast('该曲目暂无可用音源', 'danger');
    },
    [addHistory, playLocalDownload],
  );

  const playPlaylist = useCallback(
    (id: string) => {
      const tracks = stateRef.current.playlistTracks[id] ?? [];
      if (tracks.length === 0) {
        // 空歌单不回退播放 ALL_SONGS 假曲队列；UI 已有空态与按钮禁用
        console.info('[playlist] 歌单还是空的，取消播放', id);
        return;
      }
      void playPlaylistTracks(id, 0);
    },
    [playPlaylistTracks],
  );

  const updateSettings = useCallback(
    (patch: Partial<DownloadSettings>) =>
      dispatch({type: 'DL_UPDATE_SETTINGS', patch}),
    [],
  );
  const clearHistory = useCallback(() => dispatch({type: 'HISTORY_CLEAR'}), []);

  // 歌单计数单一事实源：真实曲目映射长度（不再返回 mock 的 128 等假基数）
  const getPlaylistCount = useCallback(
    (id: string) => (state.playlistTracks[id] ?? []).length,
    [state.playlistTracks],
  );

  const getPlaylistTracks = useCallback(
    (playlistId: string): PlaylistTrack[] =>
      state.playlistTracks[playlistId] ?? [],
    [state.playlistTracks],
  );

  const playlists = useMemo(
    () => [...PLAYLISTS, ...state.customPlaylists],
    [state.customPlaylists],
  );

  /* ---------- 远程音源 Video source（headers 仅在非空时附加） ---------- */
  const audioSource = useMemo(() => {
    const track = state.remoteTrack;
    if (!track) return null;
    const src: {uri: string; headers?: Record<string, string>} = {
      uri: track.url,
    };
    if (track.headers && Object.keys(track.headers).length > 0) {
      src.headers = track.headers;
    }
    return src;
  }, [state.remoteTrack]);

  const value = useMemo<AppStoreValue>(
    () => ({
      ...state,
      playlists,
      mineIds: MINE_IDS,
      getPlaylistCount,
      getPlaylistTracks,
      playTrack,
      togglePlay,
      nextTrack,
      prevTrack,
      seek,
      stopPlayer,
      playPlaylist,
      playPlaylistTracks,
      playRemoteTrack,
      playRemoteSeedAt,
      nextRemoteTrack,
      prevRemoteTrack,
      retryRemoteTrack,
      toggleShuffle,
      toggleRepeat,
      createPlaylist,
      addToPlaylist,
      addTrackToPlaylist,
      removeTrackFromPlaylist,
      toggleFav,
      addDownload,
      startDownload,
      downloadVod,
      downloadMusic,
      downloadChapter,
      playLocalDownload,
      pauseTask,
      resumeTask,
      removeTask,
      updateSettings,
      addHistory,
      clearHistory,
    }),
    [
      state,
      playlists,
      getPlaylistCount,
      getPlaylistTracks,
      playTrack,
      togglePlay,
      nextTrack,
      prevTrack,
      seek,
      stopPlayer,
      playPlaylist,
      playPlaylistTracks,
      playRemoteTrack,
      playRemoteSeedAt,
      nextRemoteTrack,
      prevRemoteTrack,
      retryRemoteTrack,
      toggleShuffle,
      toggleRepeat,
      createPlaylist,
      addToPlaylist,
      addTrackToPlaylist,
      removeTrackFromPlaylist,
      toggleFav,
      addDownload,
      startDownload,
      downloadVod,
      downloadMusic,
      downloadChapter,
      playLocalDownload,
      pauseTask,
      resumeTask,
      removeTask,
      updateSettings,
      addHistory,
      clearHistory,
    ],
  );

  return (
    <AppStoreContext.Provider value={value}>
      {children}
      {/* 全局音频宿主：退到任意 Tab 仍持续播放；仅 remoteTrack 存在时挂载 */}
      {audioSource && state.remoteTrack ? (
        <Video
          key={`${state.remoteTrack.url}#${state.remoteReloadKey}`}
          source={audioSource}
          paused={!state.player.playing}
          repeat={state.repeatOne}
          style={styles.audioHost}
          onLoad={handleAudioLoad}
          onProgress={handleAudioProgress}
          onEnd={handleAudioEnd}
          onError={handleAudioError}
          progressUpdateInterval={500}
          playInBackground={false}
          preventsDisplaySleepDuringVideoPlayback
        />
      ) : null}
    </AppStoreContext.Provider>
  );
}

const styles = StyleSheet.create({
  audioHost: {
    position: 'absolute',
    width: 1,
    height: 1,
    opacity: 0,
  },
});

/* ============================== Hook ============================== */

export function useAppStore(): AppStoreValue {
  const ctx = useContext(AppStoreContext);
  if (!ctx) {
    throw new Error('useAppStore 必须在 <AppStoreProvider> 内使用');
  }
  return ctx;
}

export {AppStoreContext};
