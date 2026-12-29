/**
 * 悦动三界 · 音乐插件宿主仓库（服务器下发 → 缓存 → 内存注册表 → 搜索/取链/歌词）
 *
 * 流程：
 * 1) syncPluginsFromServer(force?)：
 *    remoteSources.fetchManifest() 拉 sources_manifest.json
 *    → loadUnifiedPluginManifest() 拉 plugins-unified/plugins_manifest.json
 *    → 筛 origin==='musicfree' 的 17 个插件 + origin==='lx' 的 7 个取链音源
 *    → 并发 4 拉取 {base}/plugins-unified/{dir}/{plugin.json,vendor.js}（单包 10s 超时）
 *    → MusicFree：loadPluginFromCode() 沙箱执行；LX：loadLxScript() + waitLxInited()
 *    → 按插件 id 缓存到 AsyncStorage（ydsj_plugins_cache_v1_<id> / ydsj_lx_plugins_cache_v1_<id>）
 *    → 写索引（含 manifestUrl / updatedAt，updatedAt 未变时跳过重下）
 * 2) 内存注册表：getLoadedPlugins() / isSynced() / getLxSources() / getSyncedSummary()
 * 3) searchAll(keyword, page)：并行搜索（单插件 15s 超时、失败隔离、失败插件冷却 5 分钟、每插件≤20、总≤120）
 * 4) resolveUrl(song, quality)：先调用对应 MusicFree 插件 getMediaSource 取真实播放链；
 *    失败/为空时按优先级串行回退已初始化的 LX 音源（fish → allinone → doubao → hyw → qdy → qingliang → jiexiang）
 * 5) getLyric(song)：调用 getLyric，失败静默返回 null
 *
 * 不内置任何插件代码；未配置服务器时抛出明确错误，由 UI 引导到「我的」页配置。
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  fetchManifest,
  getServerConfig,
  getSyncState,
  isPlaceholderManifestUrl,
  loadUnifiedPluginManifest,
  resolveUrl as resolveRemoteUrl,
} from '../remoteSources';
import type {UnifiedPlugin, UnifiedPluginsManifest} from '../remoteSources';
import {SOURCE_FILES} from '../manifest';
import {loadPluginFromCode} from './pluginEngine';
import type {
  MusicFreeMediaSource,
  MusicFreeMusicItem,
  MusicFreePluginInstance,
} from './pluginEngine';
import {loadLxScript, resolveWithLx, waitLxInited} from './lxRuntime';
import type {LxState} from './lxRuntime';

/* ============================== 常量 ============================== */

/** 插件缓存索引键：{manifestUrl, updatedAt, savedAt, ids} */
export const PLUGINS_CACHE_INDEX_KEY = 'ydsj_plugins_cache_v1';
/** 单插件缓存键前缀：ydsj_plugins_cache_v1_<id> */
export const PLUGIN_CACHE_KEY_PREFIX = 'ydsj_plugins_cache_v1_';
/** LX 插件缓存索引键 */
export const LX_PLUGINS_CACHE_INDEX_KEY = 'ydsj_lx_plugins_cache_v1';
/** LX 单插件缓存键前缀 */
export const LX_PLUGIN_CACHE_KEY_PREFIX = 'ydsj_lx_plugins_cache_v1_';
/** 单个插件包（plugin.json / vendor.js）下载超时 */
const PLUGIN_FETCH_TIMEOUT_MS = 10000;
/** LX 脚本（体积较大且与 MusicFree 并发下载）单次下载超时 */
const LX_PLUGIN_FETCH_TIMEOUT_MS = 20000;
/** 插件包下载并发数 */
const PLUGIN_FETCH_CONCURRENCY = 4;
/** 单插件搜索超时 */
const SEARCH_TIMEOUT_MS = 15000;
/** 单插件取链超时 */
const RESOLVE_TIMEOUT_MS = 15000;
/** 单个 LX 音源取链超时 */
const LX_RESOLVE_TIMEOUT_MS = 12000;
/** 单次取链最多串行尝试的 LX 源数量 */
const LX_MAX_ATTEMPTS = 4;
/** LX 脚本初始化等待超时 */
const LX_INIT_TIMEOUT_MS = 3000;
/** 单插件歌词超时 */
const LYRIC_TIMEOUT_MS = 10000;
/** 单插件返回上限 */
const PER_PLUGIN_LIMIT = 20;
/** 总结果上限 */
const TOTAL_SONG_LIMIT = 120;
/** 搜索失败冷却时间（ms） */
const SEARCH_FAIL_COOLDOWN_MS = 5 * 60 * 1000;
/** LX 取链回退优先级（id 越小越优先） */
const LX_PRIORITY = [
  'lx-fish',
  'lx-allinone',
  'lx-doubao',
  'lx-hyw',
  'lx-qdy',
  'lx-qingliang',
  'lx-jiexiang',
];
/** LX 取链支持的音乐平台码 */
const LX_PLATFORM_CODES = ['wy', 'kw', 'tx', 'kg'];

/* ============================== 类型 ============================== */

export type MusicHostErrorCode =
  | 'NOT_CONFIGURED'
  | 'MANIFEST_FAILED'
  | 'NO_PLUGINS'
  | 'PLUGINS_FAILED';

export class MusicHostError extends Error {
  readonly code: MusicHostErrorCode;

  constructor(code: MusicHostErrorCode, message: string) {
    super(message);
    this.name = 'MusicHostError';
    this.code = code;
    Object.setPrototypeOf(this, MusicHostError.prototype);
  }
}

export interface LoadedPluginInfo {
  id: string;
  name: string;
  platforms: string[];
  instance: MusicFreePluginInstance;
}

export interface PluginSyncFailure {
  id: string;
  name: string;
  error: string;
}

export interface PluginSyncResult {
  total: number;
  loaded: number;
  failed: PluginSyncFailure[];
  /** 本次直接命中本地缓存、未重新下载的插件数 */
  fromCache?: number;
  /** LX 取链音源同步结果（失败隔离，不影响 MusicFree 主流程） */
  lx?: LxSyncResult;
}

export interface LxSyncResult {
  total: number;
  loaded: number;
  failed: PluginSyncFailure[];
  fromCache?: number;
}

export interface LxSourceSummary {
  id: string;
  name: string;
  platforms: string[];
  inited: boolean;
}

export interface SyncedSummary {
  mfCount: number;
  lxCount: number;
  lxPlatforms: string[];
  lxIds: string[];
  lxFailed: PluginSyncFailure[];
}

/** 统一可展示歌曲（宿主层模型，raw 保留原始插件数据供取链/歌词使用） */
export interface HostSongRef {
  pluginId: string;
  raw: MusicFreeMusicItem;
  /** LX 平台码（wy/kw/tx/kg），缺省时由插件信息与 raw 推断 */
  platform?: string;
}

export interface HostSong extends HostSongRef {
  id: string;
  pluginId: string;
  pluginName: string;
  title: string;
  artist: string;
  album?: string;
  duration?: number;
  cover?: string;
  raw: MusicFreeMusicItem;
}

export interface HostSearchError {
  pluginId: string;
  pluginName: string;
  message: string;
}

export interface HostSearchResult {
  songs: HostSong[];
  errors: HostSearchError[];
}

export interface ResolvedStream {
  url: string;
  headers: Record<string, string>;
  userAgent?: string;
  /** 实际取链成功的插件 id（如 mf-03 / lx-fish） */
  resolvedBy?: string;
  resolvedSource?: 'musicfree' | 'lx';
  /** 实际取链音质（如 flac / 320k / 128k；无法判断时缺省） */
  quality?: string;
}

export interface HostLyric {
  lyric: string;
  tlyric?: string;
}

interface RegistryEntry {
  id: string;
  name: string;
  platforms: string[];
  instance: MusicFreePluginInstance;
  meta: UnifiedPlugin;
}

interface LxRegistryEntry {
  id: string;
  name: string;
  platforms: string[];
  qualitys: Record<string, string[]>;
  state: LxState;
  meta: UnifiedPlugin;
}

interface PluginCacheIndex {
  manifestUrl: string;
  updatedAt: string;
  savedAt?: number;
  ids: string[];
}

interface CachedPluginRecord {
  id?: string;
  updatedAt?: string;
  code?: string;
  pluginJson?: Record<string, unknown>;
  meta?: UnifiedPlugin;
  savedAt?: number;
}

/* ============================== 模块状态 ============================== */

const registry = new Map<string, RegistryEntry>();
const lxRegistry = new Map<string, LxRegistryEntry>();
let lastLxSyncFailed: PluginSyncFailure[] = [];
let inflightSync: Promise<PluginSyncResult> | null = null;
const searchCooldown = new Map<string, {until: number; reason: string}>();

/* ============================== 工具函数 ============================== */

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label}超时（${Math.round(timeoutMs / 1000)}s）`));
    }, timeoutMs);
    promise.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      err => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

async function fetchTextWithTimeout(
  url: string,
  timeoutMs: number,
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
        throw new Error(`请求超时（${Math.round(timeoutMs / 1000)}s）`);
      }
      throw new Error(`网络错误：${errorMessage(err)}`);
    }
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    try {
      return await res.text();
    } catch (err) {
      if (controller.signal.aborted) {
        throw new Error(`读取响应超时（${Math.round(timeoutMs / 1000)}s）`);
      }
      throw new Error(`读取响应失败：${errorMessage(err)}`);
    }
  } finally {
    clearTimeout(timer);
  }
}

/** LX 脚本下载：超时/网络错误时重试一次，降低并发下载导致的偶发失败 */
async function fetchLxTextWithRetry(
  url: string,
  timeoutMs: number,
): Promise<string> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await fetchTextWithTimeout(url, timeoutMs);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let next = 0;
  const runnerCount = Math.max(1, Math.min(limit, items.length));
  const runners: Array<Promise<void>> = [];
  for (let r = 0; r < runnerCount; r++) {
    runners.push(
      (async () => {
        while (true) {
          const current = next++;
          if (current >= items.length) return;
          results[current] = await worker(items[current], current);
        }
      })(),
    );
  }
  await Promise.all(runners);
  return results;
}

async function readCacheIndex(
  key = PLUGINS_CACHE_INDEX_KEY,
): Promise<PluginCacheIndex | null> {
  try {
    const raw = await AsyncStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PluginCacheIndex>;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof parsed.manifestUrl !== 'string' ||
      typeof parsed.updatedAt !== 'string' ||
      !Array.isArray(parsed.ids)
    ) {
      return null;
    }
    return {
      manifestUrl: parsed.manifestUrl,
      updatedAt: parsed.updatedAt,
      savedAt: parsed.savedAt,
      ids: parsed.ids.filter((id): id is string => typeof id === 'string'),
    };
  } catch {
    return null;
  }
}

async function readCachedPlugin(
  id: string,
  prefix = PLUGIN_CACHE_KEY_PREFIX,
): Promise<CachedPluginRecord | null> {
  try {
    const raw = await AsyncStorage.getItem(`${prefix}${id}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed as CachedPluginRecord;
  } catch {
    return null;
  }
}

/* ============================== 同步与加载 ============================== */

interface LoadOneContext {
  rootUrl: string;
  updatedAt: string;
  canUseCache: boolean;
}

async function loadOnePlugin(
  plugin: UnifiedPlugin,
  ctx: LoadOneContext,
): Promise<{entry: RegistryEntry; fromCache: boolean}> {
  let code: string | undefined;
  let pluginJson: Record<string, unknown> | undefined;
  let fromCache = false;

  if (ctx.canUseCache) {
    const cached = await readCachedPlugin(plugin.id);
    if (
      cached &&
      cached.updatedAt === ctx.updatedAt &&
      typeof cached.code === 'string' &&
      cached.code.trim()
    ) {
      code = cached.code;
      pluginJson =
        cached.pluginJson && typeof cached.pluginJson === 'object'
          ? cached.pluginJson
          : undefined;
      fromCache = true;
    }
  }

  if (!code) {
    const dir = plugin.dir.replace(/^\/+|\/+$/g, '');
    if (!dir) throw new Error('插件缺少 dir 字段');
    const base = `${ctx.rootUrl}/${dir}`;
    const [pluginJsonText, vendorText] = await Promise.all([
      fetchTextWithTimeout(`${base}/plugin.json`, PLUGIN_FETCH_TIMEOUT_MS).catch(
        () => undefined,
      ),
      fetchTextWithTimeout(`${base}/vendor.js`, PLUGIN_FETCH_TIMEOUT_MS),
    ]);
    if (pluginJsonText) {
      try {
        const parsed = JSON.parse(
          pluginJsonText.replace(/^\uFEFF/, ''),
        ) as unknown;
        if (parsed && typeof parsed === 'object') {
          pluginJson = parsed as Record<string, unknown>;
        }
      } catch {
        // plugin.json 解析失败时回退 manifest 元信息
      }
    }
    if (!vendorText || !vendorText.trim()) {
      throw new Error('vendor.js 内容为空');
    }
    code = vendorText;
  }

  const instance = loadPluginFromCode(code, `${plugin.id}/vendor.js`);
  const jsonName =
    pluginJson && typeof pluginJson.name === 'string'
      ? pluginJson.name.trim()
      : '';
  const name = jsonName || plugin.name;
  const platforms =
    Array.isArray(plugin.platforms) && plugin.platforms.length > 0
      ? plugin.platforms
      : typeof instance.platform === 'string' && instance.platform
        ? [instance.platform]
        : [];

  if (!fromCache) {
    try {
      await AsyncStorage.setItem(
        `${PLUGIN_CACHE_KEY_PREFIX}${plugin.id}`,
        JSON.stringify({
          id: plugin.id,
          updatedAt: ctx.updatedAt,
          meta: plugin,
          pluginJson,
          code,
          savedAt: Date.now(),
        }),
      );
    } catch {
      // 缓存写入失败不影响本次内存加载
    }
  }

  return {
    entry: {id: plugin.id, name, platforms, instance, meta: plugin},
    fromCache,
  };
}

/* ============================== LX 音源加载 ============================== */

function buildLxEntryFromState(
  plugin: UnifiedPlugin,
  state: LxState,
  name: string,
): LxRegistryEntry {
  const sources = state.inited?.sources ?? {};
  const platforms = Object.keys(sources).filter(
    key => sources[key] && typeof sources[key] === 'object',
  );
  const qualitys: Record<string, string[]> = {};
  platforms.forEach(platform => {
    const rawQualitys = sources[platform]?.qualitys;
    qualitys[platform] = Array.isArray(rawQualitys)
      ? rawQualitys.filter((q): q is string => typeof q === 'string')
      : [];
  });
  return {
    id: plugin.id,
    name,
    platforms,
    qualitys,
    state,
    meta: plugin,
  };
}

async function loadOneLxPlugin(
  plugin: UnifiedPlugin,
  ctx: LoadOneContext,
): Promise<{entry: LxRegistryEntry; fromCache: boolean}> {
  let code: string | undefined;
  let pluginJson: Record<string, unknown> | undefined;
  let fromCache = false;

  if (ctx.canUseCache) {
    const cached = await readCachedPlugin(plugin.id, LX_PLUGIN_CACHE_KEY_PREFIX);
    if (
      cached &&
      cached.updatedAt === ctx.updatedAt &&
      typeof cached.code === 'string' &&
      cached.code.trim()
    ) {
      code = cached.code;
      pluginJson =
        cached.pluginJson && typeof cached.pluginJson === 'object'
          ? cached.pluginJson
          : undefined;
      fromCache = true;
    }
  }

  if (!code) {
    const dir = plugin.dir.replace(/^\/+|\/+$/g, '');
    if (!dir) throw new Error('LX 插件缺少 dir 字段');
    const vendorName =
      typeof plugin.vendor === 'string' && plugin.vendor.trim()
        ? plugin.vendor.trim()
        : 'vendor.js';
    const base = `${ctx.rootUrl}/${dir}`;
    const [pluginJsonText, vendorText] = await Promise.all([
      fetchTextWithTimeout(`${base}/plugin.json`, PLUGIN_FETCH_TIMEOUT_MS).catch(
        () => undefined,
      ),
      fetchLxTextWithRetry(`${base}/${vendorName}`, LX_PLUGIN_FETCH_TIMEOUT_MS),
    ]);
    if (pluginJsonText) {
      try {
        const parsed = JSON.parse(
          pluginJsonText.replace(/^\uFEFF/, ''),
        ) as unknown;
        if (parsed && typeof parsed === 'object') {
          pluginJson = parsed as Record<string, unknown>;
        }
      } catch {
        // plugin.json 解析失败时回退 manifest 元信息
      }
    }
    if (!vendorText || !vendorText.trim()) {
      throw new Error('vendor.js 内容为空');
    }
    code = vendorText;
  }

  // 混淆脚本中的字符串数组轮转循环（while(!![])）由 lxRuntime.prepareLxCode 在执行前
  // 改写为有界 for 循环兜底，不再在这里整包跳过（否则会误伤 lx-fish）。
  const state = loadLxScript(code, plugin.id);
  const inited = await waitLxInited(state, LX_INIT_TIMEOUT_MS);
  if (!inited) {
    const detail = state.errors.length > 0 ? `：${state.errors[0]}` : '';
    throw new Error(`LX 脚本未完成初始化${detail}`);
  }
  const jsonName =
    pluginJson && typeof pluginJson.name === 'string'
      ? pluginJson.name.trim()
      : '';
  const name = jsonName || plugin.name;
  const entry = buildLxEntryFromState(plugin, state, name);
  if (entry.platforms.length === 0) {
    throw new Error('LX 脚本未声明任何音源平台');
  }

  if (!fromCache) {
    try {
      await AsyncStorage.setItem(
        `${LX_PLUGIN_CACHE_KEY_PREFIX}${plugin.id}`,
        JSON.stringify({
          id: plugin.id,
          updatedAt: ctx.updatedAt,
          meta: plugin,
          pluginJson,
          code,
          savedAt: Date.now(),
        }),
      );
    } catch {
      // 缓存写入失败不影响本次内存加载
    }
  }

  return {entry, fromCache};
}

async function syncLxPluginsInternal(
  unified: UnifiedPluginsManifest,
  rootUrl: string,
  updatedAt: string,
  manifestUrl: string,
  force: boolean,
): Promise<LxSyncResult> {
  const candidates = unified.plugins.filter(
    p => p.origin === 'lx' && typeof p.dir === 'string' && p.dir.trim(),
  );
  if (candidates.length === 0) {
    lastLxSyncFailed = [];
    return {total: 0, loaded: 0, failed: []};
  }
  const index = await readCacheIndex(LX_PLUGINS_CACHE_INDEX_KEY);
  const canUseCache =
    !force &&
    !!index &&
    index.manifestUrl === manifestUrl &&
    index.updatedAt === updatedAt;
  const ctx: LoadOneContext = {rootUrl, updatedAt, canUseCache};
  const outcomes = await runWithConcurrency(
    candidates,
    PLUGIN_FETCH_CONCURRENCY,
    async plugin => {
      try {
        const loaded = await loadOneLxPlugin(plugin, ctx);
        return {ok: true as const, plugin, loaded};
      } catch (err) {
        return {ok: false as const, plugin, error: errorMessage(err)};
      }
    },
  );

  const nextRegistry = new Map<string, LxRegistryEntry>();
  const failed: PluginSyncFailure[] = [];
  let fromCache = 0;
  outcomes.forEach(outcome => {
    if (outcome.ok) {
      nextRegistry.set(outcome.plugin.id, outcome.loaded.entry);
      if (outcome.loaded.fromCache) fromCache += 1;
    } else {
      failed.push({
        id: outcome.plugin.id,
        name: outcome.plugin.name,
        error: outcome.error,
      });
      console.warn(
        `[YDSJ] LX 音源加载失败 ${outcome.plugin.id}: ${outcome.error}`,
      );
    }
  });

  if (nextRegistry.size > 0) {
    lxRegistry.clear();
    nextRegistry.forEach((entry, id) => lxRegistry.set(id, entry));
    try {
      await AsyncStorage.setItem(
        LX_PLUGINS_CACHE_INDEX_KEY,
        JSON.stringify({
          manifestUrl,
          updatedAt,
          savedAt: Date.now(),
          ids: Array.from(nextRegistry.keys()),
        }),
      );
    } catch {
      // 索引写入失败不影响本次使用
    }
  }
  lastLxSyncFailed = failed;
  return {
    total: candidates.length,
    loaded: nextRegistry.size,
    failed,
    fromCache,
  };
}

async function doSync(force: boolean): Promise<PluginSyncResult> {
  const config = await getServerConfig();
  if (
    config.isPlaceholder ||
    isPlaceholderManifestUrl(config.manifestUrl)
  ) {
    throw new MusicHostError(
      'NOT_CONFIGURED',
      '未配置服务器，请到「我的」→ 源服务器填写地址并同步',
    );
  }

  const manifest = await fetchManifest({force});
  if (!manifest) {
    const state = getSyncState();
    throw new MusicHostError(
      'MANIFEST_FAILED',
      `服务器清单拉取失败${state.message ? `：${state.message}` : ''}`,
    );
  }

  const unified = await loadUnifiedPluginManifest({force});
  if (!unified) {
    throw new MusicHostError(
      'MANIFEST_FAILED',
      '统一插件清单拉取失败（plugins-unified/plugins_manifest.json）',
    );
  }

  const candidates = unified.plugins.filter(
    p => p.origin === 'musicfree' && typeof p.dir === 'string' && p.dir.trim(),
  );
  if (candidates.length === 0) {
    throw new MusicHostError(
      'NO_PLUGINS',
      '服务器插件清单中没有可用的 MusicFree 插件',
    );
  }

  const updatedAt = unified.updatedAt ?? '';
  const index = await readCacheIndex();
  const canUseCache =
    !force &&
    !!index &&
    index.manifestUrl === config.manifestUrl &&
    index.updatedAt === updatedAt;

  const unifiedPath =
    manifest.entries?.music?.unifiedPlugins ?? SOURCE_FILES.unifiedMusicPlugins;
  const rootUrl = resolveRemoteUrl(manifest, unifiedPath).replace(/\/[^/]*$/, '');

  const ctx: LoadOneContext = {
    rootUrl,
    updatedAt,
    canUseCache,
  };

  const [outcomes, lxResult] = await Promise.all([
    runWithConcurrency(candidates, PLUGIN_FETCH_CONCURRENCY, async plugin => {
      try {
        const loaded = await loadOnePlugin(plugin, ctx);
        return {ok: true as const, plugin, loaded};
      } catch (err) {
        return {ok: false as const, plugin, error: errorMessage(err)};
      }
    }),
    syncLxPluginsInternal(
      unified,
      rootUrl,
      updatedAt,
      config.manifestUrl,
      force,
    ).catch(err => {
      lastLxSyncFailed = [
        {id: 'lx', name: 'LX 音源', error: errorMessage(err)},
      ];
      return {
        total: 0,
        loaded: 0,
        failed: lastLxSyncFailed,
      } as LxSyncResult;
    }),
  ]);

  const nextRegistry = new Map<string, RegistryEntry>();
  const failed: PluginSyncFailure[] = [];
  let fromCache = 0;

  outcomes.forEach(outcome => {
    if (outcome.ok) {
      nextRegistry.set(outcome.plugin.id, outcome.loaded.entry);
      if (outcome.loaded.fromCache) fromCache += 1;
    } else {
      failed.push({
        id: outcome.plugin.id,
        name: outcome.plugin.name,
        error: outcome.error,
      });
    }
  });

  if (nextRegistry.size === 0) {
    const detail = failed
      .slice(0, 3)
      .map(f => `${f.id}: ${f.error}`)
      .join('；');
    throw new MusicHostError(
      'PLUGINS_FAILED',
      `MusicFree 插件全部加载失败（${failed.length}/${candidates.length}）${
        detail ? `：${detail}` : ''
      }`,
    );
  }

  registry.clear();
  nextRegistry.forEach((entry, id) => registry.set(id, entry));

  try {
    await AsyncStorage.setItem(
      PLUGINS_CACHE_INDEX_KEY,
      JSON.stringify({
        manifestUrl: config.manifestUrl,
        updatedAt,
        savedAt: Date.now(),
        ids: Array.from(nextRegistry.keys()),
      }),
    );
  } catch {
    // 索引写入失败不影响本次使用
  }

  return {
    total: candidates.length,
    loaded: nextRegistry.size,
    failed,
    fromCache,
    lx: lxResult,
  };
}

/**
 * 从服务器同步 MusicFree 插件（含缓存复用）与 LX 取链音源。
 * - 未配置服务器 / 清单失败 / 全部 MusicFree 插件失败：抛出明确错误（MusicHostError / Error）；
 * - 部分插件失败：正常返回，failed 列出失败插件，不影响其他插件；
 * - LX 音源失败隔离在 lx.failed 中，不影响 MusicFree 主流程。
 */
export async function syncPluginsFromServer(
  force = false,
): Promise<PluginSyncResult> {
  if (inflightSync) return inflightSync;
  const run = doSync(force).finally(() => {
    if (inflightSync === run) inflightSync = null;
  });
  inflightSync = run;
  return run;
}

async function hydrateLxFromCache(
  manifestUrl: string,
): Promise<LxSyncResult> {
  if (lxRegistry.size > 0) {
    return {
      total: lxRegistry.size,
      loaded: lxRegistry.size,
      failed: [],
      fromCache: lxRegistry.size,
    };
  }
  const index = await readCacheIndex(LX_PLUGINS_CACHE_INDEX_KEY);
  if (!index || index.manifestUrl !== manifestUrl) {
    return {total: 0, loaded: 0, failed: []};
  }
  const nextRegistry = new Map<string, LxRegistryEntry>();
  const failed: PluginSyncFailure[] = [];
  for (const id of index.ids) {
    const record = await readCachedPlugin(id, LX_PLUGIN_CACHE_KEY_PREFIX);
    if (!record || typeof record.code !== 'string' || !record.code.trim()) {
      failed.push({id, name: id, error: '本地缓存缺失'});
      continue;
    }
    try {
      const state = loadLxScript(record.code, id);
      const inited = await waitLxInited(state, LX_INIT_TIMEOUT_MS);
      if (!inited) {
        const detail = state.errors.length > 0 ? `：${state.errors[0]}` : '';
        throw new Error(`LX 脚本未完成初始化${detail}`);
      }
      const meta: UnifiedPlugin =
        record.meta && typeof record.meta === 'object'
          ? record.meta
          : {
              id,
              name: id,
              origin: 'lx',
              dir: '',
              entry: 'index.js',
              platforms: [],
              capabilities: ['resolve'],
            };
      const jsonName =
        record.pluginJson && typeof record.pluginJson.name === 'string'
          ? record.pluginJson.name.trim()
          : '';
      const name = jsonName || meta.name || id;
      const entry = buildLxEntryFromState(meta, state, name);
      if (entry.platforms.length === 0) {
        throw new Error('LX 脚本未声明任何音源平台');
      }
      nextRegistry.set(id, entry);
    } catch (err) {
      failed.push({
        id,
        name: record.meta?.name ?? id,
        error: errorMessage(err),
      });
    }
  }
  if (nextRegistry.size > 0) {
    lxRegistry.clear();
    nextRegistry.forEach((entry, id) => lxRegistry.set(id, entry));
  }
  lastLxSyncFailed = failed;
  return {
    total: index.ids.length,
    loaded: nextRegistry.size,
    failed,
    fromCache: nextRegistry.size,
  };
}

/**
 * 仅从本地缓存恢复插件（离线可用），不发起网络请求。
 * 缓存索引的 manifestUrl 与当前服务器地址不一致时视为无效。
 */
export async function hydratePluginsFromCache(): Promise<PluginSyncResult> {
  const config = await getServerConfig();
  if (config.isPlaceholder) {
    return {total: 0, loaded: 0, failed: []};
  }
  let mfResult: PluginSyncResult;
  if (registry.size > 0) {
    mfResult = {
      total: registry.size,
      loaded: registry.size,
      failed: [],
      fromCache: registry.size,
    };
  } else {
    const index = await readCacheIndex();
    if (!index || index.manifestUrl !== config.manifestUrl) {
      mfResult = {total: 0, loaded: 0, failed: []};
    } else {
      const nextRegistry = new Map<string, RegistryEntry>();
      const failed: PluginSyncFailure[] = [];
      for (const id of index.ids) {
        const record = await readCachedPlugin(id);
        if (!record || typeof record.code !== 'string' || !record.code.trim()) {
          failed.push({id, name: id, error: '本地缓存缺失'});
          continue;
        }
        try {
          const instance = loadPluginFromCode(record.code, `${id}/vendor.js`);
          const meta: UnifiedPlugin =
            record.meta && typeof record.meta === 'object'
              ? record.meta
              : {
                  id,
                  name: id,
                  origin: 'musicfree',
                  dir: '',
                  entry: 'index.js',
                  platforms: [],
                  capabilities: [],
                };
          const jsonName =
            record.pluginJson && typeof record.pluginJson.name === 'string'
              ? record.pluginJson.name.trim()
              : '';
          const name = jsonName || meta.name || id;
          const platforms = Array.isArray(meta.platforms) ? meta.platforms : [];
          nextRegistry.set(id, {id, name, platforms, instance, meta});
        } catch (err) {
          failed.push({
            id,
            name: record.meta?.name ?? id,
            error: errorMessage(err),
          });
        }
      }
      if (nextRegistry.size > 0) {
        registry.clear();
        nextRegistry.forEach((entry, id) => registry.set(id, entry));
      }
      mfResult = {
        total: index.ids.length,
        loaded: nextRegistry.size,
        failed,
        fromCache: nextRegistry.size,
      };
    }
  }
  let lxResult: LxSyncResult;
  try {
    lxResult = await hydrateLxFromCache(config.manifestUrl);
  } catch (err) {
    lxResult = {
      total: 0,
      loaded: 0,
      failed: [{id: 'lx', name: 'LX 音源', error: errorMessage(err)}],
    };
  }
  return {...mfResult, lx: lxResult};
}

/* ============================== 内存注册表 ============================== */

export function getLoadedPlugins(): LoadedPluginInfo[] {
  return Array.from(registry.values()).map(entry => ({
    id: entry.id,
    name: entry.name,
    platforms: [...entry.platforms],
    instance: entry.instance,
  }));
}

export function isSynced(): boolean {
  return registry.size > 0;
}

export function getLoadedPluginCount(): number {
  return registry.size;
}

/** 已加载的 LX 取链音源（供 UI 展示数量/平台） */
export function getLxSources(): LxSourceSummary[] {
  return Array.from(lxRegistry.values()).map(entry => ({
    id: entry.id,
    name: entry.name,
    platforms: [...entry.platforms],
    inited: !!entry.state.inited?.sources,
  }));
}

/** 当前已加载的音源汇总（MusicFree + LX） */
export function getSyncedSummary(): SyncedSummary {
  const lxEntries = Array.from(lxRegistry.values());
  const platforms = new Set<string>();
  lxEntries.forEach(entry => {
    entry.platforms.forEach(platform => platforms.add(platform));
  });
  return {
    mfCount: registry.size,
    lxCount: lxEntries.length,
    lxPlatforms: Array.from(platforms),
    lxIds: lxEntries.map(entry => entry.id),
    lxFailed: [...lastLxSyncFailed],
  };
}

/* ============================== LX 平台识别 / 映射 ============================== */

function platformFromText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim().toLowerCase();
  if (!text) return undefined;
  if (text === 'wy' || text === 'kw' || text === 'tx' || text === 'kg') {
    return text;
  }
  if (/网易|netease/.test(text)) return 'wy';
  if (/酷我|kuwo/.test(text)) return 'kw';
  if (/qq|腾讯|tencent/.test(text)) return 'tx';
  if (/酷狗|kugou/.test(text)) return 'kg';
  if (/(^|[^a-z])wy([^a-z]|$)/.test(text)) return 'wy';
  if (/(^|[^a-z])kw([^a-z]|$)/.test(text)) return 'kw';
  if (/(^|[^a-z])tx([^a-z]|$)/.test(text)) return 'tx';
  if (/(^|[^a-z])kg([^a-z]|$)/.test(text)) return 'kg';
  return undefined;
}

function platformFromRawItem(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const item = raw as Record<string, unknown>;
  const fromPlatform = platformFromText(item.platform);
  if (fromPlatform) return fromPlatform;
  const fromSource = platformFromText(item._source);
  if (fromSource) return fromSource;
  if (typeof item.url === 'string' && /music\.163\.com/i.test(item.url)) {
    return 'wy';
  }
  return undefined;
}

function detectPlatformForResolve(
  song: HostSongRef,
  entry?: RegistryEntry,
): string | undefined {
  const songAny = song as unknown as {platform?: unknown; pluginName?: unknown};
  const direct =
    platformFromText(songAny.platform) ?? platformFromRawItem(song.raw);
  if (direct) return direct;
  if (entry) {
    const fromEntry =
      platformFromText(entry.name) ??
      platformFromText(entry.platforms.join(' '));
    if (fromEntry) return fromEntry;
  }
  return platformFromText(songAny.pluginName);
}

function lxPriority(id: string): number {
  const index = LX_PRIORITY.indexOf(id);
  return index < 0 ? LX_PRIORITY.length : index;
}

/* ============================== 封面归一化 ============================== */

/** 常见封面字段（直系优先，按命中顺序取第一个非空值） */
const COVER_DIRECT_KEYS = [
  'artwork',
  'cover',
  'coverUrl',
  'cover_url',
  'picUrl',
  'pic_url',
  'imgUrl',
  'img_url',
  'imageUrl',
  'image_url',
  'pic',
  'img',
  'image',
  'thumbnail',
  'thumb',
  'poster',
  'albumCover',
  'bookCover',
];
/** 常见嵌套封面容器（如网易 al.picUrl / QQ album.picUrl / 各插件 data.*） */
const COVER_NESTED_KEYS = [
  'al',
  'album',
  'albumInfo',
  'album_info',
  'song',
  'music',
  'track',
  'data',
  'item',
  'info',
];

function pickCoverString(value: unknown, depth = 0): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') {
    const s = value.trim();
    return s ? s : undefined;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = pickCoverString(item, depth + 1);
      if (found) return found;
    }
    return undefined;
  }
  if (depth >= 3 || typeof value !== 'object') return undefined;
  const obj = value as Record<string, unknown>;
  for (const key of COVER_DIRECT_KEYS) {
    const found = pickCoverString(obj[key], depth + 1);
    if (found) return found;
  }
  // 嵌套对象（如 cover: {url} / artwork: {src}）允许 url/src 字段
  if (depth > 0) {
    for (const key of ['url', 'src', 'href']) {
      const found = pickCoverString(obj[key], depth + 1);
      if (found) return found;
    }
  }
  for (const key of COVER_NESTED_KEYS) {
    const nested = obj[key];
    if (nested && typeof nested === 'object') {
      const found = pickCoverString(nested, depth + 1);
      if (found) return found;
    }
  }
  return undefined;
}

/**
 * 归一化封面 URL：支持字符串 / 数组取第一张 / 嵌套对象（al.picUrl 等）；
 * trim、空串转 undefined、`//` 补 `https:`；相对路径保留原样（由 UI 回退排版封面）。
 */
export function normalizeCoverUrl(raw: unknown): string | undefined {
  const value = pickCoverString(raw);
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('data:') ||
    lower.startsWith('javascript:') ||
    lower === 'about:blank'
  ) {
    return undefined;
  }
  return trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
}

/** 从插件搜索 raw item 提取封面（兼容 artwork/cover/pic/img/picUrl/al.picUrl 等） */
export function extractSongCover(raw: unknown): string | undefined {
  return normalizeCoverUrl(raw);
}

/* ============================== 搜索 ============================== */

function mapHostSong(
  entry: RegistryEntry,
  raw: unknown,
  index: number,
): HostSong | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as MusicFreeMusicItem;
  const rawTitle = item.title ?? (item as {name?: unknown}).name;
  const title = typeof rawTitle === 'string' ? rawTitle.trim() : '';
  if (!title) return null;
  const rawArtist = item.artist ?? (item as {singer?: unknown}).singer;
  const artist =
    typeof rawArtist === 'string' && rawArtist.trim()
      ? rawArtist.trim()
      : '未知歌手';
  const durationNum =
    typeof item.duration === 'number' ? item.duration : Number(item.duration);
  const duration =
    Number.isFinite(durationNum) && durationNum > 0 ? durationNum : undefined;
  const cover = extractSongCover(item);
  const rawAlbum = item.album;
  const album =
    typeof rawAlbum === 'string' && rawAlbum.trim() ? rawAlbum.trim() : undefined;
  const rawId =
    item.id ?? item.songmid ?? item.hash ?? item.cid ?? `idx-${index}`;
  const platform = detectPlatformForResolve(
    {pluginId: entry.id, raw: item},
    entry,
  );
  return {
    id: `${entry.id}:${String(rawId)}`,
    pluginId: entry.id,
    pluginName: entry.name,
    ...(platform ? {platform} : {}),
    title,
    artist,
    ...(album ? {album} : {}),
    ...(duration ? {duration} : {}),
    ...(cover ? {cover} : {}),
    raw: item,
  };
}

/**
 * 对已加载的全部 MusicFree 插件并行搜索（单插件 15s 超时、失败隔离）。
 * 失败插件进入 5 分钟冷却，后续搜索暂不参与；全部冷却时兜底全量尝试。
 * 结果按 插件/标题 去重，每插件最多 20 条，总上限 120 条。
 */
export async function searchAll(
  keyword: string,
  page = 1,
): Promise<HostSearchResult> {
  const query = (keyword ?? '').trim();
  if (!query) return {songs: [], errors: []};
  const allEntries = Array.from(registry.values());
  if (allEntries.length === 0) return {songs: [], errors: []};
  const now = Date.now();
  let entries = allEntries.filter(entry => {
    const cooldown = searchCooldown.get(entry.id);
    if (!cooldown) return true;
    if (cooldown.until > now) return false;
    searchCooldown.delete(entry.id);
    return true;
  });
  if (entries.length === 0) entries = allEntries;

  const settled = await Promise.allSettled(
    entries.map(async entry => {
      if (typeof entry.instance.search !== 'function') {
        return {
          pluginId: entry.id,
          pluginName: entry.name,
          songs: [] as HostSong[],
          error: null as HostSearchError | null,
        };
      }
      try {
        const result = await withTimeout(
          Promise.resolve().then(() =>
            entry.instance.search!(query, page, 'music'),
          ),
          SEARCH_TIMEOUT_MS,
          `「${entry.name}」搜索`,
        );
        const items =
          result && Array.isArray(result.data) ? result.data : [];
        const songs: HostSong[] = [];
        for (let i = 0; i < items.length && songs.length < PER_PLUGIN_LIMIT; i++) {
          const mapped = mapHostSong(entry, items[i], i);
          if (mapped) songs.push(mapped);
        }
        searchCooldown.delete(entry.id);
        return {
          pluginId: entry.id,
          pluginName: entry.name,
          songs,
          error: null as HostSearchError | null,
        };
      } catch (err) {
        const message = errorMessage(err);
        searchCooldown.set(entry.id, {
          until: Date.now() + SEARCH_FAIL_COOLDOWN_MS,
          reason: message,
        });
        return {
          pluginId: entry.id,
          pluginName: entry.name,
          songs: [] as HostSong[],
          error: {
            pluginId: entry.id,
            pluginName: entry.name,
            message,
          },
        };
      }
    }),
  );

  const songs: HostSong[] = [];
  const errors: HostSearchError[] = [];
  const seen = new Set<string>();

  settled.forEach(item => {
    if (item.status === 'rejected') {
      errors.push({
        pluginId: 'unknown',
        pluginName: '未知插件',
        message: errorMessage(item.reason),
      });
      return;
    }
    const value = item.value;
    if (value.error) errors.push(value.error);
    for (const song of value.songs) {
      if (songs.length >= TOTAL_SONG_LIMIT) break;
      const dedupeKey = `${song.pluginId}::${song.title.trim().toLowerCase()}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      songs.push(song);
    }
  });

  return {songs, errors};
}

/* ============================== 取链 / 歌词 ============================== */

function normalizeMfMediaSource(
  result: MusicFreeMediaSource | null | undefined,
): {url: string; headers: Record<string, string>; userAgent?: string} | null {
  let url = typeof result?.url === 'string' ? result.url.trim() : '';
  if (!url) return null;
  if (url.startsWith('//')) url = `https:${url}`;
  const headers: Record<string, string> = {};
  if (result?.headers && typeof result.headers === 'object') {
    Object.keys(result.headers).forEach(key => {
      const value = (result!.headers as Record<string, unknown>)[key];
      if (value !== undefined && value !== null) {
        headers[key] = String(value);
      }
    });
  }
  let userAgent =
    typeof result?.userAgent === 'string' && result.userAgent.trim()
      ? result.userAgent.trim()
      : undefined;
  if (!userAgent) {
    const uaKey = Object.keys(headers).find(
      key => key.toLowerCase() === 'user-agent',
    );
    if (uaKey) userAgent = headers[uaKey];
  }
  return userAgent ? {url, headers, userAgent} : {url, headers};
}

function strValue(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function pickRawValue(
  raw: Record<string, unknown>,
  keys: string[],
): unknown {
  for (const key of keys) {
    const value = raw[key];
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return undefined;
}

/** 把 MusicFree 搜索结果的 raw item 映射为 LX 脚本期望的 musicInfo */
function buildLxMusicInfo(
  song: HostSongRef,
  platform: string,
): Record<string, unknown> {
  const raw = (
    song.raw && typeof song.raw === 'object' ? song.raw : {}
  ) as Record<string, unknown>;
  const idValue = pickRawValue(raw, [
    'songmid',
    'songId',
    'songid',
    'id',
    'musicId',
    'mid',
    'rid',
    'hash',
  ]);
  const songmid = strValue(idValue).replace(/^MUSIC_/i, '');
  const hashValue = strValue(pickRawValue(raw, ['hash']));
  const mediaMid = strValue(
    pickRawValue(raw, ['strMediaMid', 'mediaMid', 'mid']),
  );
  const copyrightId =
    strValue(pickRawValue(raw, ['copyrightId', 'copyrightid'])) || '0';
  const title = strValue(
    pickRawValue(raw, ['title', 'name', 'songName', 'songname']),
  );
  const artistRaw = raw.artist ?? raw.singer;
  let singer = '';
  if (typeof artistRaw === 'string') {
    singer = artistRaw;
  } else if (Array.isArray(artistRaw)) {
    singer = artistRaw
      .map(item => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object' && 'name' in item) {
          return String((item as {name?: unknown}).name ?? '');
        }
        return '';
      })
      .filter(Boolean)
      .join(' / ');
  }
  const album = strValue(pickRawValue(raw, ['album', 'albumName']));

  const musicInfo: Record<string, unknown> = {
    songmid,
    songId: songmid,
    strMediaMid: mediaMid || songmid,
    copyrightId,
    name: title,
    singer,
    albumName: album,
    album,
    id: idValue,
  };
  const hash = platform === 'kg' ? hashValue || songmid : hashValue;
  if (hash) musicInfo.hash = hash;
  if (platform === 'kw') musicInfo.rid = songmid;
  const durationNum = Number(raw.duration);
  if (Number.isFinite(durationNum) && durationNum > 0) {
    musicInfo.duration = durationNum;
    musicInfo.interval = durationNum;
  }
  if (raw.albumId !== undefined) musicInfo.albumId = raw.albumId;
  if (raw.albumMid !== undefined) musicInfo.albumMid = raw.albumMid;
  if (raw.mid !== undefined) musicInfo.mid = raw.mid;
  return musicInfo;
}

/** 把中文/统一音质值映射为 MusicFree 插件约定的 quality 参数 */
function mapMfQuality(quality: string): string {
  const q = String(quality || '').toLowerCase();
  if (
    q === '无损' ||
    q === 'flac' ||
    q === 'lossless' ||
    q === 'super' ||
    q === 'hires' ||
    q === 'flac24bit' ||
    q === 'master'
  ) {
    return 'super';
  }
  if (q === '较高' || q === 'high' || q === '320k' || q === '192k') {
    return 'high';
  }
  if (q === '标准' || q === 'standard' || q === 'low' || q === '128k') {
    return 'standard';
  }
  return quality || 'standard';
}

/** 由返回直链推断实际音质（仅能做保守判断；未知返回 undefined 由调用方按请求音质兜底） */
function inferStreamQuality(url: string, requested: string): string | undefined {
  const path = String(url || '').split(/[?#]/)[0].toLowerCase();
  if (path.endsWith('.flac')) return 'flac';
  const mapped = mapRequestedQuality(requested);
  if (mapped === '128k' || mapped === '320k') return mapped;
  return undefined;
}

function mapRequestedQuality(quality: string): string {
  const q = String(quality || '').toLowerCase();
  if (q === 'standard' || q === 'low' || q === '128k' || q === '标准') {
    return '128k';
  }
  if (q === 'high' || q === '320k' || q === '192k' || q === '较高') {
    return '320k';
  }
  if (q === 'super' || q === 'flac' || q === 'lossless' || q === '无损') {
    return 'flac';
  }
  if (q === 'flac24bit' || q === 'hires' || q === 'master') {
    return 'flac24bit';
  }
  return q || '128k';
}

function pickLxQuality(
  entry: LxRegistryEntry,
  platform: string,
  requested: string,
): string {
  const supported = entry.qualitys[platform] ?? [];
  const mapped = mapRequestedQuality(requested);
  if (supported.length === 0 || supported.includes(mapped)) return mapped;
  if (supported.includes('128k')) return '128k';
  return supported[0];
}

interface LxFallbackOutcome {
  stream: ResolvedStream | null;
  notes: string[];
}

async function resolveWithLxFallback(
  song: HostSongRef,
  entry: RegistryEntry | undefined,
  quality: string,
): Promise<LxFallbackOutcome> {
  const notes: string[] = [];
  if (lxRegistry.size === 0) return {stream: null, notes};
  const platform = detectPlatformForResolve(song, entry);
  if (!platform || !LX_PLATFORM_CODES.includes(platform)) {
    return {stream: null, notes};
  }
  const candidates = Array.from(lxRegistry.values())
    .filter(item => item.platforms.includes(platform))
    .sort((a, b) => lxPriority(a.id) - lxPriority(b.id));
  if (candidates.length === 0) {
    notes.push(`无支持 ${platform} 的 LX 源`);
    return {stream: null, notes};
  }
  const musicInfo = buildLxMusicInfo(song, platform);
  if (!musicInfo.songmid && !musicInfo.id) {
    notes.push('缺少歌曲 ID，无法交给 LX 源');
    return {stream: null, notes};
  }
  const attempts = candidates.slice(0, LX_MAX_ATTEMPTS);
  for (const lxEntry of attempts) {
    const lxQuality = pickLxQuality(lxEntry, platform, quality);
    try {
      const resolved = await resolveWithLx(
        lxEntry.state,
        platform,
        musicInfo,
        lxQuality,
        LX_RESOLVE_TIMEOUT_MS,
      );
      const headers: Record<string, string> = {...(resolved.headers ?? {})};
      const uaKey = Object.keys(headers).find(
        key => key.toLowerCase() === 'user-agent',
      );
      const stream: ResolvedStream = {
        url: resolved.url,
        headers,
        resolvedBy: lxEntry.id,
        resolvedSource: 'lx',
        quality: lxQuality,
      };
      if (uaKey) stream.userAgent = headers[uaKey];
      return {stream, notes};
    } catch (err) {
      notes.push(`${lxEntry.id}: ${errorMessage(err)}`);
    }
  }
  if (candidates.length > attempts.length) {
    notes.push(`另有 ${candidates.length - attempts.length} 个 LX 源未尝试`);
  }
  return {stream: null, notes};
}

/**
 * 取链：先调用歌曲所属 MusicFree 插件 getMediaSource；
 * 失败或返回空时按优先级串行回退已初始化的 LX 音源（wy/kw/tx/kg）。
 */
export async function resolveUrl(
  song: HostSongRef,
  quality = 'standard',
): Promise<ResolvedStream> {
  if (!song || !song.pluginId) {
    throw new Error('缺少音源插件信息，无法取链');
  }
  const entry = registry.get(song.pluginId);
  const mfErrors: string[] = [];
  let mfResolved: ResolvedStream | null = null;
  if (!entry) {
    mfErrors.push(`音源插件未加载：${song.pluginId}`);
  } else if (typeof entry.instance.getMediaSource !== 'function') {
    mfErrors.push(`音源「${entry.name}」不支持获取播放地址`);
  } else {
    try {
      const result = await withTimeout(
        Promise.resolve().then(() =>
          entry.instance.getMediaSource!(song.raw, mapMfQuality(quality)),
        ),
        RESOLVE_TIMEOUT_MS,
        `「${entry.name}」取链`,
      );
      const normalized = normalizeMfMediaSource(result);
      if (normalized) {
        const inferred = inferStreamQuality(normalized.url, quality);
        mfResolved = {
          ...normalized,
          resolvedBy: entry.id,
          resolvedSource: 'musicfree',
          ...(inferred ? {quality: inferred} : {}),
        };
      } else {
        mfErrors.push(
          `音源「${entry.name}」未返回可用播放地址（可能为 VIP / 版权受限曲目）`,
        );
      }
    } catch (err) {
      mfErrors.push(`音源「${entry.name}」取链失败：${errorMessage(err)}`);
    }
  }
  if (mfResolved) return mfResolved;

  const lxOutcome = await resolveWithLxFallback(song, entry, quality);
  if (lxOutcome.stream) return lxOutcome.stream;
  const lxDetail =
    lxOutcome.notes.length > 0
      ? `；LX 回退已尝试：${lxOutcome.notes.join('；')}`
      : '；无可用的 LX 回退音源';
  throw new Error(`${mfErrors.join('；') || '取链失败'}${lxDetail}`);
}

/** 歌词源信息（供播放器「歌词源」按钮切换/重拉） */
export interface LyricSourceInfo {
  pluginId: string;
  pluginName: string;
}

async function fetchLyricFromEntry(
  entry: RegistryEntry,
  raw: unknown,
): Promise<HostLyric | null> {
  if (typeof entry.instance.getLyric !== 'function') return null;
  try {
    const result = await withTimeout(
      Promise.resolve().then(() => entry.instance.getLyric!(raw as MusicFreeMusicItem)),
      LYRIC_TIMEOUT_MS,
      `「${entry.name}」歌词`,
    );
    if (!result || typeof result !== 'object') return null;
    const rawLyric = result.lyric ?? result.rawLrc ?? result.lrc;
    const lyric = typeof rawLyric === 'string' ? rawLyric.trim() : '';
    if (!lyric) return null;
    const rawTrans = result.tlyric ?? result.translation;
    const tlyric =
      typeof rawTrans === 'string' && rawTrans.trim()
        ? rawTrans.trim()
        : undefined;
    return tlyric ? {lyric, tlyric} : {lyric};
  } catch {
    return null;
  }
}

/** 调用歌曲所属插件 getLyric；无歌词或失败静默返回 null */
export async function getLyric(
  song: HostSongRef,
): Promise<HostLyric | null> {
  if (!song || !song.pluginId) return null;
  const entry = registry.get(song.pluginId);
  if (!entry || typeof entry.instance.getLyric !== 'function') return null;
  return fetchLyricFromEntry(entry, song.raw);
}

/**
 * 列出可用于歌词的已加载插件：歌曲所属插件优先，其次其余具备 getLyric 的插件（按注册顺序）。
 * 未传 song 时返回全部具备 getLyric 的插件。
 */
export function listLyricSources(song?: HostSongRef): LyricSourceInfo[] {
  const out: LyricSourceInfo[] = [];
  const seen = new Set<string>();
  const push = (entry: RegistryEntry | undefined): void => {
    if (!entry || seen.has(entry.id)) return;
    if (typeof entry.instance.getLyric !== 'function') return;
    seen.add(entry.id);
    out.push({pluginId: entry.id, pluginName: entry.name});
  };
  if (song?.pluginId) push(registry.get(song.pluginId));
  registry.forEach(entry => push(entry));
  return out;
}

/** 仅返回歌词源插件 id 列表（顺序同 listLyricSources） */
export function listLyricPluginIds(song?: HostSongRef): string[] {
  return listLyricSources(song).map(s => s.pluginId);
}

/** 指定插件 id 拉取歌词（「歌词源」切换用）；失败/无歌词返回 null */
export async function getLyricFromPlugin(
  song: HostSongRef,
  pluginId: string,
): Promise<HostLyric | null> {
  if (!song) return null;
  const entry = registry.get(pluginId);
  if (!entry || typeof entry.instance.getLyric !== 'function') return null;
  return fetchLyricFromEntry(entry, song.raw);
}
