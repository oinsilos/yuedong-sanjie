/**
 * 悦动三界 · 全局契约类型
 * 三个协作代理共同依赖：领域模型 + 导航 ParamList。
 * 修改本文件需同步通知所有屏幕代理。
 */
import type {NavigatorScreenParams} from '@react-navigation/native';
import type {VodEpisode, VodLine} from '../services/vodApi';
import type {
  BookInfo,
  ChapterItem,
  LegadoSource,
} from '../services/book/engine';

/** 阅读器真实书源参数（由书斋在线搜索结果传入） */
export interface ReaderBookParam {
  /** 完整 Legado 书源（含规则，由服务器下发） */
  source: LegadoSource;
  bookUrl: string;
  name: string;
  author?: string;
  coverUrl?: string;
  intro?: string;
  kind?: string;
  /** 可选：已加载的目录与详情（缺省时阅读器自行 openBook） */
  chapters?: ChapterItem[];
  info?: BookInfo;
  startChapterIndex?: number;
}

/* ============================== 导航 ============================== */

export type TabKey = 'home' | 'vod' | 'music' | 'book' | 'me';

export type MainTabParamList = {
  home: undefined;
  vod: undefined;
  music: undefined;
  book: undefined;
  me: undefined;
};

export type RootStackParamList = {
  /** 底部 Tab 容器 */
  Main: NavigatorScreenParams<MainTabParamList> | undefined;
  Search: undefined;
  VodDetail: {
    /** mock 片库下标 / 'hero' / 真实结果 'live:<vod_id>' */
    idx: string | number;
    /** 真实 maccms vod_id（来自搜索或 hero 真实解析） */
    vodId?: string | number;
    /** 真实采集源 api（配合 vodId 读取缓存并请求详情） */
    sourceApi?: string;
    /** 真实标题（缓存未命中时展示 / 按标题重新解析） */
    title?: string;
  };
  VodPlayer: {
    /** 剧名（仅剧名，不含集名；集名由 epName/episodeTitle 表达） */
    title: string;
    cover?: string;
    isLive?: boolean;
    /** 当前集真实播放直链（m3u8 / mp4 / file://）；缺省时按 title 自动解析 */
    url?: string;
    /** 真实 maccms vod_id（历史聚合 id 与重新拉详情用） */
    vodId?: string | number;
    /** 采集源 api（历史续播重新拉详情用） */
    sourceApi?: string;
    /** 采集源名称（展示/旧链路兼容） */
    sourceName?: string;
    /** 全部真实线路（可序列化；选集抽屉与备用线路共用） */
    lines?: VodLine[];
    /** 当前线路下标（0 基，默认 0） */
    lineIndex?: number;
    /** 当前播放集下标（当前线路内 0 基，默认 0，自动 clamp） */
    epIndex?: number;
    /** 当前集集名（如「第02集」「夜航」），信息卡与历史写入用 */
    epName?: string;
    /** 当前线路总集数（选集面板「共 N 集」唯一来源） */
    totalCount?: number;
    /** 续播位置（秒）；仅同一集且 >5s 时 onLoad 后 seek */
    positionSec?: number;
    durationSec?: number;
    /**
     * @deprecated 旧参数：当前线路分集列表（等价 lines[lineIndex].episodes）。
     * 保留可选以兼容 Live/Downloads/Home 旧调用，播放器内部会补齐 index 并归一化。
     */
    episodes?: Array<VodEpisode | (Omit<VodEpisode, 'index'> & {index?: number})>;
  };
  MusicPlayer: undefined;
  /** idx 兼容旧 mock 示例阅读；book 存在时进入在线书源真实阅读 */
  Reader: {idx: number; book?: ReaderBookParam};
  Live: undefined;
  Playlists: {tab?: 'mine' | 'square'} | undefined;
  PlaylistDetail: {id: string};
  Downloads: {tab?: 'ing' | 'done' | 'set'} | undefined;
  History: {tab?: 'all' | 'vod' | 'music' | 'book'} | undefined;
  /** 关于悦动三界：源服务器 / 软件更新入口 / 每日巡检 */
  About: undefined;
};

/* ============================== 音乐 ============================== */

/** 远程插件音源播放信息（MusicFree 插件 / LX 回退 resolveUrl 取链结果） */
export interface RemoteTrack {
  song: UnifiedSong;
  url: string;
  headers?: Record<string, string>;
  userAgent?: string;
  pluginId?: string;
  pluginName?: string;
  quality?: string;
  /** 原始插件歌曲对象（重试取链时使用） */
  raw?: unknown;
  /** 实际取链成功的插件 id（如 mf-03 / lx-fish） */
  resolvedBy?: string;
  /** 取链来源：MusicFree 插件或 LX 回退 */
  resolvedSource?: 'musicfree' | 'lx';
  /** 本地已下载文件播放（file:// 路径；非插件音源） */
  local?: boolean;
}

/** 远程插件队列条目（搜索结果尚未取链；切歌 / 队列切换时再 resolveUrl） */
export interface RemoteTrackSeed {
  song: UnifiedSong;
  pluginId: string;
  pluginName: string;
  raw: unknown;
  quality?: string;
}

export type RemotePlaybackStatus = 'idle' | 'loading' | 'ready' | 'error';

/** 统一歌曲模型（MusicFree / LX / mock 均收敛到此结构） */
export interface UnifiedSong {
  /** 全局唯一 ID；mock 为 `song-<index>` */
  id: string;
  /** 来源平台标识：网易 / 酷我 / B站 … */
  platform?: string;
  title: string;
  artist: string;
  /** 时长（秒），播放器进度使用 */
  duration?: number;
  /** 原始时长文本，如 "04:29" */
  durationText?: string;
  /** 本地/生成封面标识（Cover 组件 seed） */
  cover?: string;
  /** 远程封面 URL（text_to_image 占位，未来真实图） */
  coverRemote?: string;
  /** 角标文案：网易/酷我/Live/影视OST… */
  badge?: string;
  /** 多源 ID（MusicFree/LX 插件扩展用） */
  ids?: Record<string, string | number>;
}

/* ============================== 影视 / 直播 ============================== */

export interface VodItem {
  /** 片库下标（点击 VodDetail 时传 idx）；hero 可用 'hero' */
  idx?: number | string;
  title: string;
  /** 副标题，如 "剧情 · 2026" */
  sub?: string;
  /** 角标：热播/新剧/更新/独播/高分/live… */
  tag?: string;
  /** Cover 生成器 seed（默认取 title） */
  cover?: string;
  /** 原型中的 text_to_image 远程 URL，仅作未来真实图占位 */
  coverRemote?: string;
}

export interface ContinueWatching {
  title: string;
  /** 如 "第03集 夜航" / "E412" */
  ep: string;
  /** 0-100 */
  progress: number;
  cover?: string;
  coverRemote?: string;
}

export interface VodSource {
  name: string;
  api: string;
  total: number;
}

export interface LiveChannel {
  name: string;
  group?: string;
  /** 台标字（1/5/6/湘/浙…） */
  logo?: string;
}

export interface LiveSource {
  name: string;
  channels: number;
  url: string;
}

/* ============================== 书斋 ============================== */

export interface BookItem {
  title: string;
  author?: string;
  /** 分类，如 "玄幻 · 炼气" */
  cat?: string;
  /** 阅读进度 0-100 */
  progress?: number;
  /** 当前章节 */
  chapter?: string;
  /** 是否被书源关键词命中（显示「源命中」角标） */
  hit?: boolean;
  cover?: string;
  coverRemote?: string;
}

/* ============================== 音乐插件 / 源 ============================== */

export type MusicPluginOrigin = 'musicfree' | 'lx';

export interface MusicPlugin {
  /** unified 清单中的稳定 id，如 mf-01 / lx-doubao；旧分组数据可能缺失 */
  id?: string;
  name: string;
  /** musicfree 单项的平台名 */
  platform?: string;
  /** lx 插件支持的平台码 wy/tx/kw/kg */
  platforms?: string[];
  /** musicfree 示例曲目 */
  sample?: string;
  origin?: MusicPluginOrigin;
  verified?: boolean;
}

/* ============================== 歌单 ============================== */

export type PlaylistKind = 'MUSIC' | 'DISC';

export interface Playlist {
  id: string;
  name: string;
  owner?: string;
  /** 展示曲目数（计数被本地覆盖时以 store.counts 为准） */
  count: number;
  /** 原型封面色调索引 0-5（对应 Cover 调色板） */
  tone?: number;
  kind?: PlaylistKind;
  desc?: string;
  /** 用户自建 */
  custom?: boolean;
}

/** 歌单内真实曲目（可来自在线搜索/插件播放，或已完成下载的本地文件） */
export interface PlaylistTrack {
  song: UnifiedSong;
  pluginId?: string;
  pluginName?: string;
  raw?: unknown;
  quality?: string;
  /** 已完成下载的本地文件绝对路径（离线播放） */
  localPath?: string;
}

/* ============================== 下载 ============================== */

export type DownloadKind = 'vod' | 'music' | 'book';
export type DownloadStatus = 'ing' | 'pause' | 'done' | 'error';

export interface DownloadTask {
  id: string;
  kind: DownloadKind;
  title: string;
  sub?: string;
  /** 0-100 */
  progress: number;
  /** 速率文本，如 "1.8 MB/s"；暂停时为 "已暂停"；完成时为空 */
  speed?: string;
  status: DownloadStatus;
  /** 体积文本，如 "128 MB" / "—" */
  size?: string;
  /** 真实落盘任务（false/缺省为模拟演示任务） */
  real?: boolean;
  /** 真实下载源地址（音频直链） */
  url?: string;
  /** 下载请求头（User-Agent / Referer 等，应对防盗链） */
  headers?: Record<string, string>;
  /** 实际落盘文件名（含扩展名，重试/恢复用） */
  fileName?: string;
  /** 完成后本地文件绝对路径 */
  filePath?: string;
  /** 完成后文件字节数 */
  sizeBytes?: number;
  /** 失败原因（status === 'error'） */
  error?: string;
  /** 音乐任务艺术家（重建命名用） */
  artist?: string;
  /** 已下载字节（进度/续传/展示） */
  downloadedBytes?: number;
  /** 总字节（服务端 content-length，未知缺省） */
  totalBytes?: number;
  /** 排队中（并发队列等待） */
  queued?: boolean;
  /** 影视缓存分片进度 */
  segmentIndex?: number;
  segmentTotal?: number;
  /** 音乐任务关联的远程种子（重下/离线播放/歌单复用） */
  seed?: RemoteTrackSeed;
}

export type DownloadQuality = '标准' | '较高' | '无损';
export type DownloadNaming = 'title-artist' | 'artist-title' | 'title';

export interface DownloadSettings {
  quality: DownloadQuality;
  wifiOnly: boolean;
  lyrics: boolean;
  concurrent: 1 | 2 | 3;
  naming: DownloadNaming;
}

/* ============================== 历史 ============================== */

export type HistoryType = 'vod' | 'music' | 'book' | 'live';

export interface HistoryItem {
  id: string;
  type: HistoryType;
  /** 影视仅存剧名（不含集名），避免标题与副标题出现两个集数 */
  title: string;
  /** 展示用净化副标题（影视由 buildVodHistorySub 生成：第NN集 集名 · 看到 x%） */
  sub?: string;
  /** 右侧时间文案：刚刚/昨天/17:10/今天/本周… */
  time?: string;
  /** 0-100 整数进度（写入时由 positionSec/durationSec 实时计算并 clamp），存在时显示进度条 */
  progress?: number;
  cover?: string;
  /** 可选真实远程封面 URL（若写入方单独保留远程封面） */
  coverRemote?: string;
  /** 跳转目标下标（对应各域 mock 数组下标） */
  idx?: number;
  /** 真实记录写入时间（ms） */
  ts?: number;
  /** 同 ts 的语义别名（统一契约字段，新写入同时填充） */
  updatedAt?: number;
  /** 影视：当前集在所选线路内的 0 基下标 */
  epIndex?: number;
  /** 影视：当前集集名（如「第02集」「夜航」） */
  epName?: string;
  /** 影视：当前线路 0 基下标 */
  lineIndex?: number;
  /** 影视：续播位置（秒），续播 seek 唯一依据 */
  positionSec?: number;
  /** 影视：总时长（秒，来自播放器 onLoad/onProgress 真实 duration） */
  durationSec?: number;
  /** 真实记录标记（false/缺省为 mock 初始历史） */
  real?: boolean;
  /** 真实记录跳转参数（缺省按旧 mock idx 跳转） */
  nav?: {
    vodId?: string | number;
    sourceApi?: string;
    title?: string;
    cover?: string;
    url?: string;
    isLive?: boolean;
    epIndex?: number;
    epName?: string;
    lineIndex?: number;
    totalCount?: number;
    positionSec?: number;
    durationSec?: number;
    /** 旧参数：当前线路分集 */
    episodes?: Array<VodEpisode | (Omit<VodEpisode, 'index'> & {index?: number})>;
    lines?: VodLine[];
  };
}

/* ============================== 聚合数据 ============================== */

export interface MockCounts {
  date?: string;
  tests?: Record<string, string>;
  vod_verified: number;
  live_verified: number;
  book_verified: number;
  book_hit: number;
  book_by_set?: Record<
    string,
    {total: number; verified: number; hitKeyword: number}
  >;
  lx_verified: number;
  musicfree_verified: number;
  music_delivery?: string;
  delivery?: string;
  server_manifest?: string;
  failed_vod: number;
  failed_live: number;
  failed_lx: number;
  failed_musicfree: number;
  unified_music_plugins?: {
    dir: string;
    contract: string;
    total: number;
    passedLatest: number;
    note?: string;
  };
}

export interface MockData {
  generatedAt: string;
  counts: MockCounts;
  vodSources: VodSource[];
  liveSources: LiveSource[];
  musicPlugins: {
    musicfree: MusicPlugin[];
    lx: MusicPlugin[];
    unified: MusicPlugin[];
  };
  failed: {vod: number; live: number; musicfree: number; lx: number};
  bookTop: string[];
  hero: {
    title: string;
    meta: string;
    episodes: number;
    source: string;
    badge: string;
    backdrop: string;
  };
  continueWatching: ContinueWatching[];
  films: VodItem[];
  tracks: UnifiedSong[];
  books: BookItem[];
  liveChannels: LiveChannel[];
}

/* ============================== Store 状态 ============================== */

export interface PlayerState {
  queue: UnifiedSong[];
  index: number;
  playing: boolean;
  /** 当前播放秒数 */
  current: number;
  /** 总时长秒数 */
  duration: number;
}

export interface PlaylistStoreState {
  /** 歌单内曲目计数覆盖：playlistId -> count */
  counts: Record<string, number>;
  /** 收藏的歌单 id */
  favs: string[];
  /** 用户自建歌单 */
  custom: Playlist[];
}
