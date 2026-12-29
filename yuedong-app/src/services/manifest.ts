/**
 * 悦动三界 · 服务器源清单客户端（纯 TS，无 RN 原生依赖）
 *
 * 对应 server/sources_manifest.json：APK 不内置任何源，启动后从部署域名拉取
 * 清单，再按 entries 中的路径按需请求 vod/live/book/music 各域的已验证源文件。
 *
 * 默认地址指向已部署服务器（2026-12-28）：
 *   https://api.vip8pro.dpdns.org/sources/sources_manifest.json
 * 用户可在 App「我的 → 源服务器」覆盖该地址并持久化；网络失败/超时返回 null，
 * 调用方回退离线兜底数据。若仍使用 YOUR-DOMAIN 占位域名则不会发起真实请求。
 */

/** 清单默认地址（已部署服务器；用户可在「我的」页覆盖） */
export const DEFAULT_MANIFEST_URL =
  'https://api.vip8pro.dpdns.org/sources/sources_manifest.json';

/**
 * 各域已验证源文件相对路径（与 manifest.entries 对齐）。
 * App 端拼 manifest.baseUrl（或本常量所在目录）后拉取。
 */
export const SOURCE_FILES = {
  /** maccms 采集接口（ac=videolist 列表/搜索/详情） */
  vod: '/vod/maccms_verified.json',
  /** TVBox type=1 sites 片段 */
  vodTvboxSites: '/vod/tvbox_sites_type1.json',
  /** m3u / txt 直播列表 */
  live: '/live/live_verified.json',
  /** Legado 书源：304 个关键词命中 */
  bookRecommended: '/book/book_sources_hit.json',
  /** Legado 书源：709 个已验证 */
  bookExtended: '/book/book_sources_verified.json',
  /** 音乐源总清单（LX / MusicFree 原始格式备份） */
  music: '/music/music_sources.json',
  /** 24 个统一音乐插件清单（yuedong-music-plugin/1） */
  unifiedMusicPlugins: '/plugins-unified/plugins_manifest.json',
} as const;

export type SourceFileKey = keyof typeof SOURCE_FILES;

/* ------------------------------ 清单类型 ------------------------------ */
/* 服务器 JSON 允许携带额外字段，统一加索引签名保持宽松读取。 */

export interface ManifestVodEntry {
  list: string;
  tvboxSites?: string;
  count?: number;
  format?: string;
  [key: string]: unknown;
}

export interface ManifestLiveEntry {
  list: string;
  count?: number;
  format?: string;
  [key: string]: unknown;
}

export interface ManifestBookEntry {
  recommended: string;
  extended?: string;
  countRecommended?: number;
  countExtended?: number;
  format?: string;
  [key: string]: unknown;
}

export interface ManifestMusicLxPlugin {
  id: string;
  name: string;
  url: string;
  [key: string]: unknown;
}

export interface ManifestMusicFreePlugin {
  name: string;
  url: string;
  [key: string]: unknown;
}

export interface ManifestMusicEntry {
  manifest?: string;
  lx?: ManifestMusicLxPlugin[];
  musicfree?: {
    desc?: string;
    plugins?: ManifestMusicFreePlugin[];
    [key: string]: unknown;
  };
  format?: string;
  unifiedPlugins?: string;
  recommendedInterface?: string;
  [key: string]: unknown;
}

export interface SourcesManifestEntries {
  vod?: ManifestVodEntry;
  live?: ManifestLiveEntry;
  book?: ManifestBookEntry;
  music?: ManifestMusicEntry;
  [key: string]: unknown;
}

export interface SourcesManifest {
  /** 清单结构版本（当前文件为 1） */
  version?: number;
  updatedAt?: string;
  testedWith?: Record<string, string>;
  note?: string;
  /** 源文件根地址，如 https://YOUR-DOMAIN/sources */
  baseUrl?: string;
  entries: SourcesManifestEntries;
  /** 未通过验证的源统计（服务器不下发 failed/ 目录） */
  failed?: Record<string, unknown>;
  [key: string]: unknown;
}

/* ------------------------------ 客户端 ------------------------------ */

export interface ManifestClientOptions {
  /** 请求超时，默认 8000ms */
  timeoutMs?: number;
  /** 可选外部 AbortSignal（与内部超时联动） */
  signal?: AbortSignal;
  /** 可选自定义 fetch（测试 / RN 特殊环境注入） */
  fetchImpl?: typeof fetch;
}

/**
 * 源清单客户端。用法：
 *   const client = new ManifestClient('https://cdn.example.com/sources/sources_manifest.json');
 *   const manifest = await client.load();
 *   if (manifest) { const vod = await client.fetchJson(manifest.entries.vod.list); }
 */
export class ManifestClient {
  readonly manifestUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(manifestUrl: string = DEFAULT_MANIFEST_URL, timeoutMs = 8000) {
    this.manifestUrl = manifestUrl;
    this.timeoutMs = timeoutMs;
    this.fetchImpl = fetch;
  }

  /** 拉取并解析 sources_manifest.json；任何失败均返回 null（调用方回退 mock） */
  async load(options?: ManifestClientOptions): Promise<SourcesManifest | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options?.timeoutMs ?? this.timeoutMs);
    const externalSignal = options?.signal;
    const onExternalAbort = (): void => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) controller.abort();
      else externalSignal.addEventListener('abort', onExternalAbort);
    }
    const doFetch = options?.fetchImpl ?? this.fetchImpl;
    try {
      const res = await doFetch(this.manifestUrl, {
        method: 'GET',
        signal: controller.signal,
        headers: {Accept: 'application/json'},
      });
      if (!res.ok) return null;
      const json = (await res.json()) as SourcesManifest;
      if (!json || typeof json !== 'object' || !json.entries) return null;
      return json;
    } catch {
      // 网络错误 / 超时 abort / JSON 解析失败：静默回退
      return null;
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  }

  /**
   * 把清单中的相对路径（如 /vod/maccms_verified.json）解析为完整 URL。
   * 优先使用 manifest.baseUrl；未提供时回退到清单 URL 的同级目录。
   */
  resolveSourceUrl(path: string, manifest?: SourcesManifest | null): string {
    if (/^https?:\/\//i.test(path)) return path;
    const base =
      manifest?.baseUrl?.replace(/\/+$/, '') ||
      this.manifestUrl.replace(/\/[^/]*$/, '');
    return `${base}${path.startsWith('/') ? path : `/${path}`}`;
  }

  /** 拉取任意已验证源 JSON（相对路径会按 manifest.baseUrl 解析）；失败返回 null */
  async fetchJson<T = unknown>(
    path: string,
    manifest?: SourcesManifest | null,
    options?: ManifestClientOptions,
  ): Promise<T | null> {
    const url = this.resolveSourceUrl(path, manifest);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options?.timeoutMs ?? this.timeoutMs);
    try {
      const res = await (options?.fetchImpl ?? this.fetchImpl)(url, {
        method: 'GET',
        signal: controller.signal,
        headers: {Accept: 'application/json'},
      });
      if (!res.ok) return null;
      return (await res.json()) as T;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}

/** 函数式快捷入口：拉取清单，失败返回 null */
export async function loadSourcesManifest(
  baseUrl?: string,
  options?: ManifestClientOptions,
): Promise<SourcesManifest | null> {
  const url = baseUrl
    ? baseUrl.endsWith('.json')
      ? baseUrl
      : `${baseUrl.replace(/\/+$/, '')}/sources_manifest.json`
    : DEFAULT_MANIFEST_URL;
  return new ManifestClient(url).load(options);
}
