/**
 * 悦动三界 · 每日巡检（真实网络检查，纯 TS + fetch + AsyncStorage）
 *
 * 检查当前生效的服务器清单地址（「我的」页保存的地址，未配置时回退默认地址）：
 *   1) manifest：GET 清单，HTTP 2xx 且 JSON 含 entries；
 *   2) vod：GET entries.vod.list 文件并统计影视源条数，成功后再对首个 maccms 源
 *      做一次轻量 `ac=list&pg=1` 探活（5s 超时；探活仅作参考写入 detail，不改变该项 ok）；
 *   3) live：GET entries.live.list 并统计直播源条数；
 *   4) book：GET entries.book.recommended 并统计书源条数；
 *   5) plugins：GET entries.music.unifiedPlugins 并统计音乐插件数。
 *
 * 判定规则：
 *   - 按项独立超时：manifest / vod / live / plugins 各 10000ms，book（约 3.2MB 书源清单）
 *     放宽到 15000ms；manifest 成功后其余 4 项仍并发执行，不串行；
 *   - HTTP 非 2xx / 超时 / JSON 解析失败 / 结构缺少源数组 / 有效条数为 0 均判该项失败，
 *     超时文案注明该项实际超时秒数（如「超时（15s）」）；
 *   - 任一项失败 report.ok 即为 false；结果自动持久化到 AsyncStorage（ydsj_inspect_v1）。
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import {SOURCE_FILES} from './manifest';
import type {SourcesManifest} from './manifest';
import {getServerConfig, isPlaceholderManifestUrl} from './remoteSources';

/* ============================== 类型 / 常量 ============================== */

export type InspectionKey = 'manifest' | 'vod' | 'live' | 'book' | 'plugins';

export interface InspectionItem {
  key: InspectionKey;
  label: string;
  ok: boolean;
  detail: string;
  elapsedMs: number;
}

export interface InspectionReport {
  at: number;
  ok: boolean;
  elapsedMs: number;
  manifestUrl: string;
  items: InspectionItem[];
}

/** 巡检结果持久化键：InspectionReport JSON */
export const INSPECTION_STORAGE_KEY = 'ydsj_inspect_v1';
/** 单项请求默认超时（ms）：manifest / vod / live / plugins */
export const INSPECTION_TIMEOUT_MS = 10000;
/** 书源清单请求超时（ms）：约 3.2MB，慢网下单独放宽到 15s */
export const INSPECTION_BOOK_TIMEOUT_MS = 15000;
/** 各检查项默认超时（ms），按项区分；探活仍固定使用 VOD_PROBE_TIMEOUT_MS */
export const INSPECTION_ITEM_TIMEOUT_MS: Record<InspectionKey, number> = {
  manifest: INSPECTION_TIMEOUT_MS,
  vod: INSPECTION_TIMEOUT_MS,
  live: INSPECTION_TIMEOUT_MS,
  book: INSPECTION_BOOK_TIMEOUT_MS,
  plugins: INSPECTION_TIMEOUT_MS,
};
/** 首个 maccms 源 ac=list 探活超时（ms） */
export const VOD_PROBE_TIMEOUT_MS = 5000;

const INSPECTION_KEYS: InspectionKey[] = [
  'manifest',
  'vod',
  'live',
  'book',
  'plugins',
];

const LABELS: Record<InspectionKey, string> = {
  manifest: '服务器清单',
  vod: '影视源',
  live: '直播源',
  book: '书源',
  plugins: '音乐插件',
};

/** 各域源文件可能出现的数组字段（兼容服务器多种 JSON 结构） */
export const SOURCE_ARRAY_KEYS: Record<
  Exclude<InspectionKey, 'manifest'>,
  string[]
> = {
  vod: ['sources', 'list', 'items', 'data'],
  live: ['sources', 'list', 'items', 'data'],
  book: ['bookSources', 'sources', 'list', 'items', 'data'],
  plugins: ['plugins', 'sources', 'list', 'items', 'data'],
};

export interface InspectOptions {
  /** 覆盖各检查项默认超时（默认按项：book 15000ms，其余 10000ms） */
  timeoutMs?: number;
  /** 首个 maccms 源探活超时（默认 5000ms） */
  vodProbeTimeoutMs?: number;
  /** 是否做 maccms 探活（默认 true） */
  probeVod?: boolean;
  /** 可注入 fetch（测试用） */
  fetchImpl?: typeof fetch;
  /** 可注入时钟（测试用） */
  now?: () => number;
}

/* ============================== 纯工具函数 ============================== */

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** 解析 JSON 文本（去除 BOM 与首尾空白），返回结构化结果 */
export function parseInspectionJson(
  text: string,
): {ok: true; value: unknown} | {ok: false; error: string} {
  const raw = (text ?? '').replace(/^\uFEFF/, '').trim();
  if (!raw) return {ok: false, error: '响应为空'};
  try {
    return {ok: true, value: JSON.parse(raw)};
  } catch {
    return {ok: false, error: 'JSON 解析失败'};
  }
}

/** 清单校验：必须是对象且 entries 为对象 */
export function normalizeManifest(raw: unknown): SourcesManifest | null {
  if (!isRecord(raw)) return null;
  if (!isRecord(raw.entries)) return null;
  return raw as unknown as SourcesManifest;
}

/**
 * 从多种常见 JSON 结构提取源数组：
 *   - 顶层数组；
 *   - `{sources: [...]}` / `{list: [...]}` / `{items: [...]}` / `{plugins: [...]}`；
 *   - 上述字段为 `{id: {...}}` 映射对象时取 value 列表。
 * 无法识别返回 null。
 */
export function extractSourceArray(
  raw: unknown,
  preferredKeys: string[] = ['sources', 'list', 'items', 'data'],
): unknown[] | null {
  if (Array.isArray(raw)) return raw;
  if (!isRecord(raw)) return null;
  for (const key of preferredKeys) {
    const value = raw[key];
    if (Array.isArray(value)) return value;
    if (isRecord(value)) {
      const values = Object.values(value);
      if (values.length > 0 && values.every(item => isRecord(item))) {
        return values;
      }
    }
  }
  return null;
}

/** 统计有效源条数（对象条目）；结构无法识别返回 null */
export function countSourceEntries(
  raw: unknown,
  preferredKeys: string[] = ['sources', 'list', 'items', 'data'],
): number | null {
  const arr = extractSourceArray(raw, preferredKeys);
  if (!arr) return null;
  return arr.filter(item => isRecord(item)).length;
}

/**
 * 解析源文件相对路径为完整 URL：
 * 优先 manifest.baseUrl（非占位）；否则以传入的清单地址去掉最后一段作为根目录。
 */
export function resolveInspectionUrl(
  manifestUrl: string,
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
    base = (manifestUrl ?? '').replace(/\/[^/]*$/, '').replace(/\/+$/, '');
  }
  return `${base}${normalizedPath}`;
}

/** 巡检时间文案：`MM-DD HH:mm`（如 "12-29 13:20"） */
export function formatInspectionTime(ts: number): string {
  const d = new Date(ts);
  if (!Number.isFinite(ts) || Number.isNaN(d.getTime())) return '--';
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

/** 校验并规整持久化的巡检报告（非法返回 null） */
export function normalizeInspectionReport(
  raw: unknown,
): InspectionReport | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.at !== 'number' || !Number.isFinite(raw.at)) return null;
  if (!Array.isArray(raw.items)) return null;
  const items: InspectionItem[] = [];
  for (const entry of raw.items) {
    if (!isRecord(entry)) continue;
    const key = entry.key;
    if (
      typeof key !== 'string' ||
      !INSPECTION_KEYS.includes(key as InspectionKey)
    ) {
      continue;
    }
    items.push({
      key: key as InspectionKey,
      label:
        typeof entry.label === 'string' && entry.label
          ? entry.label
          : LABELS[key as InspectionKey],
      ok: entry.ok === true,
      detail: typeof entry.detail === 'string' ? entry.detail : '',
      elapsedMs:
        typeof entry.elapsedMs === 'number' &&
        Number.isFinite(entry.elapsedMs)
          ? entry.elapsedMs
          : 0,
    });
  }
  if (items.length === 0) return null;
  return {
    at: raw.at,
    ok: raw.ok === true,
    elapsedMs:
      typeof raw.elapsedMs === 'number' && Number.isFinite(raw.elapsedMs)
        ? raw.elapsedMs
        : 0,
    manifestUrl: typeof raw.manifestUrl === 'string' ? raw.manifestUrl : '',
    items,
  };
}

/* ============================== 网络检查 ============================== */

class InspectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InspectError';
  }
}

function errorMessage(err: unknown): string {
  if (err instanceof InspectError) return err.message;
  if (err instanceof Error) return err.message || '未知错误';
  return String(err);
}

/** 带超时 GET 文本；HTTP 非 2xx 抛出 `HTTP xxx`，abort 抛出 `超时（Ns）` */
async function requestText(
  url: string,
  timeoutMs: number,
  doFetch: typeof fetch,
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let res: Response;
    try {
      res = await doFetch(url, {
        method: 'GET',
        signal: controller.signal,
        headers: {Accept: 'application/json, text/plain, */*'},
      });
    } catch (err) {
      if (controller.signal.aborted) {
        throw new InspectError(`超时（${Math.round(timeoutMs / 1000)}s）`);
      }
      const msg = err instanceof Error ? err.message : String(err);
      throw new InspectError(msg ? `网络错误：${msg}` : '网络错误');
    }
    if (!res.ok) throw new InspectError(`HTTP ${res.status}`);
    try {
      return await res.text();
    } catch (err) {
      if (controller.signal.aborted) {
        throw new InspectError(`超时（${Math.round(timeoutMs / 1000)}s）`);
      }
      const msg = err instanceof Error ? err.message : String(err);
      throw new InspectError(msg ? `读取失败：${msg}` : '读取失败');
    }
  } finally {
    clearTimeout(timer);
  }
}

function failedItem(
  key: InspectionKey,
  detail: string,
  elapsedMs: number,
): InspectionItem {
  const text = detail.startsWith('失败：') ? detail : `失败：${detail}`;
  return {key, label: LABELS[key], ok: false, detail: text, elapsedMs};
}

async function checkManifest(
  manifestUrl: string,
  timeoutMs: number,
  doFetch: typeof fetch,
  now: () => number,
): Promise<{item: InspectionItem; manifest: SourcesManifest | null}> {
  const start = now();
  const elapsed = (): number => Math.max(0, now() - start);
  if (isPlaceholderManifestUrl(manifestUrl)) {
    return {
      item: failedItem('manifest', '未配置服务器地址', 0),
      manifest: null,
    };
  }
  if (!/^https?:\/\//i.test(manifestUrl)) {
    return {
      item: failedItem('manifest', '地址无效（需 http(s):// 开头）', 0),
      manifest: null,
    };
  }
  try {
    const text = await requestText(manifestUrl, timeoutMs, doFetch);
    const parsed = parseInspectionJson(text);
    if (!parsed.ok) {
      return {
        item: failedItem('manifest', parsed.error, elapsed()),
        manifest: null,
      };
    }
    const manifest = normalizeManifest(parsed.value);
    if (!manifest) {
      return {
        item: failedItem('manifest', '清单格式不符（缺少 entries）', elapsed()),
        manifest: null,
      };
    }
    const domains = Object.keys(manifest.entries ?? {});
    const updated =
      typeof manifest.updatedAt === 'string' && manifest.updatedAt
        ? ` · ${manifest.updatedAt}`
        : '';
    return {
      item: {
        key: 'manifest',
        label: LABELS.manifest,
        ok: true,
        detail: `清单有效 · ${domains.length} 个域${updated}`,
        elapsedMs: elapsed(),
      },
      manifest,
    };
  } catch (err) {
    return {
      item: failedItem('manifest', errorMessage(err), elapsed()),
      manifest: null,
    };
  }
}

interface SourceListResult {
  item: InspectionItem;
  entries: Record<string, unknown>[] | null;
  start: number;
}

async function checkSourceList(params: {
  key: Exclude<InspectionKey, 'manifest'>;
  url: string;
  timeoutMs: number;
  doFetch: typeof fetch;
  now: () => number;
}): Promise<SourceListResult> {
  const {key, url, timeoutMs, doFetch, now} = params;
  const start = now();
  const elapsed = (): number => Math.max(0, now() - start);
  if (!url) {
    return {
      item: failedItem(key, '未配置源文件地址', 0),
      entries: null,
      start,
    };
  }
  try {
    const text = await requestText(url, timeoutMs, doFetch);
    const parsed = parseInspectionJson(text);
    if (!parsed.ok) throw new InspectError(parsed.error);
    const arr = extractSourceArray(parsed.value, SOURCE_ARRAY_KEYS[key]);
    if (!arr) throw new InspectError('数据结构不符（缺少源数组）');
    const entries = arr.filter(isRecord);
    if (entries.length === 0) throw new InspectError('源列表为空');
    return {
      item: {
        key,
        label: LABELS[key],
        ok: true,
        detail: `${entries.length} 个${LABELS[key]}`,
        elapsedMs: elapsed(),
      },
      entries,
      start,
    };
  } catch (err) {
    return {
      item: failedItem(key, errorMessage(err), elapsed()),
      entries: null,
      start,
    };
  }
}

/**
 * 对首个 maccms 源做轻量 ac=list 探活；返回附加到 detail 的文案。
 * 探活失败仅在 detail 注明，不影响影视源文件项的 ok 判定。
 */
async function probeVodSource(
  entries: Record<string, unknown>[],
  timeoutMs: number,
  doFetch: typeof fetch,
): Promise<string> {
  const first = entries.find(
    entry =>
      typeof entry.api === 'string' && /^https?:\/\//i.test(entry.api.trim()),
  );
  if (!first) return '';
  const api = (first.api as string).trim();
  const name =
    typeof first.name === 'string' && first.name.trim()
      ? first.name.trim()
      : api;
  const sep = api.includes('?') ? '&' : '?';
  try {
    const text = await requestText(
      `${api}${sep}ac=list&pg=1`,
      timeoutMs,
      doFetch,
    );
    const parsed = parseInspectionJson(text);
    if (!parsed.ok) throw new InspectError(parsed.error);
    return ` · 探活「${name}」正常`;
  } catch (err) {
    return ` · 探活「${name}」失败（${errorMessage(err)}）`;
  }
}

/**
 * 按指定清单地址执行一次完整巡检（不读写服务器配置以外的全局状态；
 * 可注入 fetch / now 做 Node 单测）。不持久化，由 runInspection 负责保存。
 */
export async function inspectServer(
  manifestUrl: string,
  options: InspectOptions = {},
): Promise<InspectionReport> {
  const now = options.now ?? (() => Date.now());
  const start = now();
  const timeoutFor = (key: InspectionKey): number =>
    options.timeoutMs ?? INSPECTION_ITEM_TIMEOUT_MS[key];
  const probeTimeoutMs = options.vodProbeTimeoutMs ?? VOD_PROBE_TIMEOUT_MS;
  const doFetch = options.fetchImpl ?? fetch;
  const probeVod = options.probeVod !== false;

  const manifestRes = await checkManifest(
    manifestUrl,
    timeoutFor('manifest'),
    doFetch,
    now,
  );
  const items: InspectionItem[] = [manifestRes.item];
  const manifest = manifestRes.manifest;

  if (!manifest) {
    const reason = manifestRes.item.detail.replace(/^失败：/, '');
    items.push(
      failedItem('vod', `清单不可用（${reason}）`, 0),
      failedItem('live', `清单不可用（${reason}）`, 0),
      failedItem('book', `清单不可用（${reason}）`, 0),
      failedItem('plugins', `清单不可用（${reason}）`, 0),
    );
  } else {
    const entries = manifest.entries ?? {};
    const vodUrl = resolveInspectionUrl(
      manifestUrl,
      manifest,
      entries.vod?.list ?? SOURCE_FILES.vod,
    );
    const liveUrl = resolveInspectionUrl(
      manifestUrl,
      manifest,
      entries.live?.list ?? SOURCE_FILES.live,
    );
    const bookUrl = resolveInspectionUrl(
      manifestUrl,
      manifest,
      entries.book?.recommended ?? SOURCE_FILES.bookRecommended,
    );
    const pluginsUrl = resolveInspectionUrl(
      manifestUrl,
      manifest,
      entries.music?.unifiedPlugins ?? SOURCE_FILES.unifiedMusicPlugins,
    );

    const runVod = async (): Promise<InspectionItem> => {
      const res = await checkSourceList({
        key: 'vod',
        url: vodUrl,
        timeoutMs: timeoutFor('vod'),
        doFetch,
        now,
      });
      if (probeVod && res.item.ok && res.entries) {
        const note = await probeVodSource(res.entries, probeTimeoutMs, doFetch);
        if (note) {
          return {
            ...res.item,
            detail: `${res.item.detail}${note}`,
            elapsedMs: Math.max(0, now() - res.start),
          };
        }
      }
      return res.item;
    };

    const [vodItem, liveRes, bookRes, pluginsRes] = await Promise.all([
      runVod(),
      checkSourceList({
        key: 'live',
        url: liveUrl,
        timeoutMs: timeoutFor('live'),
        doFetch,
        now,
      }),
      checkSourceList({
        key: 'book',
        url: bookUrl,
        timeoutMs: timeoutFor('book'),
        doFetch,
        now,
      }),
      checkSourceList({
        key: 'plugins',
        url: pluginsUrl,
        timeoutMs: timeoutFor('plugins'),
        doFetch,
        now,
      }),
    ]);
    items.push(vodItem, liveRes.item, bookRes.item, pluginsRes.item);
  }

  const finishedAt = now();
  return {
    at: finishedAt,
    ok: items.every(item => item.ok),
    elapsedMs: Math.max(0, finishedAt - start),
    manifestUrl,
    items,
  };
}

/* ============================== 持久化 / 对外入口 ============================== */

async function saveLastInspection(report: InspectionReport): Promise<void> {
  try {
    await AsyncStorage.setItem(
      INSPECTION_STORAGE_KEY,
      JSON.stringify(report),
    );
  } catch {
    // 持久化失败不影响本次返回
  }
}

/** 读取上次巡检结果（无记录或数据损坏返回 null） */
export async function loadLastInspection(): Promise<InspectionReport | null> {
  try {
    const raw = await AsyncStorage.getItem(INSPECTION_STORAGE_KEY);
    if (!raw) return null;
    return normalizeInspectionReport(JSON.parse(raw));
  } catch {
    return null;
  }
}

/**
 * 执行每日巡检：使用当前生效的服务器清单地址（「我的」页已保存配置，
 * 未配置时为默认地址），自动持久化结果并返回报告。
 */
export async function runInspection(): Promise<InspectionReport> {
  const config = await getServerConfig();
  const report = await inspectServer(config.manifestUrl);
  await saveLastInspection(report);
  return report;
}
