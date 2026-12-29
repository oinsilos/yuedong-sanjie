/**
 * 悦动三界 · 影视真实数据层（maccms v10 采集接口直连，纯 TS + fetch）
 *
 * 数据来源：server/vod/maccms_verified.json 中 11 个已实测可播的 maccms 接口。
 * 标准参数：
 *   ?ac=list&pg=1           列表（不支持时回退 ac=videolist）
 *   ?ac=detail&wd=关键词     搜索（不支持时回退 ac=videolist&wd=）
 *   ?ac=detail&ids=ID       详情（不支持时回退 ac=videolist&ids=）
 * 返回 {code, list:[{vod_id, vod_name, vod_pic, vod_year, vod_remarks, type_name,
 *   vod_content, vod_play_from, vod_play_url, ...}]}，部分源可能返回 JSONP 包裹。
 *
 * 源清单远程优先：启动/进入影视屏时调用 hydrateVodSources()（幂等入口 ensureVodSources），
 * 从服务器清单 entries.vod.list 拉取并原地替换 VOD_SOURCES；拉取失败或为空时回退
 * 下方内联 11 条兜底快照（仅离线容错，可用 getVodSourceOrigin() 标注来源）。
 *
 * 本文件不依赖 React Native / 路径别名，可被 Node 直接导入做接口自测。
 */
import {loadVodSources} from './remoteSources';
import type {VodSourceRemote} from './remoteSources';

/* ============================== 源清单 ============================== */

export interface VodSourceApi {
  name: string;
  api: string;
  /** 片库总量（来自实测清单） */
  total: number;
  /** 是否支持搜索（天涯资源不支持搜索） */
  search: boolean;
  verified: boolean;
  /** 实测验证片名（远程清单可选字段） */
  verifiedTitle?: string;
  /** 实测可播集数（远程清单可选字段） */
  episodes?: number;
}

export const DEFAULT_VOD_SOURCE_NAME = '光速资源';

/** 内联兜底快照（仅离线容错；正常情况下由服务器清单 hydrate 覆盖） */
const EMBEDDED_VOD_SOURCES: VodSourceApi[] = [
  {
    name: '光速资源',
    api: 'https://api.guangsuapi.com/api.php/provide/vod',
    total: 122070,
    search: true,
    verified: true,
  },
  {
    name: '红牛资源',
    api: 'https://www.hongniuzy2.com/api.php/provide/vod',
    total: 121520,
    search: true,
    verified: true,
  },
  {
    name: '华为吧',
    api: 'https://hhzyapi.com/api.php/provide/vod',
    total: 121202,
    search: true,
    verified: true,
  },
  {
    name: '虎牙资源',
    api: 'https://www.huyaapi.com/api.php/provide/vod',
    total: 121007,
    search: true,
    verified: true,
  },
  {
    name: '虎牙(from/hym3u8)',
    api: 'https://www.huyaapi.com/api.php/provide/vod/from/hym3u8',
    total: 121007,
    search: true,
    verified: true,
  },
  {
    name: '极速资源',
    api: 'https://jisuzy.com/api.php/provide/vod',
    total: 120446,
    search: true,
    verified: true,
  },
  {
    name: '非凡资源',
    api: 'https://ffzy.tv/api.php/provide/vod',
    total: 99903,
    search: true,
    verified: true,
  },
  {
    name: '魔都资源',
    api: 'https://www.mdzyapi.com/api.php/provide/vod',
    total: 93949,
    search: true,
    verified: true,
  },
  {
    name: '天涯资源',
    api: 'https://tyyszy.com/api.php/provide/vod',
    total: 78759,
    search: false,
    verified: true,
  },
  {
    name: '360资源',
    api: 'https://360zy.com/api.php/provide/vod',
    total: 78021,
    search: true,
    verified: true,
  },
  {
    name: '百度资源',
    api: 'https://api.apibdzy.com/api.php/provide/vod',
    total: 50281,
    search: true,
    verified: true,
  },
];

/**
 * 当前生效的影视采集源列表。保持数组引用不变（hydrate 时原地替换内容），
 * 因此现有 `VOD_SOURCES.xxx` 调用方与界面无需改动即可看到远程源。
 */
export const VOD_SOURCES: VodSourceApi[] = EMBEDDED_VOD_SOURCES.map(s => ({
  ...s,
}));

export type VodSourceOrigin = 'remote' | 'embedded';

let vodSourceOrigin: VodSourceOrigin = 'embedded';

/** 当前影视源来源：remote=服务器清单下发，embedded=内联 11 条兜底 */
export function getVodSourceOrigin(): VodSourceOrigin {
  return vodSourceOrigin;
}

/** 是否正在使用服务器下发的影视源 */
export function isUsingRemoteSources(): boolean {
  return vodSourceOrigin === 'remote';
}

let activeSourceName: string = DEFAULT_VOD_SOURCE_NAME;

/** 默认源（光速资源） */
export function getDefaultSource(): VodSourceApi {
  return VOD_SOURCES[0];
}

/** 按源名称查找（先精确匹配，再做包含匹配） */
export function getSourceByName(name?: string | null): VodSourceApi | undefined {
  if (!name) return undefined;
  const key = name.trim();
  if (!key) return undefined;
  const exact = VOD_SOURCES.find(s => s.name === key);
  if (exact) return exact;
  return (
    VOD_SOURCES.find(s => s.name.includes(key)) ??
    VOD_SOURCES.find(s => key.includes(s.name))
  );
}

/** 按接口地址查找 */
export function getSourceByApi(api?: string | null): VodSourceApi | undefined {
  if (!api) return undefined;
  const key = api.trim().replace(/\/+$/, '');
  return VOD_SOURCES.find(s => s.api.replace(/\/+$/, '') === key);
}

/** 当前激活源名称（VodScreen 选源后供 Search / VodDetail 复用） */
export function getActiveSourceName(): string {
  return activeSourceName;
}

export function setActiveSourceName(name: string): void {
  const source = getSourceByName(name);
  if (source) activeSourceName = source.name;
}

export function getActiveSource(): VodSourceApi {
  return getSourceByName(activeSourceName) ?? getDefaultSource();
}

/* ============================== 远程源 hydrate ============================== */

function toVodSourceApi(remote: VodSourceRemote): VodSourceApi | null {
  const name = (remote.name ?? '').trim();
  const api = (remote.api ?? '').trim();
  if (!name || !api) return null;
  const source: VodSourceApi = {
    name,
    api,
    total:
      typeof remote.total === 'number' && Number.isFinite(remote.total)
        ? remote.total
        : 0,
    search: remote.search !== false,
    verified: remote.verified !== false,
  };
  if (remote.verifiedTitle) source.verifiedTitle = remote.verifiedTitle;
  if (typeof remote.episodes === 'number') source.episodes = remote.episodes;
  return source;
}

function applyEmbeddedVodSources(): VodSourceApi[] {
  VOD_SOURCES.length = 0;
  EMBEDDED_VOD_SOURCES.forEach(source => {
    VOD_SOURCES.push({...source});
  });
  vodSourceOrigin = 'embedded';
  if (!VOD_SOURCES.some(s => s.name === activeSourceName)) {
    activeSourceName = VOD_SOURCES[0]?.name ?? DEFAULT_VOD_SOURCE_NAME;
  }
  return VOD_SOURCES;
}

function applyRemoteVodSources(list: VodSourceApi[]): VodSourceApi[] {
  VOD_SOURCES.length = 0;
  VOD_SOURCES.push(...list);
  vodSourceOrigin = 'remote';
  if (!VOD_SOURCES.some(s => s.name === activeSourceName)) {
    activeSourceName = VOD_SOURCES[0]?.name ?? DEFAULT_VOD_SOURCE_NAME;
  }
  return VOD_SOURCES;
}

let hydratePromise: Promise<VodSourceApi[]> | null = null;
let ensuredPromise: Promise<void> | null = null;
let ensured = false;

/**
 * 远程优先 hydrate：用服务器清单 entries.vod.list 的结果原地替换 VOD_SOURCES；
 * 拉取失败或远程列表为空时回退内联 11 条兜底（并记录来源为 embedded）。
 */
export async function hydrateVodSources(opts?: {
  force?: boolean;
}): Promise<VodSourceApi[]> {
  if (vodSourceOrigin === 'remote' && !opts?.force) return VOD_SOURCES;
  if (hydratePromise && !opts?.force) return hydratePromise;
  const run = async (): Promise<VodSourceApi[]> => {
    try {
      const remote = await loadVodSources(
        opts?.force ? {force: true} : undefined,
      );
      if (remote && remote.length > 0) {
        const mapped = remote
          .map(toVodSourceApi)
          .filter((s): s is VodSourceApi => s !== null);
        if (mapped.length > 0) return applyRemoteVodSources(mapped);
      }
    } catch {
      // 远程失败：回退内联兜底
    }
    return applyEmbeddedVodSources();
  };
  const promise = run();
  hydratePromise = promise;
  promise.then(
    () => {
      if (hydratePromise === promise) hydratePromise = null;
    },
    () => {
      if (hydratePromise === promise) hydratePromise = null;
    },
  );
  return promise;
}

/** 幂等自动 hydrate（启动 / 首次进入影视相关屏时调用，失败静默回退，不阻塞界面） */
export function ensureVodSources(): Promise<void> {
  if (ensured) return Promise.resolve();
  if (ensuredPromise) return ensuredPromise;
  const run = async (): Promise<void> => {
    try {
      await hydrateVodSources();
    } catch {
      // 静默回退
    }
    ensured = true;
  };
  let promise: Promise<void> | null = null;
  promise = run().finally(() => {
    if (ensuredPromise === promise) ensuredPromise = null;
  });
  ensuredPromise = promise;
  return promise;
}

/** 恢复内联 11 条兜底（远程同步失败 / 切回占位地址时使用） */
export function resetVodSourcesToEmbedded(): VodSourceApi[] {
  return applyEmbeddedVodSources();
}

/* ============================== 类型 ============================== */

export interface MaccmsItem {
  vod_id: number | string;
  vod_name: string;
  vod_pic?: string;
  /**
   * 规范化后的真实封面绝对 URL（http/https/data/file）。
   * 由 normalizeItems 统一从 vod_pic（缺失时回退 vod_pic_slide / vod_pic_thumb）
   * 按源站 origin 归一化写入，搜索结果 / 列表 / 详情均带此字段。
   */
  cover?: string;
  vod_year?: string | number;
  vod_remarks?: string;
  type_name?: string;
  vod_content?: string;
  vod_blurb?: string;
  vod_play_from?: string;
  vod_play_url?: string;
  vod_actor?: string;
  vod_director?: string;
  vod_area?: string;
  vod_lang?: string;
  vod_score?: string | number;
  vod_time?: string;
  [key: string]: unknown;
}

/** ac=detail 详情项（当前字段与列表项同源，保留语义别名供契约使用） */
export type MaccmsDetail = MaccmsItem;

export interface VodEpisode {
  /** 所选线路内 1 基序号（恒等于在 VodLine.episodes 中的数组下标 + 1） */
  index: number;
  /** 集名，如「第01集」「09」「夜航」 */
  name: string;
  /** 播放地址（m3u8 直链或网页播放页） */
  url: string;
  /**
   * 是否为可直接交给播放器的直链（.m3u8 / .mp4 等）。
   * 旧消费方（Search/缓存/直播参数）兼容字段，新代码请用 url 后缀判断。
   */
  isDirect?: boolean;
}

export interface VodLine {
  /** 线路展示名（来自 vod_play_from，如 gsm3u8 / hnm3u8 / 极速一线） */
  name: string;
  episodes: VodEpisode[];
  /** @deprecated 旧字段别名，恒等于 name（保留给未改造的调用方） */
  from?: string;
  /** @deprecated 旧字段：该线路是否包含至少一条直链（解析时仍会写入） */
  hasDirect?: boolean;
}

/**
 * 影视播放信息（详情页 -> 播放器 -> 历史续播 的单一事实源）。
 * lineIndex/epIndex 均为 0 基当前选集；totalCount 恒等于当前线路集数。
 */
export interface VodPlayInfo {
  lines: VodLine[];
  lineIndex: number;
  epIndex: number;
  /** 当前选集（lines[lineIndex].episodes[epIndex]），无则 null */
  current: VodEpisode | null;
  /** 当前线路总集数（选集面板「共 N 集」唯一取值） */
  totalCount: number;
  /** 源站 vod_remarks 净化后的状态备注，如「更新至09集」「全16集」；无则 undefined */
  remarks?: string;
}

export type VodApiErrorCode = 'TIMEOUT' | 'HTTP' | 'PARSE' | 'NO_RESULT';

export class VodApiError extends Error {
  readonly code: VodApiErrorCode;
  readonly sourceName?: string;
  readonly status?: number;

  constructor(
    code: VodApiErrorCode,
    message: string,
    opts?: {sourceName?: string; status?: number},
  ) {
    super(message);
    this.name = 'VodApiError';
    this.code = code;
    this.sourceName = opts?.sourceName;
    this.status = opts?.status;
    // Hermes / ES5 继承 Error 后保持 instanceof 正常
    Object.setPrototypeOf(this, VodApiError.prototype);
  }
}

interface MaccmsResponse {
  code?: number | string;
  msg?: string;
  page?: number | string;
  pagecount?: number | string;
  limit?: number | string;
  total?: number | string;
  list?: MaccmsItem[];
}

export interface VodMatch {
  source: VodSourceApi;
  item: MaccmsItem;
  lines: VodLine[];
}

export interface VodSearchOutcome {
  source: VodSourceApi;
  items: MaccmsItem[];
}

export interface VodSearchOptions {
  /** 最多尝试多少个源，默认 4 */
  maxSources?: number;
  /** 整体时长预算，默认 15000ms */
  totalBudgetMs?: number;
  /** 单源超时，默认 8000ms */
  perSourceTimeoutMs?: number;
}

export const DEFAULT_TIMEOUT_MS = 10000;

/* ============================== 基础请求 ============================== */

function toVodApiError(err: unknown, sourceName: string): VodApiError {
  if (err instanceof VodApiError) return err;
  const msg = err instanceof Error ? err.message : String(err);
  return new VodApiError('HTTP', `${sourceName} 请求失败：${msg}`, {sourceName});
}

function buildApiUrl(
  api: string,
  params: Record<string, string | number>,
): string {
  const base = api.replace(/[?&]+$/, '');
  const qs = Object.keys(params)
    .map(
      k => `${encodeURIComponent(k)}=${encodeURIComponent(String(params[k]))}`,
    )
    .join('&');
  return `${base}${base.includes('?') ? '&' : '?'}${qs}`;
}

/** 解析 maccms 响应文本：兼容纯 JSON 与 JSONP（callback({...})）包裹 */
function parseMaccmsJson(text: string, sourceName: string): MaccmsResponse {
  let raw = text.replace(/^\uFEFF/, '').trim();
  if (!raw) {
    throw new VodApiError('PARSE', `${sourceName} 返回空响应`, {sourceName});
  }
  const jsonp = raw.match(/^[\w$.]+\s*\(([\s\S]*)\)\s*;?\s*$/);
  if (jsonp) raw = jsonp[1].trim();
  if (!raw.startsWith('{') && !raw.startsWith('[')) {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start >= 0 && end > start) raw = raw.slice(start, end + 1);
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('not an object');
    }
    return parsed as MaccmsResponse;
  } catch {
    throw new VodApiError(
      'PARSE',
      `${sourceName} 返回非 JSON（可能被防火墙拦截或不支持该接口）`,
      {sourceName},
    );
  }
}

async function fetchText(
  url: string,
  timeoutMs: number,
  sourceName: string,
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
        throw new VodApiError(
          'TIMEOUT',
          `${sourceName} 请求超时（${timeoutMs}ms）`,
          {sourceName},
        );
      }
      const msg = err instanceof Error ? err.message : String(err);
      throw new VodApiError('HTTP', `${sourceName} 网络错误：${msg}`, {
        sourceName,
      });
    }
    if (!res.ok) {
      throw new VodApiError('HTTP', `${sourceName} HTTP ${res.status}`, {
        sourceName,
        status: res.status,
      });
    }
    try {
      return await res.text();
    } catch (err) {
      if (controller.signal.aborted) {
        throw new VodApiError(
          'TIMEOUT',
          `${sourceName} 读取响应超时（${timeoutMs}ms）`,
          {sourceName},
        );
      }
      const msg = err instanceof Error ? err.message : String(err);
      throw new VodApiError('HTTP', `${sourceName} 读取响应失败：${msg}`, {
        sourceName,
      });
    }
  } finally {
    clearTimeout(timer);
  }
}

async function requestMaccms(
  source: VodSourceApi,
  params: Record<string, string | number>,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<MaccmsResponse> {
  const url = buildApiUrl(source.api, params);
  const text = await fetchText(url, timeoutMs, source.name);
  return parseMaccmsJson(text, source.name);
}

/**
 * 归一化 maccms 封面地址为绝对 URL：
 * - 去首尾空白与包裹引号；
 * - `//host/path` 补 `https:`；
 * - `http://` / `https://` / `data:` / `file:` 保留可用（http 不强制升级）；
 * - 相对路径（含 `/upload/...`）按 baseUrl（源站 api）的 origin 解析；
 * - 无法解析 / 其它协议返回 undefined。
 */
export function normalizeVodCoverUrl(
  raw: unknown,
  baseUrl?: string | null,
): string | undefined {
  if (typeof raw !== 'string') return undefined;
  let s = raw.trim();
  if (!s) return undefined;
  s = s.replace(/^['"]+|['"]+$/g, '').trim();
  if (!s) return undefined;

  if (/^\/\//.test(s)) s = `https:${s}`;
  if (/^https?:\/\//i.test(s)) {
    // 折叠协议与 host 后的重复斜杠（https://host//upload -> https://host/upload）
    return s.replace(/^(https?:\/\/[^/?#]+)\/{2,}/i, '$1/');
  }
  if (/^(data:|file:)/i.test(s)) return s;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s)) return undefined;

  const base = typeof baseUrl === 'string' ? baseUrl.trim() : '';
  if (!base) return undefined;
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]+)/.exec(base);
  if (!m) return undefined;
  const origin = `${m[1]}://${m[2]}`;
  const segments: string[] = [];
  s.replace(/^\.?\//, '')
    .split('/')
    .forEach(seg => {
      if (!seg || seg === '.') return;
      if (seg === '..') {
        if (segments.length > 0) segments.pop();
        return;
      }
      segments.push(seg);
    });
  if (segments.length === 0) return undefined;
  return `${origin}/${segments.join('/')}`;
}

function pickRawVodCover(item: MaccmsItem): unknown {
  const candidates: unknown[] = [
    item.vod_pic,
    (item as Record<string, unknown>).vod_pic_slide,
    (item as Record<string, unknown>).vod_pic_thumb,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate;
  }
  return undefined;
}

function normalizeItems(
  resp: MaccmsResponse,
  baseUrl?: string,
): MaccmsItem[] {
  const list = Array.isArray(resp.list) ? resp.list : [];
  return list
    .filter(
      it =>
        it !== null &&
        typeof it === 'object' &&
        (it.vod_name !== undefined || it.vod_id !== undefined),
    )
    .map(it => {
      const cover = normalizeVodCoverUrl(pickRawVodCover(it), baseUrl);
      return {
        ...it,
        vod_id: it.vod_id ?? '',
        vod_name: String(it.vod_name ?? ''),
        // 同时回写 vod_pic（旧界面直接读 vod_pic 也能拿到绝对地址）
        ...(cover ? {vod_pic: cover, cover} : {}),
      };
    });
}

/**
 * 依次尝试多个 ac 模式（如 ['detail','videolist']），首个返回非空列表的模式胜出。
 * 超时不重试第二个模式，避免把失败等待时间翻倍。
 */
async function fetchItemsWithModes(
  source: VodSourceApi,
  modes: string[],
  extraParams: Record<string, string | number>,
  timeoutMs: number,
): Promise<MaccmsItem[]> {
  let lastErr: VodApiError | null = null;
  for (const ac of modes) {
    try {
      const resp = await requestMaccms(
        source,
        {ac, ...extraParams},
        timeoutMs,
      );
      const items = normalizeItems(resp, source.api);
      if (items.length > 0) return items;
      lastErr = new VodApiError('NO_RESULT', `${source.name} 无结果（ac=${ac}）`, {
        sourceName: source.name,
      });
    } catch (err) {
      const e = toVodApiError(err, source.name);
      if (e.code === 'TIMEOUT') throw e;
      lastErr = e;
    }
  }
  throw (
    lastErr ??
    new VodApiError('NO_RESULT', `${source.name} 无结果`, {
      sourceName: source.name,
    })
  );
}

/* ============================== 列表 / 搜索 / 详情 ============================== */

/** fetchVodList 可选参数：分类 type_id（maccms 的 t 参数）与超时 */
export interface FetchVodListOptions {
  /** 分类 id，拼到 query 的 t=（maccms 分类筛选） */
  typeId?: number | string;
  /** 同 typeId 的别名（契约里写作 {t}） */
  t?: number | string;
  timeoutMs?: number;
}

/**
 * 拉取列表：优先 ac=videolist&pg=N（多数 maccms 源仅在 videolist 返回 vod_pic 封面），
 * 失败或无结果时回退 ac=list&pg=N（字段精简，通常无封面）。
 *
 * 兼容三种调用：
 *   fetchVodList(source)
 *   fetchVodList(source, 1, 8000)                       // 旧签名：第三参为超时
 *   fetchVodList(source, 1, {typeId: 12, timeoutMs})  // 新签名：分类筛选
 */
export async function fetchVodList(
  source: VodSourceApi,
  page: number = 1,
  optionsOrTimeout?: FetchVodListOptions | number,
  maybeTimeoutMs?: number,
): Promise<MaccmsItem[]> {
  let typeId: number | string | undefined;
  let timeoutMs: number = DEFAULT_TIMEOUT_MS;
  if (typeof optionsOrTimeout === 'number') {
    timeoutMs = optionsOrTimeout;
    if (typeof maybeTimeoutMs === 'number') timeoutMs = maybeTimeoutMs;
  } else if (optionsOrTimeout && typeof optionsOrTimeout === 'object') {
    typeId = optionsOrTimeout.typeId ?? optionsOrTimeout.t;
    if (typeof optionsOrTimeout.timeoutMs === 'number') {
      timeoutMs = optionsOrTimeout.timeoutMs;
    }
  }
  const extra: Record<string, string | number> = {pg: page};
  if (typeId !== undefined && typeId !== null && String(typeId) !== '') {
    extra.t = typeId;
  }
  return fetchItemsWithModes(source, ['videolist', 'list'], extra, timeoutMs);
}

/* ============================== 源站分类（ac=list 的 class） ============================== */

export interface VodClass {
  typeId: number;
  typeName: string;
}

/** 按源 api 缓存分类表（分类基本不变，模块级缓存即可） */
const vodClassesCache = new Map<string, VodClass[]>();

/**
 * 拉取源站分类表：请求 ?ac=list，解析响应顶层 class 数组
 * （[{type_id,type_name,...}]）；任何失败均返回 []（调用方走严格前端过滤兜底）。
 * 结果按 source.api 缓存；force=true 可强制刷新。
 */
export async function fetchVodClasses(
  source: VodSourceApi,
  opts?: {force?: boolean; timeoutMs?: number},
): Promise<VodClass[]> {
  const cacheKey = source.api;
  if (!opts?.force && vodClassesCache.has(cacheKey)) {
    return vodClassesCache.get(cacheKey) ?? [];
  }
  try {
    const resp = await requestMaccms(
      source,
      {ac: 'list'},
      opts?.timeoutMs ?? 8000,
    );
    const rawClass = (resp as MaccmsResponse & {class?: unknown}).class;
    const list: VodClass[] = [];
    if (Array.isArray(rawClass)) {
      rawClass.forEach(c => {
        if (!c || typeof c !== 'object') return;
        const rec = c as Record<string, unknown>;
        const typeId = Number(rec.type_id ?? rec.typeId ?? rec.id);
        const typeName = String(rec.type_name ?? rec.typeName ?? rec.name ?? '').trim();
        if (Number.isFinite(typeId) && typeName) list.push({typeId, typeName});
      });
    }
    vodClassesCache.set(cacheKey, list);
    return list;
  } catch {
    // 分类拉取失败不阻塞片库：返回空数组，由界面走前端严格过滤
    return [];
  }
}

/** 搜索：ac=detail&wd=关键词，失败/无结果时回退 ac=videolist&wd=关键词 */
export async function searchVod(
  source: VodSourceApi,
  keyword: string,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<MaccmsItem[]> {
  const kw = keyword.trim();
  if (!kw) {
    throw new VodApiError('NO_RESULT', '搜索关键词为空', {
      sourceName: source.name,
    });
  }
  return fetchItemsWithModes(source, ['detail', 'videolist'], {wd: kw}, timeoutMs);
}

/** 详情：ac=detail&ids=ID，失败/无结果时回退 ac=videolist&ids=ID；无结果返回 null */
export async function fetchVodDetail(
  source: VodSourceApi,
  ids: number | string,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<MaccmsItem | null> {
  let lastErr: VodApiError | null = null;
  for (const ac of ['detail', 'videolist']) {
    try {
      const resp = await requestMaccms(
        source,
        {ac, ids: String(ids)},
        timeoutMs,
      );
      const items = normalizeItems(resp, source.api);
      if (items.length > 0) return items[0];
      lastErr = new VodApiError('NO_RESULT', `${source.name} 详情为空（ids=${ids}）`, {
        sourceName: source.name,
      });
    } catch (err) {
      const e = toVodApiError(err, source.name);
      if (e.code === 'TIMEOUT') throw e;
      lastErr = e;
    }
  }
  if (lastErr && lastErr.code !== 'NO_RESULT') throw lastErr;
  return null;
}

/* ============================== 播放地址解析 ============================== */

/** 判断地址是否可直接交给播放器（m3u8 / mp4 / flv） */
export function isDirectUrl(url: string): boolean {
  return /\.(m3u8|mp4|flv)(\?|#|$)/i.test(url);
}

/**
 * 解析 vod_play_from / vod_play_url 为线路列表：
 * - `$$$` 分隔线路，`#` 分隔集，`$` 分隔「集名$地址」
 * - 兼容同一段多个 `$`（取 http 开头部分作为地址）
 * - 过滤空项；网页播放页与 m3u8 直链分开并标记 isDirect
 * - 含直链的线路优先返回（其余保持原顺序）
 */
export function parsePlayUrl(item: MaccmsItem): VodLine[] {
  const playFromRaw = String(item.vod_play_from ?? '').trim();
  const playUrlRaw = String(item.vod_play_url ?? '').trim();
  if (!playUrlRaw) return [];

  const rawLines = playUrlRaw.split('$$$');
  let fromParts = playFromRaw
    .split('$$$')
    .map(s => s.trim());
  if (fromParts.length !== rawLines.length && playFromRaw.includes(',')) {
    const commaParts = playFromRaw.split(',').map(s => s.trim());
    if (commaParts.length === rawLines.length) fromParts = commaParts;
  }

  const lines: VodLine[] = [];
  rawLines.forEach((rawLine, lineIdx) => {
    const episodes: VodEpisode[] = [];
    rawLine.split('#').forEach((rawSeg, segIdx) => {
      const seg = rawSeg.trim();
      if (!seg) return;
      let name = '';
      let url = '';
      const dollar = seg.indexOf('$');
      if (dollar >= 0) {
        name = seg.slice(0, dollar).trim();
        const rest = seg.slice(dollar + 1).trim();
        const httpMatch = rest.match(/https?:\/\/[^\s$]+/i);
        url = httpMatch ? httpMatch[0] : '';
      } else if (/^https?:\/\//i.test(seg)) {
        url = seg;
      }
      if (!url || !/^https?:\/\//i.test(url)) return;
      if (!name) name = `第${String(segIdx + 1).padStart(2, '0')}集`;
      // index 为线路内 1 基序号；isDirect 仅作旧消费方兼容
      episodes.push({
        index: episodes.length + 1,
        name,
        url,
        isDirect: isDirectUrl(url),
      });
    });
    if (episodes.length === 0) return;
    const from = fromParts[lineIdx] || `线路${lineIdx + 1}`;
    lines.push({
      name: from,
      from,
      episodes,
      hasDirect: episodes.some(e => e.isDirect),
    });
  });

  const direct = lines.filter(l => l.hasDirect);
  const pageOnly = lines.filter(l => !l.hasDirect);
  return [...direct, ...pageOnly];
}

/* ====================== 选集单一事实源 / 文案 / 历史进度纯函数 ====================== */

/**
 * 净化源站 vod_remarks（如「更新至09集」「全16集」）：
 * - 去除 URL；明显广告文案只抢救其中的更新状态片段，抢救不到则不展示（返回 undefined）；
 * - 备注本应很短，超过 20 字视为脏数据丢弃，避免广告长文案占据胶囊。
 */
export function sanitizeVodRemarks(raw: unknown): string | undefined {
  let s = String(raw ?? '').trim();
  if (!s) return undefined;
  s = s
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/www\.\S+/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return undefined;
  // 标准更新状态片段（夹带广告动词/短句时只保留它）
  const status = s.match(
    /(更新至\s*\d+\s*[集期话]?|全\s*\d+\s*[集期话]|完结|连载中|正片|HD\d*|第\s*\d+\s*[集期])/i,
  );
  const adLike =
    /(广告|加微|微信号?|vx|v信|qq群|q群|招商|赞助|优惠券|访问|点击|http|www\.|\.com|\.cn|\.net)/i.test(
      s,
    );
  if (status) {
    // 干净的短备注原样返回（保留源站写法）；夹带广告/URL/动词时只抽取状态片段
    if (!adLike && s.length <= 20) return s.replace(/\s+/g, '');
    return status[1].replace(/\s+/g, '');
  }
  // 无标准状态：广告或超长脏数据丢弃，其余短备注（如「高清」）保留
  if (adLike || s.length > 20) return undefined;
  return s;
}

/**
 * 统一选集标题：
 * - 集名为纯数字（如「9」「09」）→ 「第09集」（两位补零）；
 * - 集名已含「第」（如「第9集」「第09集 夜航」）或为非数字命名（如「夜航」）→ 原样使用；
 * - ep 为空时按 0 基 epIndex 兜底「第NN集」。
 * total 仅用于表达合法范围（当前文案不依赖总数）。
 */
export function episodeTitle(
  ep: VodEpisode | null | undefined,
  epIndex: number,
  total: number,
): string {
  const safeTotal = Number.isFinite(total) && total > 0 ? Math.floor(total) : 0;
  let idx = Number.isFinite(epIndex) ? Math.floor(epIndex) : 0;
  if (safeTotal > 0) idx = Math.max(0, Math.min(idx, safeTotal - 1));
  const fallback = `第${String(idx + 1).padStart(2, '0')}集`;
  const raw = String(ep?.name ?? '').trim();
  if (!raw) return fallback;
  if (/^\d+$/.test(raw)) {
    return `第${String(Number(raw)).padStart(2, '0')}集`;
  }
  return raw;
}

/**
 * 把 maccms 详情/列表项解析为统一 VodPlayInfo（详情页、播放器、续播共用）。
 * preferEpName 可指定初始选集名（如历史里的「第02集」），匹配失败默认第 1 集。
 */
export function parseVodPlayInfo(
  detail: MaccmsDetail | MaccmsItem,
  preferEpName?: string,
): VodPlayInfo {
  const item: MaccmsItem = detail;
  const lines = parsePlayUrl(item);
  const remarks = sanitizeVodRemarks(item.vod_remarks);
  if (lines.length === 0) {
    return {lines, lineIndex: 0, epIndex: 0, current: null, totalCount: 0, remarks};
  }
  // parsePlayUrl 已把含直链的线路排到最前，首选线路与其保持一致
  const directIdx = lines.findIndex(l => l.hasDirect);
  const lineIndex = directIdx >= 0 ? directIdx : 0;
  const line = lines[lineIndex];
  const totalCount = line.episodes.length;

  let epIndex = 0;
  const want = String(preferEpName ?? '')
    .replace(/\s/g, '')
    .trim();
  if (want) {
    const idx = line.episodes.findIndex(e => {
      const n = e.name.replace(/\s/g, '');
      return n === want || n.includes(want) || want.includes(n);
    });
    if (idx >= 0) epIndex = idx;
  }
  epIndex = Math.max(0, Math.min(epIndex, totalCount - 1));
  return {
    lines,
    lineIndex,
    epIndex,
    current: line.episodes[epIndex] ?? null,
    totalCount,
    remarks,
  };
}

/**
 * 由真实播放秒数计算 0..100 整数进度并 clamp。
 * 仅当 durationSec > 0 且为有限数时计算；禁止用备注集数/固定时长推算。
 */
export function calcVodProgress(
  positionSec: number,
  durationSec: number,
): number {
  const p = Number(positionSec);
  const d = Number(durationSec);
  if (!Number.isFinite(p) || !Number.isFinite(d) || d <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((p / d) * 100)));
}

/** 生成历史/继续观看统一副标题：「第NN集 集名 · 看到 x%」/「· 已看完」。 */
export function buildVodHistorySub(
  epName?: string | null,
  epIndex?: number | null,
  progress?: number | null,
): string {
  const name = String(epName ?? '').trim();
  const idx =
    epIndex === null || epIndex === undefined || !Number.isFinite(Number(epIndex))
      ? undefined
      : Number(epIndex);
  let head: string;
  const named = name.match(/^第\s*(\d+)\s*[集期话]?\s*(.*)$/);
  if (named) {
    const num = Number(named[1]);
    const rest = (named[2] ?? '').trim();
    const label = `第${String(num).padStart(2, '0')}集`;
    head = rest ? `${label} ${rest}` : label;
  } else if (/^\d+$/.test(name)) {
    head = `第${String(Number(name)).padStart(2, '0')}集`;
  } else if (name) {
    head =
      idx !== undefined && idx >= 0
        ? `第${String(idx + 1).padStart(2, '0')}集 ${name}`
        : name;
  } else if (idx !== undefined && idx >= 0) {
    head = `第${String(idx + 1).padStart(2, '0')}集`;
  } else {
    head = '正片';
  }
  const p = Math.max(0, Math.min(100, Math.round(Number(progress) || 0)));
  if (p >= 98) return `${head} · 已看完`;
  if (p > 0) return `${head} · 看到 ${p}%`;
  return head;
}

/* ============================== 片库分类（纯函数，可 Node 自测） ============================== */

export type VodCategoryKey = 'all' | 'drama' | 'movie' | 'anime' | 'variety';

export interface VodCategoryDef {
  key: VodCategoryKey;
  label: string;
  /** 前端严格过滤关键词（匹配 type_name / vod_class 文本） */
  match: string[];
}

/** 片库顶部分类（顺序即 chips 展示顺序） */
export const VOD_CATEGORY_DEFS: VodCategoryDef[] = [
  {key: 'all', label: '精选', match: []},
  {
    key: 'drama',
    label: '剧集',
    match: ['电视剧', '连续剧', '剧集', '剧'],
  },
  {key: 'movie', label: '电影', match: ['电影', '影片']},
  {key: 'anime', label: '动漫', match: ['动漫', '动画', '漫剧', '番剧']},
  {key: 'variety', label: '综艺', match: ['综艺', '真人秀']},
];

/**
 * 文本分类优先级：动漫 > 综艺 > 电影 > 剧集。
 * 关键：「日本动漫剧」「动漫剧」必须先归 anime，不能被剧集的单字「剧」抢走。
 * 足球/篮球等体育录像不含上述关键词，返回 null（非 all 分类一律排除）。
 */
const CATEGORY_MATCH_PRIORITY: VodCategoryKey[] = [
  'anime',
  'variety',
  'movie',
  'drama',
];

export function matchVodCategoryText(text: unknown): VodCategoryKey | null {
  const t = String(text ?? '');
  if (!t.trim()) return null;
  for (const key of CATEGORY_MATCH_PRIORITY) {
    const def = VOD_CATEGORY_DEFS.find(d => d.key === key);
    if (def && def.match.some(k => t.includes(k))) return key;
  }
  return null;
}

/** 按 type_name / vod_class 判定单个 maccms 项的分类（不看片名，避免误判） */
export function classifyVodItem(item: MaccmsItem): VodCategoryKey | null {
  const vodClass = (item as Record<string, unknown>).vod_class;
  return matchVodCategoryText(
    [item.type_name, vodClass].filter(v => v != null).join(' '),
  );
}

/**
 * 把分类 key 解析为源站 type_id：先精确匹配分类名，再按关键词包含打分；
 * 一个分类命中多个 id 时取评分最高、class 表中最靠前的一个。找不到返回 undefined。
 */
export function pickCategoryTypeId(
  classes: VodClass[],
  key: VodCategoryKey,
): number | undefined {
  const def = VOD_CATEGORY_DEFS.find(d => d.key === key);
  if (!def || key === 'all' || classes.length === 0) return undefined;
  let bestId: number | undefined;
  let bestScore = 0;
  classes.forEach((c, order) => {
    const name = String(c.typeName ?? '');
    if (!name) return;
    // 该 class 实际属于更高优先级的其他分类时（如「动漫剧」），不能借给剧集
    const own = matchVodCategoryText(name);
    if (own !== null && own !== key) return;
    let score = 0;
    if (name === def.label) {
      score = 100;
    } else {
      const hits = def.match.filter(k => name.includes(k));
      if (hits.length > 0) score = 10 + Math.max(...hits.map(k => k.length));
    }
    if (score > bestScore || (score === bestScore && score > 0 && order === 0 && bestId === undefined)) {
      bestScore = score;
      bestId = c.typeId;
    }
  });
  return bestId;
}

/**
 * 片库去重：同 vod_id 只留一条；无 vod_id 或 vod_id 不同但同
 * 「片名 + 封面」（如三条重复足球录像）也只留一条。保持原顺序。
 */
export function dedupeVodItems(items: MaccmsItem[]): MaccmsItem[] {
  const seenIds = new Set<string>();
  const seenNamePic = new Set<string>();
  const out: MaccmsItem[] = [];
  for (const it of items) {
    const id = String(it.vod_id ?? '').trim();
    const name = String(it.vod_name ?? '').trim();
    const pic = String(it.vod_pic ?? it.cover ?? '').trim();
    const npKey = name ? `${name}::${pic}` : '';
    if (id) {
      if (seenIds.has(id)) continue;
      seenIds.add(id);
    }
    if (npKey) {
      if (seenNamePic.has(npKey)) continue;
      seenNamePic.add(npKey);
    }
    out.push(it);
  }
  return out;
}

/** 分类严格过滤 + 去重（all 不过滤仅去重） */
export function filterVodItemsByCategory(
  items: MaccmsItem[],
  key: VodCategoryKey,
): MaccmsItem[] {
  const deduped = dedupeVodItems(items);
  if (key === 'all') return deduped;
  return deduped.filter(it => classifyVodItem(it) === key);
}

/* ============================== 标题匹配 / 跨源竞速 ============================== */

function normalizeTitle(title: string): string {
  return title
    .replace(/[\s，,。.!！?？：:·\-_/\\()（）《》【】[\]]/g, '')
    .toLowerCase();
}

/** 在搜索结果中挑选最贴近目标标题的一项：规范化精确匹配 > 包含匹配 */
export function pickBestTitle(
  items: MaccmsItem[],
  title: string,
): MaccmsItem | null {
  const target = normalizeTitle(title);
  if (!target) return null;
  const exact = items.find(it => normalizeTitle(String(it.vod_name ?? '')) === target);
  if (exact) return exact;
  const partial = items.find(it => {
    const name = normalizeTitle(String(it.vod_name ?? ''));
    if (!name) return false;
    return name.includes(target) || target.includes(name);
  });
  return partial ?? null;
}

async function resolveMatchFromSource(
  source: VodSourceApi,
  keyword: string,
  timeoutMs: number,
): Promise<VodMatch | null> {
  const items = await searchVod(source, keyword, timeoutMs);
  const picked = pickBestTitle(items, keyword);
  if (!picked) return null;
  let item = picked;
  if (!item.vod_play_url) {
    const detail = await fetchVodDetail(source, item.vod_id, timeoutMs);
    if (!detail) return null;
    item = detail;
  }
  const lines = parsePlayUrl(item);
  if (lines.length === 0 || !lines.some(l => l.hasDirect)) return null;
  return {source, item, lines};
}

/** 并行竞速：首个返回非空结果的 Promise 胜出；全部无结果/失败则 reject NO_RESULT */
function raceFirstMatch(
  tasks: Array<() => Promise<VodMatch | null>>,
  keyword: string,
): Promise<VodMatch> {
  return new Promise((resolve, reject) => {
    if (tasks.length === 0) {
      reject(new VodApiError('NO_RESULT', `没有可用的搜索源（${keyword}）`));
      return;
    }
    let pending = tasks.length;
    let settled = false;
    tasks.forEach(task => {
      Promise.resolve()
        .then(task)
        .then(
          res => {
            if (res && !settled) {
              settled = true;
              resolve(res);
            }
          },
          () => {
            // 单源失败由其余源继续
          },
        )
        .then(() => {
          pending -= 1;
          if (pending === 0 && !settled) {
            settled = true;
            reject(
              new VodApiError(
                'NO_RESULT',
                `未在已验证源中找到《${keyword}》的可播 m3u8 直链`,
              ),
            );
          }
        });
    });
  });
}

/**
 * 在 11 个已验证源中按标题查找可播影片：
 * - 指定 preferSource 时先单独尝试该源，失败再并行其余源；
 * - 否则并行竞速，第一个返回 m3u8 直链线路的源获胜。
 */
export async function findVodByTitle(
  title: string,
  preferSource?: VodSourceApi | string,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<VodMatch> {
  const keyword = title.trim();
  if (!keyword) {
    throw new VodApiError('NO_RESULT', '影片标题为空');
  }
  const preferred =
    typeof preferSource === 'string'
      ? getSourceByName(preferSource)
      : preferSource;
  const ordered: VodSourceApi[] = [];
  const push = (s: VodSourceApi | undefined): void => {
    if (!s || s.search === false) return;
    if (ordered.some(o => o.api === s.api)) return;
    ordered.push(s);
  };
  push(preferred);
  push(getActiveSource());
  push(getDefaultSource());
  VOD_SOURCES.forEach(push);

  if (ordered.length === 0) {
    throw new VodApiError('NO_RESULT', `没有可用的搜索源（${keyword}）`);
  }

  // 首选源先单独尝试（通常为当前激活源/光速），命中后立即返回
  const first = ordered[0];
  if (preferred) {
    try {
      const match = await resolveMatchFromSource(first, keyword, timeoutMs);
      if (match) return match;
    } catch {
      // 首选源失败，继续并行其余源
    }
  }

  const rest = preferred ? ordered.slice(1) : ordered;
  const tasks = rest.map(source => () => {
    return resolveMatchFromSource(source, keyword, timeoutMs);
  });
  return raceFirstMatch(tasks, keyword);
}

/**
 * 跨源搜索（SearchScreen 使用）：
 * 依次尝试 当前激活源 -> 光速默认源 -> 其余可搜索源，最多 maxSources 个，
 * 整体控制在 totalBudgetMs 内；单源超时/无结果自动换下一个。
 */
export async function searchVodWithFallback(
  keyword: string,
  options?: VodSearchOptions,
): Promise<VodSearchOutcome> {
  const kw = keyword.trim();
  if (!kw) {
    throw new VodApiError('NO_RESULT', '搜索关键词为空');
  }
  const maxSources = options?.maxSources ?? 4;
  const totalBudget = options?.totalBudgetMs ?? 15000;
  const perSourceTimeout = options?.perSourceTimeoutMs ?? 8000;

  const ordered: VodSourceApi[] = [];
  const push = (s: VodSourceApi | undefined): void => {
    if (!s || s.search === false) return;
    if (ordered.some(o => o.api === s.api)) return;
    ordered.push(s);
  };
  push(getActiveSource());
  push(getDefaultSource());
  VOD_SOURCES.forEach(push);

  const candidates = ordered.slice(0, maxSources);
  const startedAt = Date.now();
  let lastErr: VodApiError | null = null;

  for (const source of candidates) {
    const remaining = totalBudget - (Date.now() - startedAt);
    if (remaining < 1500) break;
    const timeout = Math.min(perSourceTimeout, remaining);
    try {
      const items = await searchVod(source, kw, timeout);
      if (items.length > 0) return {source, items};
      lastErr = new VodApiError('NO_RESULT', `${source.name} 无搜索结果`, {
        sourceName: source.name,
      });
    } catch (err) {
      lastErr = toVodApiError(err, source.name);
    }
  }

  throw (
    lastErr ??
    new VodApiError('NO_RESULT', `未找到与「${kw}」相关的影视`)
  );
}

/* ============================== 文本工具 ============================== */

/** 去除 maccms 简介里的 HTML 标签与常见实体 */
export function stripHtml(input?: string): string {
  if (!input) return '';
  return String(input)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
