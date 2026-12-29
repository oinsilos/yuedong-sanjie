/**
 * 悦动三界 · 远程源中心（纯 TS + fetch + AsyncStorage，无 RN 原生依赖）
 *
 * 所有源都不内置在 APK：用户/部署方在「我的」页配置服务器清单地址
 * （sources_manifest.json），本模块负责：
 *   1) 清单地址持久化（ydsj_server_v1），未配置时回退 DEFAULT_MANIFEST_URL 占位；
 *   2) 拉取清单（8s 超时）并缓存到内存 + AsyncStorage（ydsj_manifest_cache_v1）；
 *   3) 按 manifest.entries 解析各域源文件：影视 / 直播 / 书源 / 统一插件清单；
 *   4) 按需拉取单个统一插件包（plugin.json + index.js + vendor.js）。
 *
 * 占位域名（YOUR-DOMAIN）不会发起任何真实网络请求，直接返回 null 并给出
 * 「请先在「我的」页配置服务器地址」状态；HTTP 非 2xx / 超时 / JSON 解析失败
 * 均写入同步状态，由调用方降级到内联兜底并明确标注。
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import {DEFAULT_MANIFEST_URL, SOURCE_FILES} from './manifest';
import type {SourcesManifest} from './manifest';

export {DEFAULT_MANIFEST_URL};
export type {SourcesManifest};

/* ============================== 常量 / 存储键 ============================== */

/** 服务器清单地址持久化键：{manifestUrl: string} */
export const SERVER_CONFIG_STORAGE_KEY = 'ydsj_server_v1';
/** 清单成功拉取后的离线缓存键：{manifestUrl, fetchedAt, manifest} */
export const MANIFEST_CACHE_STORAGE_KEY = 'ydsj_manifest_cache_v1';
/**
 * 各域源定义持久化键：{manifestUrl, fetchedAt, domains:{vod,live,
 * bookRecommended,bookExtended,musicPlugins}}。读取时校验 manifestUrl，
 * 与当前服务器不一致即视为无缓存（切换服务器无需主动删键）。
 */
export const DOMAIN_CACHE_STORAGE_KEY = 'ydsj_domain_cache_v1';
/** 单个统一插件包缓存键前缀：ydsj_plugin_<id> */
export const PLUGIN_STORAGE_PREFIX = 'ydsj_plugin_';
/** 清单/域文件默认请求超时（ms） */
export const FETCH_TIMEOUT_MS = 8000;
/** 书源大文件（推荐 3MB / 扩展 8MB）请求超时（ms） */
const BOOK_FETCH_TIMEOUT_MS = 20000;

const PLACEHOLDER_MESSAGE = '请先在「我的」页配置服务器地址';

/* ============================== 类型 ============================== */

export interface ServerConfig {
  /** 当前生效的清单地址（已保存值或默认占位） */
  manifestUrl: string;
  /** 是否仍为 YOUR-DOMAIN 占位地址（true 时不发起网络请求） */
  isPlaceholder: boolean;
}

export interface VodSourceRemote {
  name: string;
  api: string;
  total?: number;
  verifiedTitle?: string;
  search?: boolean;
  episodes?: number;
  verified?: boolean;
}

export interface LiveSourceRemote {
  name: string;
  url: string;
  channels?: number;
  probeOk?: number;
  probeTotal?: number;
  verified?: boolean;
}

export interface BookSourceRemote {
  name: string;
  url: string;
  enabled?: boolean;
  comment?: string;
}

export interface UnifiedPlugin {
  id: string;
  name: string;
  origin: string;
  dir: string;
  entry: string;
  platforms: string[];
  capabilities: string[];
  tested?: Record<string, unknown>;
  unifiedVerified?: boolean;
  [key: string]: unknown;
}

export interface UnifiedPluginsManifest {
  schema?: string;
  version?: number;
  updatedAt?: string;
  testedWith?: unknown;
  note?: string;
  pluginCount?: number;
  plugins: UnifiedPlugin[];
  unifiedVerification?: unknown;
  [key: string]: unknown;
}

export interface SyncCounts {
  vod: number;
  live: number;
  bookRecommended: number;
  bookExtended: number;
  musicPlugins: number;
}

export interface SyncState {
  status: 'idle' | 'ok' | 'error';
  at?: number;
  message?: string;
  manifestUrl: string;
  baseUrl?: string;
  counts?: SyncCounts;
}

export interface PluginPackageFiles {
  'plugin.json'?: string;
  'index.js'?: string;
  'vendor.js'?: string;
  [fileName: string]: string | undefined;
}

export interface PluginPackageDownload {
  plugin: UnifiedPlugin;
  files: PluginPackageFiles;
  fetchedAt: number;
}

export interface LoadBookSourcesOptions {
  /** true 拉取扩展合集（709），默认推荐合集（304） */
  extended?: boolean;
  /** 仅返回前 N 条（完整结果仍会缓存） */
  limit?: number;
  force?: boolean;
}

/** 持久化的各域源定义集合（仅源元信息/规则摘要，不含内容数据） */
export interface DomainCacheData {
  vod?: VodSourceRemote[];
  live?: LiveSourceRemote[];
  bookRecommended?: BookSourceRemote[];
  bookExtended?: BookSourceRemote[];
  musicPlugins?: UnifiedPluginsManifest;
}

/** ydsj_domain_cache_v1 存储结构 */
export interface DomainCachePayload {
  manifestUrl: string;
  fetchedAt: number;
  domains: DomainCacheData;
}

/** bootstrapSources 冷启动来源：cache=本地恢复，network=首次拉取，none=占位/失败 */
export interface BootstrapResult {
  origin: 'cache' | 'network' | 'none';
}

export type SyncStateListener = (state: SyncState) => void;

/* ============================== 模块状态 ============================== */

let configLoaded = false;
let currentManifestUrl: string = DEFAULT_MANIFEST_URL;
let manifestCache: SourcesManifest | null = null;
let manifestCacheUrl: string | null = null;
let inflightManifest: {url: string; promise: Promise<SourcesManifest | null>} | null = null;
let syncState: SyncState = {status: 'idle', manifestUrl: DEFAULT_MANIFEST_URL};
const listeners = new Set<SyncStateListener>();

let vodSourcesCache: VodSourceRemote[] | null = null;
let liveSourcesCache: LiveSourceRemote[] | null = null;
let bookRecommendedCache: BookSourceRemote[] | null = null;
let bookExtendedCache: BookSourceRemote[] | null = null;
let unifiedPluginsCache: UnifiedPluginsManifest | null = null;

/** 域源定义的 AsyncStorage 持久化镜像（懒加载一次，写时更新） */
let domainStore: DomainCachePayload | null = null;
let domainStorePromise: Promise<DomainCachePayload | null> | null = null;

function setSyncState(next: SyncState): void {
  syncState = next;
  listeners.forEach(listener => {
    try {
      listener(syncState);
    } catch {
      // 单个监听者异常不影响其他监听者
    }
  });
}

function resetDomainCaches(): void {
  vodSourcesCache = null;
  liveSourcesCache = null;
  bookRecommendedCache = null;
  bookExtendedCache = null;
  unifiedPluginsCache = null;
}

/* ====================== 域源定义持久化（冷启动恢复） ====================== */

/** 懒加载域缓存存储；解析失败/无键返回 null，不抛异常 */
function loadDomainStore(): Promise<DomainCachePayload | null> {
  if (domainStore) return Promise.resolve(domainStore);
  if (!domainStorePromise) {
    domainStorePromise = (async () => {
      try {
        const raw = await AsyncStorage.getItem(DOMAIN_CACHE_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as DomainCachePayload;
        if (
          !parsed ||
          typeof parsed !== 'object' ||
          typeof parsed.manifestUrl !== 'string' ||
          !parsed.domains ||
          typeof parsed.domains !== 'object'
        ) {
          return null;
        }
        domainStore = parsed;
        return parsed;
      } catch {
        return null;
      }
    })();
  }
  return domainStorePromise;
}

/**
 * 读取当前服务器地址对应的某域持久化缓存：
 * manifestUrl 不匹配（如切换过服务器）一律视为无缓存。
 */
async function readPersistedDomain<K extends keyof DomainCacheData>(
  key: K,
): Promise<NonNullable<DomainCacheData[K]> | null> {
  const store = await loadDomainStore();
  if (!store || store.manifestUrl !== currentManifestUrl) return null;
  const value = store.domains[key];
  return (value as NonNullable<DomainCacheData[K]> | undefined) ?? null;
}

/** 覆盖写入某域持久化缓存；地址变化时以新地址重建整个存储 */
async function writePersistedDomain<K extends keyof DomainCacheData>(
  key: K,
  value: NonNullable<DomainCacheData[K]>,
): Promise<void> {
  let store = domainStore;
  if (!store || store.manifestUrl !== currentManifestUrl) {
    store = {
      manifestUrl: currentManifestUrl,
      fetchedAt: Date.now(),
      domains: {},
    };
  }
  store.domains[key] = value;
  store.fetchedAt = Date.now();
  domainStore = store;
  try {
    await AsyncStorage.setItem(
      DOMAIN_CACHE_STORAGE_KEY,
      JSON.stringify(store),
    );
  } catch {
    // 持久化失败不影响内存缓存与本次使用
  }
}

/**
 * 从 ydsj_manifest_cache_v1 恢复清单到内存（不发网络请求）。
 * 仅当缓存中的 manifestUrl 与当前服务器地址一致且结构有效时返回 true。
 */
async function restoreManifestFromStorage(url: string): Promise<boolean> {
  try {
    const raw = await AsyncStorage.getItem(MANIFEST_CACHE_STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as {
      manifestUrl?: unknown;
      fetchedAt?: unknown;
      manifest?: SourcesManifest;
    };
    if (!parsed || parsed.manifestUrl !== url) return false;
    const manifest = parsed.manifest;
    if (
      !manifest ||
      typeof manifest !== 'object' ||
      !manifest.entries ||
      typeof manifest.entries !== 'object'
    ) {
      return false;
    }
    manifestCache = manifest;
    manifestCacheUrl = url;
    const at =
      typeof parsed.fetchedAt === 'number' && parsed.fetchedAt > 0
        ? parsed.fetchedAt
        : Date.now();
    // 恢复后「我的」「首页」直接展示上次同步状态，无需等待网络
    setSyncState({
      status: 'ok',
      at,
      manifestUrl: url,
      baseUrl:
        typeof manifest.baseUrl === 'string' ? manifest.baseUrl : undefined,
      counts: extractCounts(manifest),
    });
    return true;
  } catch {
    return false;
  }
}

/** 从域缓存恢复各域内存缓存（仅恢复与 url 匹配的存储） */
async function restoreDomainCachesFromStorage(url: string): Promise<void> {
  const store = await loadDomainStore();
  if (!store || store.manifestUrl !== url) return;
  const domains = store.domains ?? {};
  if (Array.isArray(domains.vod) && domains.vod.length > 0) {
    vodSourcesCache = domains.vod;
  }
  if (Array.isArray(domains.live) && domains.live.length > 0) {
    liveSourcesCache = domains.live;
  }
  if (
    Array.isArray(domains.bookRecommended) &&
    domains.bookRecommended.length > 0
  ) {
    bookRecommendedCache = domains.bookRecommended;
  }
  if (Array.isArray(domains.bookExtended) && domains.bookExtended.length > 0) {
    bookExtendedCache = domains.bookExtended;
  }
  if (
    domains.musicPlugins &&
    Array.isArray(domains.musicPlugins.plugins) &&
    domains.musicPlugins.plugins.length > 0
  ) {
    unifiedPluginsCache = domains.musicPlugins;
  }
}

/* ============================== 地址工具 ============================== */

/** 占位/空地址：不发起真实请求 */
export function isPlaceholderManifestUrl(url?: string | null): boolean {
  const value = (url ?? '').trim();
  if (!value) return true;
  return /YOUR-DOMAIN/i.test(value);
}

/**
 * 归一化清单地址：
 * - 空字符串回退默认占位；
 * - 传入目录（如 https://host/sources 或 https://host/sources/）自动补 sources_manifest.json；
 * - 已以 .json 结尾则原样保留。
 */
export function normalizeManifestUrl(input: string): string {
  const raw = (input ?? '').trim();
  if (!raw) return DEFAULT_MANIFEST_URL;
  if (!/^https?:\/\//i.test(raw)) return raw;
  if (/\.json(\?|#|$)/i.test(raw)) return raw;
  return `${raw.replace(/\/+$/, '')}/sources_manifest.json`;
}

/* ============================== 服务器配置 ============================== */

/** 读取已保存的清单地址；未配置时回退 DEFAULT_MANIFEST_URL */
export async function getServerConfig(): Promise<ServerConfig> {
  if (!configLoaded) {
    try {
      const raw = await AsyncStorage.getItem(SERVER_CONFIG_STORAGE_KEY);
      if (raw) {
        let saved = '';
        try {
          const parsed: unknown = JSON.parse(raw);
          if (typeof parsed === 'string') {
            saved = parsed;
          } else if (parsed && typeof parsed === 'object') {
            const value = (parsed as {manifestUrl?: unknown}).manifestUrl;
            if (typeof value === 'string') saved = value;
          }
        } catch {
          // 兼容直接存纯 URL 文本
          saved = raw;
        }
        const normalized = saved.trim();
        if (normalized) currentManifestUrl = normalized;
      }
    } catch {
      // 读取失败：使用默认占位地址
    }
    configLoaded = true;
    if (syncState.status === 'idle' && syncState.manifestUrl !== currentManifestUrl) {
      syncState = {...syncState, manifestUrl: currentManifestUrl};
    }
  }
  return {
    manifestUrl: currentManifestUrl,
    isPlaceholder: isPlaceholderManifestUrl(currentManifestUrl),
  };
}

/** 保存清单地址并重置清单/域缓存（下次 fetchManifest 会请求新地址） */
export async function setManifestUrl(input: string): Promise<ServerConfig> {
  const next = normalizeManifestUrl(input);
  currentManifestUrl = next;
  configLoaded = true;
  manifestCache = null;
  manifestCacheUrl = null;
  inflightManifest = null;
  resetDomainCaches();
  setSyncState({status: 'idle', manifestUrl: next});
  try {
    await AsyncStorage.setItem(
      SERVER_CONFIG_STORAGE_KEY,
      JSON.stringify({manifestUrl: next}),
    );
  } catch {
    // 持久化失败不影响本次会话
  }
  return {
    manifestUrl: next,
    isPlaceholder: isPlaceholderManifestUrl(next),
  };
}

/**
 * 解析相对路径为完整 URL：
 * - 绝对 http(s) 地址原样返回；
 * - 优先使用 manifest.baseUrl（去掉末尾斜杠、合并重复斜杠）；
 * - 若 baseUrl 仍是 YOUR-DOMAIN 占位，则把实际 manifestUrl 去掉最后一段文件名作为 base，
 *   兼容「只改 App 内服务器地址、不编辑 manifest」的部署方式。
 */
export function resolveUrl(
  manifest: SourcesManifest | null | undefined,
  relPath: string,
): string {
  const path = (relPath ?? '').trim();
  if (!path) return '';
  if (/^https?:\/\//i.test(path)) return path;
  const normalizedPath = `/${path.replace(/^\/+/, '')}`;
  const rawBase =
    typeof manifest?.baseUrl === 'string' ? manifest.baseUrl.trim() : '';
  let base: string;
  if (
    rawBase &&
    !isPlaceholderManifestUrl(rawBase) &&
    /^https?:\/\//i.test(rawBase)
  ) {
    base = rawBase.replace(/\/+$/, '');
  } else {
    base = currentManifestUrl.replace(/\/[^/]*$/, '').replace(/\/+$/, '');
  }
  return `${base}${normalizedPath}`;
}

/* ============================== 基础请求 ============================== */

type RemoteFetchErrorCode = 'TIMEOUT' | 'NETWORK' | 'HTTP' | 'PARSE';

class RemoteFetchError extends Error {
  readonly code: RemoteFetchErrorCode;

  constructor(code: RemoteFetchErrorCode, message: string) {
    super(message);
    this.name = 'RemoteFetchError';
    this.code = code;
    Object.setPrototypeOf(this, RemoteFetchError.prototype);
  }
}

async function fetchTextWithTimeout(
  url: string,
  timeoutMs: number = FETCH_TIMEOUT_MS,
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let res: Response;
    try {
      res = await fetch(url, {
        method: 'GET',
        signal: controller.signal,
        headers: {Accept: 'application/json, text/plain, */*'},
      });
    } catch (err) {
      if (controller.signal.aborted) {
        throw new RemoteFetchError(
          'TIMEOUT',
          `请求超时（${Math.round(timeoutMs / 1000)}s）`,
        );
      }
      const msg = err instanceof Error ? err.message : String(err);
      throw new RemoteFetchError('NETWORK', `网络错误：${msg}`);
    }
    if (!res.ok) {
      throw new RemoteFetchError('HTTP', `HTTP ${res.status}`);
    }
    try {
      return await res.text();
    } catch (err) {
      if (controller.signal.aborted) {
        throw new RemoteFetchError(
          'TIMEOUT',
          `读取响应超时（${Math.round(timeoutMs / 1000)}s）`,
        );
      }
      const msg = err instanceof Error ? err.message : String(err);
      throw new RemoteFetchError('NETWORK', `读取响应失败：${msg}`);
    }
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJsonWithTimeout<T>(
  url: string,
  timeoutMs: number = FETCH_TIMEOUT_MS,
): Promise<T> {
  const text = await fetchTextWithTimeout(url, timeoutMs);
  const raw = text.replace(/^\uFEFF/, '').trim();
  if (!raw) throw new RemoteFetchError('PARSE', '响应为空');
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new RemoteFetchError('PARSE', 'JSON 解析失败');
  }
}

/* ============================== 清单同步 ============================== */

function toNumber(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

function toOptionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function extractCounts(manifest: SourcesManifest): SyncCounts {
  const entries = manifest.entries ?? {};
  const music = entries.music;
  const lxCount = Array.isArray(music?.lx) ? music.lx.length : 0;
  const musicFreeCount = Array.isArray(music?.musicfree?.plugins)
    ? music.musicfree.plugins.length
    : 0;
  return {
    vod: toNumber(entries.vod?.count),
    live: toNumber(entries.live?.count),
    bookRecommended: toNumber(entries.book?.countRecommended),
    bookExtended: toNumber(entries.book?.countExtended),
    musicPlugins: lxCount + musicFreeCount,
  };
}

/**
 * 拉取服务器清单（sources_manifest.json）：
 * - 占位域名 / 非法地址：不请求，写入 error 状态并返回 null；
 * - force=false：依次命中内存缓存 → AsyncStorage 持久化缓存（冷启动恢复，
 *   不发网络请求）→ 网络（并发去重）；
 * - force=true：跳过全部缓存强制网络（手动同步使用）；
 * - 成功：缓存内存 + AsyncStorage（含 fetchedAt），写入 ok 状态与统计；
 * - 失败：写入 error 状态（超时 / HTTP / 解析 / 网络错误），返回 null。
 */
export async function fetchManifest(opts?: {
  force?: boolean;
}): Promise<SourcesManifest | null> {
  if (!configLoaded) await getServerConfig();
  const manifestUrl = currentManifestUrl;
  if (isPlaceholderManifestUrl(manifestUrl)) {
    setSyncState({
      status: 'error',
      at: Date.now(),
      message: PLACEHOLDER_MESSAGE,
      manifestUrl,
    });
    return null;
  }
  if (!/^https?:\/\//i.test(manifestUrl)) {
    setSyncState({
      status: 'error',
      at: Date.now(),
      message: '服务器地址无效（需以 http(s):// 开头）',
      manifestUrl,
    });
    return null;
  }
  if (!opts?.force) {
    if (manifestCache && manifestCacheUrl === manifestUrl) return manifestCache;
    if (inflightManifest && inflightManifest.url === manifestUrl) {
      return inflightManifest.promise;
    }
    // 冷启动内存为空（如子页面 effect 早于 bootstrap 执行）：
    // 先恢复本地持久化清单，命中则本次调用不发网络请求
    const restored = await restoreManifestFromStorage(manifestUrl);
    if (restored && manifestCache && manifestCacheUrl === manifestUrl) {
      return manifestCache;
    }
    // 恢复等待期间可能已有并发请求启动，复用其 in-flight Promise
    if (inflightManifest && inflightManifest.url === manifestUrl) {
      return inflightManifest.promise;
    }
  }

  const run = async (): Promise<SourcesManifest | null> => {
    try {
      const json = await fetchJsonWithTimeout<SourcesManifest>(manifestUrl);
      if (
        !json ||
        typeof json !== 'object' ||
        !json.entries ||
        typeof json.entries !== 'object'
      ) {
        throw new RemoteFetchError('PARSE', '清单格式不符（缺少 entries）');
      }
      if (manifestCacheUrl !== manifestUrl) resetDomainCaches();
      manifestCache = json;
      manifestCacheUrl = manifestUrl;
      const at = Date.now();
      const counts = extractCounts(json);
      setSyncState({
        status: 'ok',
        at,
        manifestUrl,
        baseUrl: typeof json.baseUrl === 'string' ? json.baseUrl : undefined,
        counts,
      });
      AsyncStorage.setItem(
        MANIFEST_CACHE_STORAGE_KEY,
        JSON.stringify({manifestUrl, fetchedAt: at, manifest: json}),
      ).catch(() => undefined);
      return json;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : String(err);
      setSyncState({
        status: 'error',
        at: Date.now(),
        message,
        manifestUrl,
      });
      return null;
    }
  };

  const promise = run();
  if (!opts?.force) {
    inflightManifest = {url: manifestUrl, promise};
    promise.then(() => {
      if (inflightManifest && inflightManifest.promise === promise) {
        inflightManifest = null;
      }
    });
  }
  return promise;
}

/** 当前同步状态快照（供「我的」页展示状态点 / 统计 / 时间） */
export function getSyncState(): SyncState {
  return {
    ...syncState,
    counts: syncState.counts ? {...syncState.counts} : undefined,
  };
}

/** 订阅同步状态变化（返回取消订阅函数） */
export function subscribeSyncState(listener: SyncStateListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/* ====================== 冷启动引导 / 手动全量同步 ====================== */

/**
 * 冷启动引导（App 启动 effect 调用一次）：
 * - 占位/非法服务器地址：直接返回 none，不发请求、不抛异常；
 * - 本地存在与当前 manifestUrl 匹配的清单缓存：恢复清单与各域内存缓存，
 *   返回 cache，整个过程不发网络请求（之后各 loadXxx 直接命中内存/持久化）；
 * - 无本地缓存（首次安装）：拉取一次清单，成功后并行预取并持久化各域源定义
 *   （影视/直播/推荐书源/扩展书源/音乐插件清单），单域失败不影响其他域，
 *   返回 network；清单拉取失败返回 none。
 */
export async function bootstrapSources(): Promise<BootstrapResult> {
  try {
    if (!configLoaded) await getServerConfig();
    const url = currentManifestUrl;
    if (isPlaceholderManifestUrl(url) || !/^https?:\/\//i.test(url)) {
      return {origin: 'none'};
    }
    const restored = await restoreManifestFromStorage(url);
    if (restored) {
      await restoreDomainCachesFromStorage(url);
      return {origin: 'cache'};
    }
    // 首次安装：默认服务器拉取一次源定义
    const manifest = await fetchManifest();
    if (!manifest) return {origin: 'none'};
    // 各域并行预取；loadXxx 内部已吞掉网络错误并返回 null，allSettled 再兜底隔离，
    // 单域失败不影响其他域，用户进入对应页面时仍可按需重试
    await Promise.allSettled([
      loadVodSources(),
      loadLiveSources(),
      loadBookSources(),
      loadBookSources({extended: true}),
      loadUnifiedPluginManifest(),
    ]);
    return {origin: 'network'};
  } catch {
    // 启动引导永不抛出，调用方静默回退内联兜底
    return {origin: 'none'};
  }
}

/**
 * 手动「同步清单/拉取」专用：强制刷新清单与全部域源定义并覆盖持久化。
 * - 清单失败：不 reject，返回带 error 状态/message 的快照；
 * - 任一域失败：不影响其他域，也不导致整体 reject；保留旧本地缓存，
 *   并在返回的 SyncState.message 中如实标注失败域（status/counts 等字段不变结构）。
 */
export async function syncAllSources(): Promise<SyncState> {
  if (!configLoaded) await getServerConfig();
  const manifest = await fetchManifest({force: true});
  if (!manifest) return getSyncState();

  const domainTasks: Array<{label: string; task: Promise<unknown>}> = [
    {label: '影视源', task: loadVodSources({force: true})},
    {label: '直播源', task: loadLiveSources({force: true})},
    {label: '推荐书源', task: loadBookSources({force: true})},
    {
      label: '扩展书源',
      task: loadBookSources({extended: true, force: true}),
    },
    {label: '音乐插件清单', task: loadUnifiedPluginManifest({force: true})},
  ];
  const outcomes = await Promise.allSettled(domainTasks.map(item => item.task));
  const failedLabels: string[] = [];
  outcomes.forEach((outcome, index) => {
    if (outcome.status === 'rejected' || outcome.value == null) {
      failedLabels.push(domainTasks[index].label);
    }
  });

  if (failedLabels.length > 0) {
    // 清单本身已 ok（counts 有效），仅以 message 附加部分域失败提示；
    // 强制刷新失败的域不会覆盖旧持久化缓存，离线仍可用。
    const current = getSyncState();
    setSyncState({
      ...current,
      status: 'ok',
      message: `部分源定义刷新失败：${failedLabels.join('、')}（已保留本地缓存）`,
    });
  }
  return getSyncState();
}

/* ============================== 各域源加载 ============================== */

function toVodSourceRemote(raw: unknown): VodSourceRemote | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const name = typeof item.name === 'string' ? item.name.trim() : '';
  const api = typeof item.api === 'string' ? item.api.trim() : '';
  if (!name || !api) return null;
  const result: VodSourceRemote = {name, api};
  const total = toOptionalNumber(item.total);
  if (total !== undefined) result.total = total;
  if (typeof item.verifiedTitle === 'string') {
    result.verifiedTitle = item.verifiedTitle;
  }
  if (typeof item.search === 'boolean') result.search = item.search;
  const episodes = toOptionalNumber(item.episodes);
  if (episodes !== undefined) result.episodes = episodes;
  if (typeof item.verified === 'boolean') result.verified = item.verified;
  return result;
}

/**
 * 拉取影视 maccms 源列表（entries.vod.list）。
 * 读取顺序：内存缓存 → 持久化域缓存 → 网络；force=true 强制网络并覆盖持久化。
 */
export async function loadVodSources(opts?: {
  force?: boolean;
}): Promise<VodSourceRemote[] | null> {
  if (vodSourcesCache && !opts?.force) return vodSourcesCache;
  if (!opts?.force) {
    const persisted = await readPersistedDomain('vod');
    if (persisted && persisted.length > 0) {
      vodSourcesCache = persisted;
      return persisted;
    }
  }
  const manifest = await fetchManifest();
  if (!manifest) return null;
  const relPath = manifest.entries?.vod?.list ?? SOURCE_FILES.vod;
  let raw: unknown;
  try {
    raw = await fetchJsonWithTimeout<unknown>(resolveUrl(manifest, relPath));
  } catch {
    return null;
  }
  if (!Array.isArray(raw)) return null;
  const mapped = raw
    .map(toVodSourceRemote)
    .filter((v): v is VodSourceRemote => v !== null);
  if (mapped.length === 0) return null;
  vodSourcesCache = mapped;
  void writePersistedDomain('vod', mapped);
  return mapped;
}

function toLiveSourceRemote(raw: unknown): LiveSourceRemote | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const name = typeof item.name === 'string' ? item.name.trim() : '';
  const url = typeof item.url === 'string' ? item.url.trim() : '';
  if (!name || !url) return null;
  const result: LiveSourceRemote = {name, url};
  const channels = toOptionalNumber(item.channels);
  if (channels !== undefined) result.channels = channels;
  const probeOk = toOptionalNumber(item.probeOk);
  if (probeOk !== undefined) result.probeOk = probeOk;
  const probeTotal = toOptionalNumber(item.probeTotal);
  if (probeTotal !== undefined) result.probeTotal = probeTotal;
  if (typeof item.verified === 'boolean') result.verified = item.verified;
  return result;
}

/**
 * 拉取直播源列表（entries.live.list）。
 * 读取顺序：内存缓存 → 持久化域缓存 → 网络；force=true 强制网络并覆盖持久化。
 */
export async function loadLiveSources(opts?: {
  force?: boolean;
}): Promise<LiveSourceRemote[] | null> {
  if (liveSourcesCache && !opts?.force) return liveSourcesCache;
  if (!opts?.force) {
    const persisted = await readPersistedDomain('live');
    if (persisted && persisted.length > 0) {
      liveSourcesCache = persisted;
      return persisted;
    }
  }
  const manifest = await fetchManifest();
  if (!manifest) return null;
  const relPath = manifest.entries?.live?.list ?? SOURCE_FILES.live;
  let raw: unknown;
  try {
    raw = await fetchJsonWithTimeout<unknown>(resolveUrl(manifest, relPath));
  } catch {
    return null;
  }
  if (!Array.isArray(raw)) return null;
  const mapped = raw
    .map(toLiveSourceRemote)
    .filter((v): v is LiveSourceRemote => v !== null);
  if (mapped.length === 0) return null;
  liveSourcesCache = mapped;
  void writePersistedDomain('live', mapped);
  return mapped;
}

function toBookSourceRemote(raw: unknown): BookSourceRemote | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const name =
    typeof item.bookSourceName === 'string' ? item.bookSourceName.trim() : '';
  const url =
    typeof item.bookSourceUrl === 'string' ? item.bookSourceUrl.trim() : '';
  if (!name || !url) return null;
  const result: BookSourceRemote = {name, url};
  if (typeof item.enabled === 'boolean') result.enabled = item.enabled;
  if (typeof item.bookSourceComment === 'string' && item.bookSourceComment) {
    result.comment = item.bookSourceComment;
  }
  return result;
}

/**
 * 拉取 Legado 书源摘要列表（推荐合集 304 / 扩展合集 709）。
 * 读取顺序：内存缓存 → 持久化域缓存 → 网络；force=true 强制网络并覆盖持久化。
 * 注意：完整规则正文由 book/bookApi.ts 另行下载并自带缓存，不在本函数职责内。
 */
export async function loadBookSources(
  opts?: LoadBookSourcesOptions,
): Promise<BookSourceRemote[] | null> {
  const extended = opts?.extended === true;
  const domainKey = extended ? 'bookExtended' : 'bookRecommended';
  let cached = extended ? bookExtendedCache : bookRecommendedCache;
  if (!cached && !opts?.force) {
    const persisted = await readPersistedDomain(domainKey);
    if (persisted && persisted.length > 0) {
      cached = persisted;
      if (extended) bookExtendedCache = persisted;
      else bookRecommendedCache = persisted;
    }
  }
  if (!cached || opts?.force) {
    const manifest = await fetchManifest();
    if (!manifest) return null;
    const bookEntry = manifest.entries?.book;
    const relPath = extended
      ? bookEntry?.extended ?? SOURCE_FILES.bookExtended
      : bookEntry?.recommended ?? SOURCE_FILES.bookRecommended;
    let raw: unknown;
    try {
      raw = await fetchJsonWithTimeout<unknown>(
        resolveUrl(manifest, relPath),
        BOOK_FETCH_TIMEOUT_MS,
      );
    } catch {
      return null;
    }
    if (!Array.isArray(raw)) return null;
    const mapped = raw
      .map(toBookSourceRemote)
      .filter((v): v is BookSourceRemote => v !== null);
    if (mapped.length === 0) return null;
    cached = mapped;
    if (extended) bookExtendedCache = mapped;
    else bookRecommendedCache = mapped;
    void writePersistedDomain(domainKey, mapped);
  }
  if (!cached) return null;
  const limit = opts?.limit;
  return typeof limit === 'number' && limit >= 0
    ? cached.slice(0, limit)
    : cached;
}

function toUnifiedPlugin(raw: unknown): UnifiedPlugin | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const id = typeof item.id === 'string' ? item.id.trim() : '';
  const name = typeof item.name === 'string' ? item.name.trim() : '';
  const dir = typeof item.dir === 'string' ? item.dir.trim() : '';
  if (!id || !name || !dir) return null;
  const platforms = Array.isArray(item.platforms)
    ? item.platforms.filter((p): p is string => typeof p === 'string')
    : [];
  const capabilities = Array.isArray(item.capabilities)
    ? item.capabilities.filter((c): c is string => typeof c === 'string')
    : [];
  return {
    id,
    name,
    origin: typeof item.origin === 'string' ? item.origin : 'unknown',
    dir,
    entry:
      typeof item.entry === 'string' && item.entry ? item.entry : 'index.js',
    platforms,
    capabilities,
    tested:
      item.tested && typeof item.tested === 'object'
        ? (item.tested as Record<string, unknown>)
        : undefined,
    unifiedVerified:
      typeof item.unifiedVerified === 'boolean'
        ? item.unifiedVerified
        : undefined,
  };
}

/**
 * 拉取统一音乐插件清单（entries.music.unifiedPlugins）。
 * 读取顺序：内存缓存 → 持久化域缓存 → 网络；force=true 强制网络并覆盖持久化。
 * 注意：单个插件代码包由 musicHost/pluginStore.ts 自行缓存。
 */
export async function loadUnifiedPluginManifest(opts?: {
  force?: boolean;
}): Promise<UnifiedPluginsManifest | null> {
  if (unifiedPluginsCache && !opts?.force) return unifiedPluginsCache;
  if (!opts?.force) {
    const persisted = await readPersistedDomain('musicPlugins');
    if (
      persisted &&
      Array.isArray(persisted.plugins) &&
      persisted.plugins.length > 0
    ) {
      unifiedPluginsCache = persisted;
      return persisted;
    }
  }
  const manifest = await fetchManifest();
  if (!manifest) return null;
  const relPath =
    manifest.entries?.music?.unifiedPlugins ??
    SOURCE_FILES.unifiedMusicPlugins;
  let raw: unknown;
  try {
    raw = await fetchJsonWithTimeout<unknown>(resolveUrl(manifest, relPath));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if (!Array.isArray(record.plugins)) return null;
  const plugins = record.plugins
    .map(toUnifiedPlugin)
    .filter((p): p is UnifiedPlugin => p !== null);
  if (plugins.length === 0) return null;
  const result: UnifiedPluginsManifest = {
    schema: typeof record.schema === 'string' ? record.schema : undefined,
    version: toOptionalNumber(record.version),
    updatedAt:
      typeof record.updatedAt === 'string' ? record.updatedAt : undefined,
    testedWith: record.testedWith,
    note: typeof record.note === 'string' ? record.note : undefined,
    pluginCount: toOptionalNumber(record.pluginCount) ?? plugins.length,
    plugins,
    unifiedVerification: record.unifiedVerification,
  };
  unifiedPluginsCache = result;
  void writePersistedDomain('musicPlugins', result);
  return result;
}

/**
 * 按需下载单个统一插件包（plugin.json + index.js + vendor.js 文本），
 * 存入 AsyncStorage 的 ydsj_plugin_<id>（为后续宿主执行做准备，本轮无 UI）。
 * 失败返回 null；vendor.js 可选，缺失不视为失败。
 */
export async function downloadPluginPackage(
  plugin: UnifiedPlugin,
  manifest?: SourcesManifest | null,
): Promise<PluginPackageDownload | null> {
  const m = manifest ?? (await fetchManifest());
  if (!m) return null;
  const unifiedPath =
    m.entries?.music?.unifiedPlugins ?? SOURCE_FILES.unifiedMusicPlugins;
  const pluginRoot = unifiedPath.replace(/\/[^/]*$/, '');
  const dir = (plugin.dir ?? '').replace(/^\/+|\/+$/g, '');
  if (!dir) return null;
  const entry = plugin.entry || 'index.js';
  const basePath = `${pluginRoot}/${dir}`;

  const fetchFile = async (
    fileName: string,
    required: boolean,
  ): Promise<string | undefined> => {
    try {
      return await fetchTextWithTimeout(resolveUrl(m, `${basePath}/${fileName}`));
    } catch (err) {
      if (required) throw err;
      return undefined;
    }
  };

  try {
    const [pluginJson, entryText, vendorText] = await Promise.all([
      fetchFile('plugin.json', true),
      fetchFile(entry, true),
      fetchFile('vendor.js', false),
    ]);
    const files: PluginPackageFiles = {};
    if (pluginJson !== undefined) files['plugin.json'] = pluginJson;
    if (entryText !== undefined) files[entry] = entryText;
    if (vendorText !== undefined) files['vendor.js'] = vendorText;
    const pkg: PluginPackageDownload = {
      plugin,
      files,
      fetchedAt: Date.now(),
    };
    try {
      await AsyncStorage.setItem(
        `${PLUGIN_STORAGE_PREFIX}${plugin.id}`,
        JSON.stringify(pkg),
      );
    } catch {
      // 本地缓存失败仍返回已下载内容
    }
    return pkg;
  } catch {
    return null;
  }
}
