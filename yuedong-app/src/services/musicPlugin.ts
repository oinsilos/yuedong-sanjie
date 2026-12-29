/**
 * 悦动三界 · 统一音源插件接口契约（yuedong-music-plugin/1）
 *
 * 移植自 server/plugins-unified/types/music-plugin.d.ts。
 * 所有音源（MusicFree / LX / 原生）改写成实现此接口的插件包；
 * App 宿主只认这一套，搜索可并行调用所有 search 插件，取链按平台选择 resolve 插件。
 *
 * 落地说明（当前 scaffold 仅类型契约，不含加载器实现）：
 * - 24 个统一插件包位于 server/plugins-unified/{musicfree,lx}/
 *   （mf-01..mf-17 共 17 个 MusicFree 改写插件；lx-allinone/fish/doubao/hyw/qdy/qingliang/jiexiang 共 7 个）。
 * - App 端未来方案：
 *   1) MusicFree 插件：接入 Musicgo / MusicFree 的 React Native 宿主与 JS 引擎，
 *      加载 server/plugins-unified/musicfree/*.js（或原始 server/plugins/musicfree 脚本）；
 *   2) LX 插件：通过 QuickJS / react-native-quick-base64 等轻量 JS 运行时执行
 *      server/plugins-unified/lx/*.js（LX 插件通常只实现 resolve）；
 *   3) 宿主实现下方 MusicRegistry：并行 search、按 platform 路由 resolve、缓存 headers。
 * - 与 src/types/index.ts 的 UnifiedSong 区别：本文件是插件边界 DTO（ids 保留各源原始 ID），
 *   领域层统一模型见 @/types 的 UnifiedSong，宿主负责两者转换。
 *
 * 类型偏差说明：原 d.ts 中 ids 为开放键值记录（值类型为任意），按工程「不用 any
 * 绕过」红线改为 `Record<string, unknown>`；宿主读取 songmid/hash 等字段时自行收窄。
 */

export type Platform =
  | 'wy'
  | 'tx'
  | 'kw'
  | 'kg'
  | 'mg'
  | 'bilibili'
  | 'qishui'
  | '5sing'
  | 'missevan'
  | 'htqyy'
  | (string & {});

/** 跨插件统一歌曲模型；ids 保留各源原始标识（songmid/hash/musicItem 等） */
export interface UnifiedSong {
  id: string;
  platform: Platform;
  title: string;
  artist?: string;
  duration?: number;
  cover?: string;
  /** 原始标识，例如 { songmid, hash, strMediaMid, copyrightId, musicItem } */
  ids?: Record<string, unknown>;
}

export interface ResolveResult {
  url: string;
  headers?: Record<string, string>;
  userAgent?: string;
  quality?: string;
}

export interface LyricResult {
  lyric?: string;
  tlyric?: string;
}

/** 每个插件包 index.js 的导出必须满足此接口 */
export interface MusicPlugin {
  schema: 'yuedong-music-plugin/1';
  id: string;
  name: string;
  /** 改写前的来源格式 */
  origin: 'musicfree' | 'lx' | 'native';
  platforms: Platform[];
  /** search=可搜索；resolve=可取播放链；lyric=可取歌词。LX 插件通常只有 resolve */
  capabilities: Array<'search' | 'resolve' | 'lyric'>;
  /** 仅 search 类插件（17 个 MusicFree）实现 */
  search?(keyword: string, page?: number): Promise<UnifiedSong[]>;
  /** 所有插件实现；传入统一歌曲（含源原始 ids），返回可直接播放的 URL */
  resolve(song: UnifiedSong, quality?: string): Promise<ResolveResult>;
  getLyric?(song: UnifiedSong): Promise<LyricResult | null>;
}

/** 一次聚合搜索的单插件命中结果 */
export interface PluginSearchResult {
  pluginId: string;
  songs: UnifiedSong[];
}

/** resolve 成功结果（附带实际命中的插件 id） */
export interface RegistryResolveResult extends ResolveResult {
  pluginId: string;
}

/**
 * 宿主注册表：搜索可并行调用所有 search 插件；
 * 取链按歌曲 platform 选择支持该平台的 resolve 插件（如 LX 聚合源）。
 */
export interface MusicRegistry {
  search(
    keyword: string,
    opts?: {page?: number; pluginIds?: string[]},
  ): Promise<PluginSearchResult[]>;
  resolve(
    song: UnifiedSong,
    opts?: {preferPluginIds?: string[]; quality?: string},
  ): Promise<RegistryResolveResult>;
}
