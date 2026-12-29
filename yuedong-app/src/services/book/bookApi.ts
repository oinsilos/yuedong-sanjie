/**
 * 悦动三界 · 在线书源聚合 API（远程清单 + 多源并行搜索 + 详情/目录/正文）
 *
 * 书源规则全部由服务器下发（sources_manifest.json → entries.book.recommended），
 * APK 不内置任何书源规则。为拿到完整 Legado 规则字段（remoteSources.loadBookSources
 * 只保留 name/url 摘要），这里复用 remoteSources 的 fetchManifest / resolveUrl
 * 解析清单地址，再直接下载书源 JSON；不修改 remoteSources.ts。
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import {fetchManifest, getSyncState, resolveUrl} from '../remoteSources';
import {SOURCE_FILES} from '../manifest';
import {
  BookEngineError,
  getBookInfo,
  getContent,
  getToc,
  httpGetText,
  searchBook,
  evaluateSourceQuality,
  ruleOf,
  sanitizeBaseUrl,
} from './engine';
import type {
  BookInfo,
  ChapterItem,
  LegadoSource,
  SearchBookItem,
} from './engine';

export type {
  BookInfo,
  ChapterItem,
  LegadoSource,
  SearchBookItem,
} from './engine';
export {getEngineStats, resetEngineStats} from './engine';

/* ============================== 常量 / 缓存 ============================== */

const RECOMMENDED_KEYWORD = '史上最强炼气期';
const RULES_CACHE_KEY = 'ydsj_book_rules_v1';
const RULES_CACHE_KEY_EXT = 'ydsj_book_rules_ext_v1';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_SOURCE_LIMIT = 60;
const SOURCES_FETCH_TIMEOUT_MS = 45000;
const DEFAULT_SEARCH_LIMIT = 24;
const DEFAULT_CONCURRENCY = 8;
const DEFAULT_PER_SOURCE_TIMEOUT_MS = 10000;
const DEFAULT_TOTAL_TIMEOUT_MS = 15000;
const MAX_RESULTS_PER_SOURCE = 20;
const CONTENT_CACHE_MAX = 8;
/** 书源健康记录（失败降权，成功恢复）持久化键 */
const SOURCE_HEALTH_KEY = 'ydsj_book_source_health_v1';
/** 单源失败后的降权冷却时长（期间排到候选末尾） */
const FAIL_COOLDOWN_MS = 10 * 60 * 1000;

/**
 * 初始源健康降权表（2026-12-29 实测：失效源 + 规则质量弱源）。
 * 除站点改版/反爬/无结果外，也收录「搜索结果异常、详情书名解析异常、
 * tocUrl 带 %0A/空规则导致目录 HTTP 404/414、正文仅 1 字」等质量弱源，
 * 避免它们占用默认 24 源主力位。
 * 只影响排序（优先尝试其余健康源，它们排到候选末尾），不隐藏、不伪造结果；
 * 只要某次搜索成功即自动解除降权，健康记录里的成功同样可恢复。
 */
const INITIAL_DOWNRANK_HOSTS: Record<string, string> = {
  'www.baoshus.com': '站点改版，搜索规则失效',
  'www.111bz.cc': '源站搜索无结果',
  'www.auwxw.com': '站点改为异步加载，规则失效',
  'm.canglangwx.com': '搜索需验证码（反爬拦截）',
  'www.xinbqg.org': 'HTTP 403',
  'm.aiquxs.la': 'HTTP 403',
  'zhongtianwen.cn': '搜索规则未解析到书籍',
  // 质量弱源：舞若小说/4020电子书——详情书名解析为整页文本，目录 HTTP 414
  'm.iwurexs.net': '详情书名解析异常（整页文本），目录 HTTP 414',
  // 质量弱源：夜读小说/小说77——详情书名/作者异常，目录可读但正文仅 1 字
  'mfirst.yeduxiaoshuoo.com': '详情书名/作者异常，正文解析仅 1 字',
  // 质量弱源：话本小说系列——仅 1 条无关结果，tocUrl 带 %0A 或空规则，目录 0 章
  'www.ihuaben.com': '仅 1 条无关结果，详情书名混入站点文案，目录 0 章',
  'so.ihuaben.com': 'tocUrl 带 %0A 导致 HTTP 404，目录 0 章',
  // 质量弱源/失效补位源：搜索规则失效或源站 403/无结果
  'www.diyitxt.com': '搜索规则未解析到书籍',
  'www.tianjizw.com': 'HTTP 403',
  'www.tzy2.com': '搜索规则未解析到书籍',
  'www.123bqg.cc': '源站搜索无结果',
  'www.yetianlian.info': 'bookUrl 带 %0A，详情 HTTP 404',
  'www.xbiquta.com': 'HTTP 403',
  'www.uidzhx.com': 'HTTP 403',
  'm.zhulang.com': '搜索规则未解析到书籍',
  'novel.tingroom.com': '英文小说站，中文搜索规则未解析到书籍',
  'www.sfacg.com': 'SF 轻小说站，中文关键词搜索 0 条',
};

export function getRecommendedKeyword(): string {
  return RECOMMENDED_KEYWORD;
}

export interface LoadBookSourcesOptions {
  /** true 拉取扩展合集（709），默认推荐合集（304） */
  extended?: boolean;
  force?: boolean;
  /** 仅保留前 N 个排序后的书源（默认保留全部到内存，缓存只写前 60） */
  limit?: number;
  timeoutMs?: number;
}

export interface LoadedBookSources {
  /** 按可解析性 + 清单原顺序排序后的书源（含完整规则） */
  sources: LegadoSource[];
  /** 清单中有效书源总数 */
  total: number;
  /** 规则完整且必需字段无 JS/XPath 依赖的书源数 */
  parseable: number;
  fromCache: boolean;
  fetchedAt: number;
  url: string;
}

export type LoadBookSourcesOutcome =
  | {ok: true; data: LoadedBookSources}
  | {ok: false; error: string; message: string};

let memoryCache: {
  extended: boolean;
  fetchedAt: number;
  data: LoadedBookSources;
} | null = null;
let inflightLoad: {
  extended: boolean;
  promise: Promise<LoadBookSourcesOutcome>;
} | null = null;

interface CachedRules {
  extended: boolean;
  fetchedAt: number;
  total: number;
  parseable: number;
  url: string;
  sources: LegadoSource[];
}

/* ============================== 书源清单加载 ============================== */

function isLegadoSource(raw: unknown): raw is LegadoSource {
  if (!raw || typeof raw !== 'object') return false;
  const s = raw as Record<string, unknown>;
  const name = typeof s.bookSourceName === 'string' ? s.bookSourceName.trim() : '';
  const url = typeof s.bookSourceUrl === 'string' ? s.bookSourceUrl.trim() : '';
  const searchUrl = typeof s.searchUrl === 'string' ? s.searchUrl.trim() : '';
  return !!name && !!url && !!searchUrl;
}

interface RankedSource {
  source: LegadoSource;
  originalIndex: number;
  complete: boolean;
  clean: boolean;
  score: number;
}

function rankSources(rawList: unknown[]): {
  sources: LegadoSource[];
  total: number;
  parseable: number;
} {
  const ranked: RankedSource[] = [];
  rawList.forEach((raw, idx) => {
    if (!isLegadoSource(raw)) return;
    const source = raw as LegadoSource;
    const quality = evaluateSourceQuality(source);
    const clean = quality.complete && quality.unsupportedRequired.length === 0;
    ranked.push({
      source,
      originalIndex: idx,
      complete: quality.complete,
      clean,
      score: quality.score,
    });
  });
  ranked.sort((a, b) => {
    // 1) 规则完整且必需字段无 JS/XPath 依赖的优先
    const tierA = a.clean ? 0 : a.complete ? 1 : 2;
    const tierB = b.clean ? 0 : b.complete ? 1 : 2;
    if (tierA !== tierB) return tierA - tierB;
    // 2) 同层按清单原顺序（服务器已按关键词命中排序）
    if (a.originalIndex !== b.originalIndex) {
      return a.originalIndex - b.originalIndex;
    }
    return b.score - a.score;
  });
  const sources = ranked.map(r => r.source);
  const parseable = ranked.filter(r => r.clean).length;
  return {sources, total: ranked.length, parseable};
}

function buildCachePayload(data: LoadedBookSources, extended: boolean): CachedRules {
  return {
    extended,
    fetchedAt: data.fetchedAt,
    total: data.total,
    parseable: data.parseable,
    url: data.url,
    sources: data.sources.slice(0, CACHE_SOURCE_LIMIT),
  };
}

async function readRulesCache(extended: boolean): Promise<LoadedBookSources | null> {
  try {
    const key = extended ? RULES_CACHE_KEY_EXT : RULES_CACHE_KEY;
    const raw = await AsyncStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedRules>;
    if (
      !parsed ||
      typeof parsed.fetchedAt !== 'number' ||
      Date.now() - parsed.fetchedAt > CACHE_TTL_MS ||
      !Array.isArray(parsed.sources) ||
      parsed.sources.length === 0
    ) {
      return null;
    }
    return {
      sources: parsed.sources,
      total: typeof parsed.total === 'number' ? parsed.total : parsed.sources.length,
      parseable:
        typeof parsed.parseable === 'number' ? parsed.parseable : parsed.sources.length,
      fromCache: true,
      fetchedAt: parsed.fetchedAt,
      url: typeof parsed.url === 'string' ? parsed.url : '',
    };
  } catch {
    return null;
  }
}

async function writeRulesCache(
  data: LoadedBookSources,
  extended: boolean,
): Promise<void> {
  try {
    const key = extended ? RULES_CACHE_KEY_EXT : RULES_CACHE_KEY;
    await AsyncStorage.setItem(key, JSON.stringify(buildCachePayload(data, extended)));
  } catch {
    // 缓存失败不影响本次使用（大 JSON 可能超过 AsyncStorage 限制）
  }
}

/**
 * 拉取服务器下发的 Legado 书源清单（含完整规则），按可解析性排序后返回。
 * 内存缓存 + AsyncStorage 24h 缓存（仅缓存前 60 个源，避免 3.3MB 反复下载）。
 */
export async function loadBookSourcesRemote(
  opts: LoadBookSourcesOptions = {},
): Promise<LoadBookSourcesOutcome> {
  const extended = opts.extended === true;
  const limit =
    typeof opts.limit === 'number' && opts.limit >= 0
      ? Math.floor(opts.limit)
      : undefined;
  const sliceResult = (data: LoadedBookSources): LoadedBookSources => {
    if (limit === undefined || limit >= data.sources.length) return data;
    return {...data, sources: data.sources.slice(0, limit)};
  };

  if (!opts.force && memoryCache && memoryCache.extended === extended) {
    return {ok: true, data: sliceResult(memoryCache.data)};
  }
  if (!opts.force && inflightLoad && inflightLoad.extended === extended) {
    const outcome = await inflightLoad.promise;
    return outcome.ok ? {ok: true, data: sliceResult(outcome.data)} : outcome;
  }

  const run = async (): Promise<LoadBookSourcesOutcome> => {
    if (!opts.force) {
      const cached = await readRulesCache(extended);
      if (cached) {
        memoryCache = {extended, fetchedAt: cached.fetchedAt, data: cached};
        return {ok: true, data: cached};
      }
    }
    let manifest = null;
    try {
      manifest = await fetchManifest();
    } catch {
      manifest = null;
    }
    if (!manifest) {
      const st = getSyncState();
      const reason = st.message ? `：${st.message}` : '';
      return {
        ok: false,
        error: 'NO_MANIFEST',
        message: `书源由服务器下发，请先到「我的」同步服务器清单${reason}`,
      };
    }
    const bookEntry = manifest.entries?.book;
    const relPath = extended
      ? bookEntry?.extended ?? SOURCE_FILES.bookExtended
      : bookEntry?.recommended ?? SOURCE_FILES.bookRecommended;
    const url = resolveUrl(manifest, relPath);
    let text = '';
    try {
      text = await httpGetText(url, {
        timeoutMs: opts.timeoutMs ?? SOURCES_FETCH_TIMEOUT_MS,
        headers: {Accept: 'application/json, text/plain, */*'},
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        error: 'FETCH_FAILED',
        message: `书源清单下载失败：${msg}（请检查网络或到「我的」重新同步）`,
      };
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch {
      return {
        ok: false,
        error: 'PARSE',
        message: '书源清单解析失败（服务器返回内容不是合法 JSON）',
      };
    }
    if (!Array.isArray(raw)) {
      return {
        ok: false,
        error: 'PARSE',
        message: '书源清单格式不符（应为 Legado 书源数组）',
      };
    }
    const ranked = rankSources(raw);
    if (ranked.sources.length === 0) {
      return {
        ok: false,
        error: 'EMPTY',
        message: '书源清单中没有可用的 Legado 书源',
      };
    }
    const data: LoadedBookSources = {
      sources: ranked.sources,
      total: ranked.total,
      parseable: ranked.parseable,
      fromCache: false,
      fetchedAt: Date.now(),
      url,
    };
    memoryCache = {extended, fetchedAt: data.fetchedAt, data};
    await writeRulesCache(data, extended);
    return {ok: true, data};
  };

  const promise = run();
  if (!opts.force) {
    inflightLoad = {extended, promise};
    promise.then(
      () => {
        if (inflightLoad && inflightLoad.promise === promise) inflightLoad = null;
      },
      () => {
        if (inflightLoad && inflightLoad.promise === promise) inflightLoad = null;
      },
    );
  }
  const outcome = await promise;
  return outcome.ok ? {ok: true, data: sliceResult(outcome.data)} : outcome;
}

/* ============================== 多源并行搜索 ============================== */

export interface BookSearchResultItem extends SearchBookItem {
  /** 在排序后书源列表中的下标 */
  sourceIndex: number;
  sourceName: string;
  /** 完整书源（含规则），供阅读器 openBook / getChapterContent 使用 */
  source: LegadoSource;
}

export interface BookSearchFailure {
  sourceIndex: number;
  sourceName: string;
  reason: string;
}

export interface BookSearchResponse {
  keyword: string;
  results: BookSearchResultItem[];
  /** 成功返回（无网络/解析错误）的书源数，包含 0 结果的源 */
  okSources: number;
  /** 至少命中 1 条结果的书源数 */
  hitSources: number;
  failedSources: number;
  totalTried: number;
  failures: BookSearchFailure[];
  elapsedMs: number;
  /** 是否因总时长上限提前返回 */
  truncated: boolean;
  /** 书源清单加载失败时的提示 */
  sourceError?: string;
}

export interface SearchBooksOptions {
  limit?: number;
  concurrency?: number;
  perSourceTimeoutMs?: number;
  totalTimeoutMs?: number;
  page?: number;
  extended?: boolean;
  forceReload?: boolean;
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, ms);
    if (timer && typeof (timer as {unref?: () => void}).unref === 'function') {
      (timer as {unref: () => void}).unref();
    }
  });
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new BookEngineError('TIMEOUT', `超时（${Math.round(ms / 1000)}s）`));
    }, ms);
    promise.then(
      value => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      err => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/** 把错误归类成简短中文原因（供 UI 折叠展示） */
export function describeBookError(err: unknown): string {
  if (err instanceof BookEngineError) {
    if (err.code === 'TIMEOUT') {
      const msg = err.message && err.message !== '超时' ? err.message : '超时';
      return msg.slice(0, 60);
    }
    if (err.code === 'NETWORK') {
      const msg = err.message.replace(/^网络错误：/, '');
      return `网络错误：${msg.slice(0, 48)}`;
    }
    if (err.code === 'HTTP') {
      const m = /^HTTP (\d{3})/.exec(err.message);
      const status = m ? Number(m[1]) : 0;
      if (status === 401 || status === 403) return `${err.message}（源站拒绝访问/反爬）`;
      if (status === 429) return `${err.message}（请求过于频繁）`;
      if (status === 404) return `${err.message}（页面不存在）`;
      if (status >= 500) return `${err.message}（源站服务器错误）`;
      return err.message;
    }
    if (err.code === 'EMPTY') return err.message || '未解析到结果';
    return err.message.slice(0, 60);
  }
  const msg = err instanceof Error ? err.message : String(err);
  return msg.slice(0, 60) || '未知错误';
}

function dedupeAndSortResults(
  items: BookSearchResultItem[],
  keyword: string,
): BookSearchResultItem[] {
  const indexByKey = new Map<string, number>();
  const deduped: BookSearchResultItem[] = [];
  for (const item of items) {
    const key = `${item.name.trim()}|${(item.author || '').trim()}`;
    const existingIndex = indexByKey.get(key);
    if (existingIndex !== undefined) {
      // 同书多源命中：保留首条，但补齐首条缺失的封面/简介等字段
      const existing = deduped[existingIndex];
      const patch: Partial<BookSearchResultItem> = {};
      if (!existing.coverUrl && item.coverUrl) patch.coverUrl = item.coverUrl;
      if (!existing.intro && item.intro) patch.intro = item.intro;
      if (!existing.kind && item.kind) patch.kind = item.kind;
      if (!existing.lastChapter && item.lastChapter) {
        patch.lastChapter = item.lastChapter;
      }
      if (Object.keys(patch).length > 0) {
        deduped[existingIndex] = {...existing, ...patch};
      }
      continue;
    }
    indexByKey.set(key, deduped.length);
    deduped.push(item);
  }
  const kw = keyword.trim();
  const rank = (item: BookSearchResultItem): number => {
    const name = item.name.trim();
    if (name === kw) return 0;
    if (name.indexOf(kw) >= 0) return 1;
    return 2;
  };
  deduped.sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    return a.sourceIndex - b.sourceIndex;
  });
  return deduped;
}

/* ============================== 书源健康（失败降权 / 成功恢复） ============================== */

interface SourceHealthEntry {
  /** 连续失败次数（成功时清零） */
  fails: number;
  /** 连续成功次数 */
  oks: number;
  lastFailAt?: number;
  lastOkAt?: number;
  reason?: string;
}

let healthMap: Record<string, SourceHealthEntry> | null = null;
let healthLoading: Promise<void> | null = null;
let healthSaveTimer: ReturnType<typeof setTimeout> | null = null;

function sourceHost(source: LegadoSource): string {
  const m = /^https?:\/\/([^/?#]+)/i.exec(sanitizeBaseUrl(source.bookSourceUrl || ''));
  return m ? m[1].toLowerCase() : '';
}

function healthKeyOf(source: LegadoSource): string {
  return sourceHost(source) || source.bookSourceName || '';
}

async function ensureHealthLoaded(): Promise<void> {
  if (healthMap) return;
  if (!healthLoading) {
    healthLoading = (async () => {
      let loaded: Record<string, SourceHealthEntry> = {};
      try {
        const raw = await AsyncStorage.getItem(SOURCE_HEALTH_KEY);
        if (raw) {
          const parsed: unknown = JSON.parse(raw);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            loaded = parsed as Record<string, SourceHealthEntry>;
          }
        }
      } catch {
        loaded = {};
      }
      healthMap = loaded;
    })();
  }
  try {
    await healthLoading;
  } catch {
    if (!healthMap) healthMap = {};
  }
  if (!healthMap) healthMap = {};
}

function persistHealth(): void {
  if (!healthMap) return;
  try {
    AsyncStorage.setItem(SOURCE_HEALTH_KEY, JSON.stringify(healthMap)).catch(() => {});
  } catch {
    // 持久化失败不影响搜索
  }
}

function schedulePersistHealth(): void {
  if (healthSaveTimer) return;
  healthSaveTimer = setTimeout(() => {
    healthSaveTimer = null;
    persistHealth();
  }, 300);
  if (
    healthSaveTimer &&
    typeof (healthSaveTimer as {unref?: () => void}).unref === 'function'
  ) {
    (healthSaveTimer as {unref: () => void}).unref();
  }
}

function isSourceDownranked(
  host: string,
  entry: SourceHealthEntry | undefined,
  now: number,
): boolean {
  if (entry) {
    if (entry.fails > 0) {
      return now - (entry.lastFailAt ?? 0) < FAIL_COOLDOWN_MS * Math.min(entry.fails, 3);
    }
    return false;
  }
  return !!host && Object.prototype.hasOwnProperty.call(INITIAL_DOWNRANK_HOSTS, host);
}

/**
 * 候选源排序：健康源（保持原排序）→ 同域重复源 → 降权源（近期失败/初始失效或质量弱源）。
 * 不删除任何源，只调整尝试顺序，避免把预算浪费在已知失效/低质量源上。
 */
function prioritizeSources(sources: LegadoSource[], now: number): LegadoSource[] {
  const health = healthMap ?? {};
  const primary: LegadoSource[] = [];
  const dupHosts: LegadoSource[] = [];
  const downranked: LegadoSource[] = [];
  const seenHosts = new Set<string>();
  for (const source of sources) {
    const host = sourceHost(source);
    if (host && seenHosts.has(host)) {
      dupHosts.push(source);
      continue;
    }
    if (host) seenHosts.add(host);
    if (isSourceDownranked(host, health[healthKeyOf(source)], now)) {
      downranked.push(source);
    } else {
      primary.push(source);
    }
  }
  return [...primary, ...dupHosts, ...downranked];
}

function markSourceSuccess(source: LegadoSource): void {
  if (!healthMap) return;
  const key = healthKeyOf(source);
  if (!key) return;
  const prev = healthMap[key];
  healthMap[key] = {
    fails: 0,
    oks: (prev?.oks ?? 0) + 1,
    lastOkAt: Date.now(),
  };
  schedulePersistHealth();
}

function markSourceFailure(source: LegadoSource, reason: string): void {
  if (!healthMap) return;
  const key = healthKeyOf(source);
  if (!key) return;
  const prev = healthMap[key];
  healthMap[key] = {
    fails: (prev?.fails ?? 0) + 1,
    oks: 0,
    lastFailAt: Date.now(),
    reason,
  };
  schedulePersistHealth();
}

/**
 * 多源并行搜索：默认从排序后的书源中优先取 24 个健康源、并发 8、单源 10s、总时长 15s。
 * 慢源不会阻塞整体返回；合并结果按「同名+同作者」去重。
 */
export async function searchBooks(
  keyword: string,
  opts: SearchBooksOptions = {},
): Promise<BookSearchResponse> {
  const start = Date.now();
  const kw = (keyword || '').trim() || RECOMMENDED_KEYWORD;
  const limit = Math.max(1, opts.limit ?? DEFAULT_SEARCH_LIMIT);
  const concurrency = Math.max(1, opts.concurrency ?? DEFAULT_CONCURRENCY);
  const perSourceTimeoutMs = opts.perSourceTimeoutMs ?? DEFAULT_PER_SOURCE_TIMEOUT_MS;
  const totalTimeoutMs = opts.totalTimeoutMs ?? DEFAULT_TOTAL_TIMEOUT_MS;
  const page = opts.page ?? 1;

  const baseResponse = (sourceError?: string): BookSearchResponse => {
    const res: BookSearchResponse = {
      keyword: kw,
      results: [],
      okSources: 0,
      hitSources: 0,
      failedSources: 0,
      totalTried: 0,
      failures: [],
      elapsedMs: Date.now() - start,
      truncated: false,
    };
    if (sourceError) res.sourceError = sourceError;
    return res;
  };

  let loaded: LoadBookSourcesOutcome;
  try {
    loaded = await loadBookSourcesRemote({
      extended: opts.extended,
      force: opts.forceReload,
    });
  } catch (err) {
    return baseResponse(err instanceof Error ? err.message : String(err));
  }
  if (!loaded.ok) {
    return baseResponse(loaded.message);
  }

  await ensureHealthLoaded();
  // 健康源优先 + 同域去重 + 失败源降权，再取前 limit 个
  const sources = prioritizeSources(loaded.data.sources, Date.now()).slice(0, limit);
  const totalTried = sources.length;
  if (totalTried === 0) {
    return baseResponse('没有可用的书源（书源清单为空）');
  }

  const results: BookSearchResultItem[] = [];
  const failures: BookSearchFailure[] = [];
  let okSources = 0;
  let hitSources = 0;
  let nextIdx = 0;
  let truncated = false;
  // 总时长只约束并行搜索阶段（不含书源清单首次下载）
  const deadline = Date.now() + totalTimeoutMs;

  const worker = async (): Promise<void> => {
    while (true) {
      if (Date.now() >= deadline) {
        truncated = true;
        return;
      }
      const idx = nextIdx++;
      if (idx >= sources.length) return;
      const source = sources[idx];
      const sourceName = source.bookSourceName || '未知书源';
      const remaining = Math.max(800, Math.min(perSourceTimeoutMs, deadline - Date.now()));
      try {
        const list = await withTimeout(
          searchBook(source, kw, page, {timeoutMs: remaining}),
          remaining + 600,
        );
        okSources++;
        markSourceSuccess(source);
        if (list.length > 0) {
          hitSources++;
          for (const item of list.slice(0, MAX_RESULTS_PER_SOURCE)) {
            results.push({
              ...item,
              sourceIndex: idx,
              sourceName,
              source,
            });
          }
        }
      } catch (err) {
        const reason = describeBookError(err);
        markSourceFailure(source, reason);
        failures.push({
          sourceIndex: idx,
          sourceName,
          reason,
        });
      }
    }
  };

  const workerCount = Math.min(concurrency, sources.length);
  const workers: Array<Promise<void>> = [];
  for (let i = 0; i < workerCount; i++) workers.push(worker());
  await Promise.race([Promise.all(workers), sleep(Math.max(100, deadline - Date.now()) + 80)]);

  // 立即快照，避免迟到 Promise 修改返回数据
  const snapshotResults = results.slice();
  const snapshotFailures = failures.slice();
  const snapshotOk = okSources;
  const snapshotHit = hitSources;
  const elapsedMs = Date.now() - start;
  const truncatedSnapshot = truncated || snapshotOk + snapshotFailures.length < totalTried;
  const deduped = dedupeAndSortResults(snapshotResults, kw);
  const failedCount = totalTried - snapshotOk;
  const failureList = snapshotFailures.slice(0, 12);
  if (truncatedSnapshot && failureList.length < Math.min(failedCount, 12)) {
    const missing = Math.min(failedCount, 12) - failureList.length;
    for (let i = 0; i < missing; i++) {
      failureList.push({
        sourceIndex: -1,
        sourceName: '未完成',
        reason: '总时长超时，未完成搜索',
      });
    }
  }
  return {
    keyword: kw,
    results: deduped,
    okSources: snapshotOk,
    hitSources: snapshotHit,
    failedSources: failedCount,
    totalTried,
    failures: failureList,
    elapsedMs,
    truncated: truncatedSnapshot,
  };
}

/* ============================== 打开书籍 / 目录 / 正文 ============================== */

export interface OpenBookItem {
  source: LegadoSource;
  bookUrl: string;
  name?: string;
  author?: string;
  coverUrl?: string;
  intro?: string;
  kind?: string;
}

export interface OpenBookResult {
  info: BookInfo;
  chapters: ChapterItem[];
  source: LegadoSource;
  /** 目录加载失败但详情成功时的原因（chapters 为空） */
  tocError?: string;
}

/** 打开书籍：拉详情 + 目录（目录失败会回退用详情页再试一次） */
export async function openBook(
  item: OpenBookItem,
  opts: {timeoutMs?: number} = {},
): Promise<OpenBookResult> {
  const timeoutMs = opts.timeoutMs ?? 12000;
  const source = item.source;
  if (!source) {
    throw new BookEngineError('RULE', '缺少书源信息');
  }
  const bookUrl = item.bookUrl;
  if (!bookUrl) {
    throw new BookEngineError('RULE', '缺少书籍地址');
  }
  const info = await getBookInfo(source, bookUrl, {timeoutMs});
  const merged: BookInfo = {
    ...info,
    name: info.name || item.name || '',
    author: info.author || item.author || '',
    tocUrl: info.tocUrl || bookUrl,
  };
  if (!merged.coverUrl && item.coverUrl) merged.coverUrl = item.coverUrl;
  if (!merged.intro && item.intro) merged.intro = item.intro;
  if (!merged.kind && item.kind) merged.kind = item.kind;

  let chapters: ChapterItem[] = [];
  let tocError: string | undefined;
  try {
    chapters = await getToc(source, merged.tocUrl, bookUrl, {timeoutMs});
  } catch (err) {
    tocError = describeBookError(err);
    if (merged.tocUrl !== bookUrl) {
      try {
        chapters = await getToc(source, bookUrl, bookUrl, {timeoutMs});
        tocError = undefined;
      } catch {
        // 保留第一次的 tocError
      }
    }
  }
  const result: OpenBookResult = {info: merged, chapters, source};
  if (tocError) result.tocError = tocError;
  return result;
}

const contentCache = new Map<string, string>();

/** 获取章节正文（内存缓存最近 8 章） */
export async function getChapterContent(
  source: LegadoSource,
  chapter: Pick<ChapterItem, 'url' | 'name'>,
  opts: {timeoutMs?: number} = {},
): Promise<string> {
  if (!source) throw new BookEngineError('RULE', '缺少书源信息');
  if (!chapter || !chapter.url) throw new BookEngineError('RULE', '缺少章节地址');
  const key = `${source.bookSourceUrl}|${chapter.url}`;
  const cached = contentCache.get(key);
  if (cached !== undefined) {
    contentCache.delete(key);
    contentCache.set(key, cached);
    return cached;
  }
  const text = await getContent(source, chapter.url, {
    timeoutMs: opts.timeoutMs ?? 12000,
  });
  contentCache.set(key, text);
  while (contentCache.size > CONTENT_CACHE_MAX) {
    const first = contentCache.keys().next();
    if (first.done) break;
    contentCache.delete(first.value);
  }
  return text;
}

/** 清空内存缓存（书源清单 / 章节内容），供「重新同步」等场景调用 */
export function clearBookCaches(): void {
  memoryCache = null;
  inflightLoad = null;
  contentCache.clear();
}

/** 当前内存中已加载的书源数量（0 表示尚未拉取清单） */
export function getLoadedSourceCount(): number {
  return memoryCache?.data.sources.length ?? 0;
}

/** 书源规则摘要（供调试/UI 展示，不暴露大字段） */
export function summarizeSource(source: LegadoSource): string {
  const q = evaluateSourceQuality(source);
  return `${source.bookSourceName}（${q.complete ? '规则完整' : `缺少 ${q.missing.join('/')}`}${
    q.unsupportedRequired.length ? ` · 依赖 ${q.unsupportedRequired.join(',')}` : ''
  }）`;
}

/** 兼容导出：取当前已加载书源中规则完整的数量（未加载返回 0） */
export function getParseableSourceCount(): number {
  return memoryCache?.data.parseable ?? 0;
}

/** 取某书源搜索/目录/正文规则是否齐全（UI 可选展示） */
export function isSourceComplete(source: LegadoSource): boolean {
  return evaluateSourceQuality(source).complete;
}

/** 取某字段规则（供调试/扩展，不参与主流程） */
export function getSourceRule(source: LegadoSource, block: keyof LegadoSource, key: string): string {
  const b = source[block];
  if (!b || typeof b !== 'object') return '';
  return ruleOf(b as Record<string, string | undefined>, key);
}
