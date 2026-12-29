/**
 * 悦动三界 · Legado 书源规则引擎（纯 TS：axios + cheerio + he）
 *
 * 设计目标：在 RN / Hermes 与 Node 自测脚本中复用同一份实现。
 * 支持：
 *  - 默认规则：CSS / `class.` `tag.` `id.` `text.` / `@text` `@html` `@all` `@textNodes`
 *    `@ownText` / 属性（href/src/content/value/title/data-* 等）/ `children` /
 *    索引（`.0` `.-1` `.0:3`）与排除（`!0:1:2`）
 *  - `&&`（结果拼接/合并）、`||`（取首个非空）、`##正则##替换`、`###` 阶段分隔
 *  - `@css:`、`@XPath:`（内置常用 XPath 子集翻译，无需额外依赖）、`@json:`/`@JSon:`/`$..`
 *    JSONPath 子集、`{{...}}` 模板（key / searchKey / page / result / chapter.xxx / JSONPath / 规则）
 *  - `@js:` / `<js>...</js>`（new Function + 直接 eval，提供最小 `java` 桥）
 *  - 搜索 URL 选项 `,{...}`（charset / method / body / headers）
 *  - 响应编码探测（UTF-8 手写解码；GBK 优先 TextDecoder('gbk')，不支持则回退并计数）
 *
 * 不支持（会记录到 stats 并返回空，不抛出）：`java.ajax` 同步网络、`@put:`/`@get:`、
 * `webView` 选项、`nextContentUrl` 多页正文、复杂 XPath 轴函数。
 */
import axios from 'axios';
import * as cheerio from 'cheerio';
import he from 'he';
import {GB2312_TABLE} from './gbkTable';

/* ============================== 类型 ============================== */

export type RuleBlock = Record<string, string | undefined>;

export interface LegadoSource {
  bookSourceName: string;
  bookSourceUrl: string;
  bookSourceComment?: string;
  bookSourceType?: number;
  enabled?: boolean;
  enabledCookieJar?: boolean;
  searchUrl?: string;
  header?: string;
  charset?: string;
  ruleSearch?: RuleBlock;
  ruleBookInfo?: RuleBlock;
  ruleToc?: RuleBlock;
  ruleContent?: RuleBlock;
  weight?: number;
  customOrder?: number;
  [key: string]: unknown;
}

export interface SearchBookItem {
  name: string;
  author: string;
  bookUrl: string;
  coverUrl?: string;
  intro?: string;
  kind?: string;
  lastChapter?: string;
  wordCount?: string;
}

export interface BookInfo {
  name: string;
  author: string;
  coverUrl?: string;
  intro?: string;
  kind?: string;
  lastChapter?: string;
  wordCount?: string;
  /** 目录页地址（缺省为详情页 bookUrl） */
  tocUrl: string;
}

export interface ChapterItem {
  name: string;
  url: string;
  volumeName?: string;
}

export type BookEngineErrorCode =
  | 'TIMEOUT'
  | 'NETWORK'
  | 'HTTP'
  | 'PARSE'
  | 'EMPTY'
  | 'RULE'
  | 'UNSUPPORTED';

export class BookEngineError extends Error {
  readonly code: BookEngineErrorCode;

  constructor(code: BookEngineErrorCode, message: string) {
    super(message);
    this.name = 'BookEngineError';
    this.code = code;
    if (Object.setPrototypeOf) {
      Object.setPrototypeOf(this, BookEngineError.prototype);
    }
  }
}

export interface EngineStats {
  requests: number;
  timeouts: number;
  httpErrors: number;
  networkErrors: number;
  gbkRequests: number;
  gbkDecoded: number;
  gbkFallback: number;
  jsEvaluated: number;
  jsFailed: number;
  xpathEvaluated: number;
  xpathUnsupported: number;
  nextTocIgnored: number;
}

const stats: EngineStats = {
  requests: 0,
  timeouts: 0,
  httpErrors: 0,
  networkErrors: 0,
  gbkRequests: 0,
  gbkDecoded: 0,
  gbkFallback: 0,
  jsEvaluated: 0,
  jsFailed: 0,
  xpathEvaluated: 0,
  xpathUnsupported: 0,
  nextTocIgnored: 0,
};

export function getEngineStats(): EngineStats {
  return {...stats};
}

export function resetEngineStats(): void {
  stats.requests = 0;
  stats.timeouts = 0;
  stats.httpErrors = 0;
  stats.networkErrors = 0;
  stats.gbkRequests = 0;
  stats.gbkDecoded = 0;
  stats.gbkFallback = 0;
  stats.jsEvaluated = 0;
  stats.jsFailed = 0;
  stats.xpathEvaluated = 0;
  stats.xpathUnsupported = 0;
  stats.nextTocIgnored = 0;
}

/* ============================== HTTP ============================== */

export const DEFAULT_TIMEOUT_MS = 12000;
export const DEFAULT_UA =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';

export interface HttpRequestOptions {
  method?: string;
  body?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  charset?: string;
  referer?: string;
}

export interface HttpResult {
  text: string;
  finalUrl: string;
  status: number;
  charset: string;
  byteLength: number;
  gbkFallback?: boolean;
}

type BinaryLike = ArrayBuffer | ArrayBufferView | Uint8Array | string;

function toUint8(data: unknown): Uint8Array {
  if (data instanceof Uint8Array) {
    return data;
  }
  if (typeof ArrayBuffer !== 'undefined' && data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }
  if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(data)) {
    const view = data as ArrayBufferView;
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  }
  if (typeof data === 'string') {
    return utf8Encode(data);
  }
  return new Uint8Array(0);
}

function utf8Encode(input: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < input.length; i++) {
    let cp = input.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < input.length) {
      const next = input.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (next - 0xdc00);
        i++;
      }
    }
    if (cp < 0x80) {
      out.push(cp);
    } else if (cp < 0x800) {
      out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if (cp < 0x10000) {
      out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else {
      out.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f),
      );
    }
  }
  return new Uint8Array(out);
}

function decodeUtf8(bytes: Uint8Array): string {
  const chunks: string[] = [];
  let cur = '';
  let i = 0;
  const len = bytes.length;
  while (i < len) {
    const b0 = bytes[i++];
    if (b0 < 0x80) {
      cur += String.fromCharCode(b0);
    } else if ((b0 & 0xe0) === 0xc0 && i < len) {
      const b1 = bytes[i++];
      cur += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
    } else if ((b0 & 0xf0) === 0xe0 && i + 1 < len) {
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      cur += String.fromCharCode(
        ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f),
      );
    } else if ((b0 & 0xf8) === 0xf0 && i + 2 < len) {
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      const b3 = bytes[i++];
      let cp =
        ((b0 & 0x07) << 18) |
        ((b1 & 0x3f) << 12) |
        ((b2 & 0x3f) << 6) |
        (b3 & 0x3f);
      if (cp > 0xffff) {
        cp -= 0x10000;
        cur += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
      } else {
        cur += String.fromCharCode(cp);
      }
    } else {
      cur += '\uFFFD';
    }
    if (cur.length >= 8192) {
      chunks.push(cur);
      cur = '';
    }
  }
  if (cur) chunks.push(cur);
  return chunks.join('');
}

function normalizeCharset(cs?: string | null): string {
  const v = String(cs || '').trim().toLowerCase().replace(/^["']|["']$/g, '');
  if (!v) return '';
  if (/^(gbk|gb2312|gb18030|x-gbk|cp936)$/.test(v)) return 'gbk';
  if (/^utf-?8$/.test(v)) return 'utf-8';
  if (/^utf-?16le$/.test(v)) return 'utf-16le';
  if (/^utf-?16be$/.test(v)) return 'utf-16be';
  return v;
}

function asciiSlice(bytes: Uint8Array, start: number, end: number): string {
  const limit = Math.min(bytes.length, end);
  let out = '';
  for (let i = start; i < limit; i++) {
    const b = bytes[i];
    out += b < 128 ? String.fromCharCode(b) : '?';
  }
  return out;
}

function sniffHtmlCharset(bytes: Uint8Array): string {
  const head = asciiSlice(bytes, 0, 4096);
  let m = /<meta[^>]+charset\s*=\s*["']?\s*([\w-]+)/i.exec(head);
  if (m) return normalizeCharset(m[1]);
  m = /content\s*=\s*["'][^"']*charset\s*=\s*([\w-]+)/i.exec(head);
  if (m) return normalizeCharset(m[1]);
  m = /<\?xml[^>]*encoding\s*=\s*["']([\w-]+)/i.exec(head);
  if (m) return normalizeCharset(m[1]);
  return '';
}

function tryTextDecoder(bytes: Uint8Array, label: string): string | null {
  const g = typeof globalThis !== 'undefined' ? (globalThis as Record<string, unknown>) : {};
  const TD = g.TextDecoder as
    | (new (encoding?: string) => {decode: (input: Uint8Array) => string})
    | undefined;
  if (typeof TD !== 'function') return null;
  try {
    const decoder = new TD(label);
    return decoder.decode(bytes);
  } catch {
    return null;
  }
}

/* -------------------- GB2312 表编解码（无 TextDecoder 时的兜底） -------------------- */

let gbkEncodeMap: Map<string, number> | null = null;

function getGbkEncodeMap(): Map<string, number> {
  if (gbkEncodeMap) return gbkEncodeMap;
  const map = new Map<string, number>();
  for (let i = 0; i < GB2312_TABLE.length; i++) {
    const ch = GB2312_TABLE[i];
    if (ch !== '\uFFFD' && !map.has(ch)) map.set(ch, i);
  }
  gbkEncodeMap = map;
  return map;
}

function decodeGbkWithTable(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  const len = bytes.length;
  while (i < len) {
    const b0 = bytes[i];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
      i++;
      continue;
    }
    if (i + 1 >= len) {
      out += '\uFFFD';
      i++;
      continue;
    }
    const b1 = bytes[i + 1];
    if (b0 >= 0xa1 && b0 <= 0xf7 && b1 >= 0xa1 && b1 <= 0xfe) {
      const idx = (b0 - 0xa1) * 94 + (b1 - 0xa1);
      const ch = GB2312_TABLE[idx];
      out += ch && ch !== '\uFFFD' ? ch : '\uFFFD';
    } else {
      out += '\uFFFD';
    }
    i += 2;
  }
  return out;
}

/** 按 GB2312 编码把关键词转为 URL 百分号形式（用于 charset=gbk 的书源） */
export function encodeGbkPercent(input: string): string {
  const chars = Array.from(String(input ?? ''));
  let out = '';
  const map = getGbkEncodeMap();
  for (const ch of chars) {
    const cp = ch.codePointAt(0) ?? 0;
    if (/^[A-Za-z0-9\-_.~]$/.test(ch)) {
      out += ch;
      continue;
    }
    if (cp < 0x80) {
      out += `%${cp.toString(16).toUpperCase().padStart(2, '0')}`;
      continue;
    }
    const idx = map.get(ch);
    if (idx !== undefined) {
      const row = 0xa1 + Math.floor(idx / 94);
      const col = 0xa1 + (idx % 94);
      out += `%${row.toString(16).toUpperCase().padStart(2, '0')}%${col
        .toString(16)
        .toUpperCase()
        .padStart(2, '0')}`;
    } else {
      out += encodeURIComponent(ch);
    }
  }
  return out;
}

function decodeBytes(
  bytes: Uint8Array,
  preferred?: string,
): {text: string; charset: string; gbkFallback: boolean} {
  // BOM
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return {text: decodeUtf8(bytes.subarray(3)), charset: 'utf-8', gbkFallback: false};
  }
  let charset = normalizeCharset(preferred) || sniffHtmlCharset(bytes) || 'utf-8';
  if (charset === 'gbk') {
    stats.gbkRequests++;
    const decoded = tryTextDecoder(bytes, 'gbk') ?? tryTextDecoder(bytes, 'gb18030');
    if (decoded !== null) {
      stats.gbkDecoded++;
      return {text: decoded, charset: 'gbk', gbkFallback: false};
    }
    // TextDecoder 不可用（如 RN/Hermes）：用内置 GB2312 表兜底
    stats.gbkFallback++;
    return {text: decodeGbkWithTable(bytes), charset: 'gbk', gbkFallback: true};
  }
  if (charset === 'utf-16le' || charset === 'utf-16be') {
    const decoded = tryTextDecoder(bytes, charset);
    if (decoded !== null) {
      return {text: decoded, charset, gbkFallback: false};
    }
    return {text: decodeUtf8(bytes), charset: 'utf-8', gbkFallback: false};
  }
  return {text: decodeUtf8(bytes), charset, gbkFallback: false};
}

function getFinalUrl(res: unknown, fallback: string): string {
  const r = res as {
    request?: {
      res?: {responseUrl?: string};
      responseURL?: string;
      responseUrl?: string;
    };
  };
  return (
    r?.request?.res?.responseUrl ||
    r?.request?.responseURL ||
    r?.request?.responseUrl ||
    fallback
  );
}

function classifyAxiosError(err: unknown): BookEngineError {
  const e = err as {code?: string; message?: string; response?: {status?: number}};
  const message = e?.message || String(err);
  if (e?.response?.status) {
    stats.httpErrors++;
    return new BookEngineError('HTTP', `HTTP ${e.response.status}`);
  }
  if (e?.code === 'ECONNABORTED' || /timeout|超时/i.test(message)) {
    stats.timeouts++;
    return new BookEngineError('TIMEOUT', `请求超时（${message}）`);
  }
  stats.networkErrors++;
  return new BookEngineError('NETWORK', `网络错误：${message}`);
}

/** 净化请求头值：去换行/控制字符，非 ASCII 字符转百分号（避免 axios 报 Invalid character in header content） */
function sanitizeHeaderValue(v: unknown): string {
  let s = String(v ?? '').replace(/[\r\n]+/g, ' ').trim();
  if (/[^\x20-\x7E]/.test(s)) {
    s = s.replace(/[^\x20-\x7E]/g, ch => {
      try {
        return encodeURIComponent(ch);
      } catch {
        return '';
      }
    });
  }
  return s;
}

/** 瞬时网络错误（连接被重置/管道断开等）：可快速重试一次；超时不重试（预算有限） */
function isRetryableNetworkError(err: unknown): boolean {
  const e = err as {code?: string; message?: string};
  const code = String(e?.code || '');
  const message = String(e?.message || '');
  if (/^(ECONNRESET|EPIPE|EAI_AGAIN|ESOCKETTIMEDOUT)$/i.test(code)) return true;
  if (/socket hang up|ECONNRESET|EPIPE|Client network socket disconnected/i.test(message)) {
    return true;
  }
  return false;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/** 底层 HTTP 请求：超时 12s、自动 UA、arraybuffer 读取后按响应头/meta 探测编码；瞬时断连重试一次 */
export async function httpGet(
  url: string,
  opts: HttpRequestOptions = {},
): Promise<HttpResult> {
  stats.requests++;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const rawHeaders: Record<string, string> = {
    'User-Agent': DEFAULT_UA,
    Accept:
      'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.7',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6',
    ...(opts.referer ? {Referer: encodeUrlUnicode(opts.referer)} : {}),
    ...(opts.headers ?? {}),
  };
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawHeaders)) {
    if (v === undefined || v === null) continue;
    headers[k] = sanitizeHeaderValue(v);
  }
  let res:
    | {
        status?: number;
        data?: BinaryLike;
        headers?: Record<string, unknown>;
        request?: unknown;
      }
    | undefined;
  const startedAt = Date.now();
  let lastErr: unknown;
  // 瞬时断连最多重试 2 次（共 3 次尝试），每次重试前留出足够剩余时间
  for (let attempt = 1; attempt <= 3; attempt++) {
    const remaining = timeoutMs - (Date.now() - startedAt);
    if (attempt > 1 && remaining < 900) break;
    try {
      res = (await axios.request({
        url,
        method: (opts.method || 'GET').toUpperCase() as 'GET' | 'POST',
        data: opts.body,
        headers,
        timeout: Math.max(500, remaining),
        responseType: 'arraybuffer',
        validateStatus: () => true,
        maxRedirects: 5,
        maxContentLength: 12 * 1024 * 1024,
        maxBodyLength: 12 * 1024 * 1024,
      })) as unknown as typeof res;
      lastErr = undefined;
      break;
    } catch (err) {
      const e = err as {code?: string; message?: string};
      const certErr =
        /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS/i.test(String(e?.code || '')) ||
        /certificate/i.test(String(e?.message || ''));
      if (certErr && /^https:\/\//i.test(url)) {
        // 站点证书过期/自签：回退 http 重试一次
        return httpGet(url.replace(/^https:\/\//i, 'http://'), {
          ...opts,
          timeoutMs: Math.max(1200, timeoutMs - (Date.now() - startedAt)),
        });
      }
      lastErr = err;
      if (attempt < 3 && isRetryableNetworkError(err) && timeoutMs - (Date.now() - startedAt) >= 1200) {
        await sleepMs(attempt === 1 ? 160 : 320);
        continue;
      }
      break;
    }
  }
  if (lastErr || !res) {
    throw classifyAxiosError(lastErr ?? new Error('请求未返回响应'));
  }
  const status = res.status ?? 0;
  if (status < 200 || status >= 300) {
    stats.httpErrors++;
    throw new BookEngineError('HTTP', `HTTP ${status}`);
  }
  const bytes = toUint8(res.data);
  const contentType = String(res.headers?.['content-type'] ?? '');
  const headerCs = /charset\s*=\s*([\w-]+)/i.exec(contentType)?.[1];
  const preferred = opts.charset || headerCs || '';
  const decoded = decodeBytes(bytes, preferred);
  return {
    text: decoded.text,
    finalUrl: getFinalUrl(res, url),
    status,
    charset: decoded.charset,
    byteLength: bytes.length,
    gbkFallback: decoded.gbkFallback || undefined,
  };
}

/** 便捷方法：只取解码后的文本 */
export async function httpGetText(
  url: string,
  opts: HttpRequestOptions = {},
): Promise<string> {
  const res = await httpGet(url, opts);
  return res.text;
}

/* ============================== URL / 书源工具 ============================== */

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

export function ruleOf(block: RuleBlock | undefined, key: string): string {
  if (!block || typeof block !== 'object') return '';
  const v = block[key];
  return typeof v === 'string' ? v.trim() : '';
}

/** 从书源 header 字段解析请求头（JSON 或 Key: Value 行） */
export function parseSourceHeaders(source?: LegadoSource): Record<string, string> {
  const raw = source?.header;
  if (!raw || typeof raw !== 'string') return {};
  const trimmed = raw.trim();
  if (!trimmed) return {};
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (isRecord(parsed)) {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (v !== undefined && v !== null) out[k] = String(v);
      }
      return out;
    }
  } catch {
    // 非 JSON：按行解析
  }
  const out: Record<string, string> = {};
  for (const line of trimmed.split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx > 0) {
      const k = line.slice(0, idx).trim();
      const v = line.slice(idx + 1).trim();
      if (k && v) out[k] = v;
    }
  }
  return out;
}

/** 清理书源根地址：去 [图片] 前缀、去 # 片段、补协议 */
export function sanitizeBaseUrl(raw: string): string {
  let s = String(raw || '').trim();
  s = s.replace(/^\[[^\]]*\]/, '').trim();
  s = s.replace(/#.*$/, '');
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = `http://${s.replace(/^\/+/, '')}`;
  return s;
}

/** 去掉 Legado URL 尾部请求选项：`,{'webView': true}` / `,{"method":"POST"}` */
export function stripUrlOptionSuffix(raw: string): string {
  const s = String(raw || '').trim();
  const m = /^(.*?),\s*(\{[\s\S]*\})\s*$/.exec(s);
  if (!m) return s;
  const tail = m[2];
  if (/^\{\s*(?:"[^"]+"|'[^']+'|[A-Za-z_]\w*)\s*:/.test(tail)) {
    return m[1].trim();
  }
  return s;
}

/** 从字符串末尾的 `}` 反向找配对的 `{`（跳过字符串内容）；找不到返回 -1 */
function findMatchingOpenBraceBackward(s: string, closeIdx: number): number {
  let depth = 0;
  let quote = '';
  for (let i = closeIdx; i >= 0; i--) {
    const ch = s[i];
    if (quote) {
      if (ch === quote && s[i - 1] !== '\\') quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '}') {
      depth++;
    } else if (ch === '{') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** 拆分 searchUrl 与其后的 `,{...}` JSON 选项（选项可含逗号/嵌套对象，兼容单引号写法） */
export function splitUrlOptions(raw: string): {
  url: string;
  options: Record<string, unknown>;
} {
  const s = String(raw || '').trim();
  if (s.endsWith('}')) {
    const open = findMatchingOpenBraceBackward(s, s.length - 1);
    if (open > 0) {
      let commaIdx = open - 1;
      while (commaIdx >= 0 && /\s/.test(s[commaIdx])) commaIdx--;
      if (commaIdx >= 0 && s[commaIdx] === ',') {
        const tail = s.slice(open);
        let parsed: unknown;
        try {
          parsed = JSON.parse(tail);
        } catch {
          try {
            // 兼容 Legado 书源里常见的单引号写法：{ 'charset': 'gb2312' }
            parsed = JSON.parse(tail.replace(/'/g, '"'));
          } catch {
            parsed = null;
          }
        }
        if (isRecord(parsed)) {
          return {url: s.slice(0, commaIdx).trim(), options: parsed};
        }
      }
    }
  }
  return {url: s, options: {}};
}

function normalizePathPart(path: string): string {
  const leading = path.startsWith('/');
  const parts = path.split('/');
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length > 0) stack.pop();
    } else {
      stack.push(part);
    }
  }
  return `${leading ? '/' : ''}${stack.join('/')}`;
}

/** 解析相对 URL（相对 base 的目录；支持 //host、/path、?query、#hash、./ ../） */
export function resolveUrl(base: string, rel: string): string {
  let r = String(rel || '').trim();
  if (!r) return '';
  r = stripUrlOptionSuffix(r);
  if (/^https?:\/\//i.test(r)) return r;
  const b = sanitizeBaseUrl(base || '');
  if (r.startsWith('//')) {
    const m = /^(https?:)/i.exec(b);
    return `${m ? m[1] : 'https:'}${r}`;
  }
  const m = /^(https?):\/\/([^/?#]+)([^?#]*)?/i.exec(b);
  if (!m) return r;
  const origin = `${m[1]}://${m[2]}`;
  const basePath = m[3] || '/';
  if (r.startsWith('/')) {
    return origin + normalizePathPart(r);
  }
  if (r.startsWith('?')) return origin + basePath + r;
  if (r.startsWith('#')) return origin + basePath + r;
  const dir = basePath.slice(0, basePath.lastIndexOf('/') + 1) || '/';
  const qIdx = r.search(/[?#]/);
  const pathPart = qIdx >= 0 ? r.slice(0, qIdx) : r;
  const suffix = qIdx >= 0 ? r.slice(qIdx) : '';
  const normalized = normalizePathPart(dir + pathPart);
  return origin + normalized + suffix;
}

/** 把 URL 中非 ASCII 字符（含空格）做 UTF-8 百分号编码，保留已有 %xx */
export function encodeUrlUnicode(url: string): string {
  return String(url || '').replace(/[^\x21-\x7E]/g, ch => {
    try {
      return encodeURIComponent(ch);
    } catch {
      return '';
    }
  });
}

/** 去掉 HTML 标签并解码实体（用于元数据字段清洗） */
function stripTags(text: string): string {
  return text.replace(/<[^>]+>/g, ' ');
}

export function cleanField(raw: string): string {
  let s = String(raw ?? '');
  if (!s) return '';
  if (s.indexOf('<') >= 0 && /<\/?[a-zA-Z!]/.test(s)) {
    s = stripTags(s);
  }
  s = he.decode(s);
  return s.replace(/\s+/g, ' ').trim();
}

/** HTML / 富文本转纯文本（<br>、</p> 转段落换行；解码实体；去空行） */
export function htmlToPlainText(input: string): string {
  let s = String(input ?? '');
  if (!s) return '';
  if (/<\/?[a-zA-Z!][^>]*>/.test(s)) {
    s = s.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, '');
    s = s.replace(/<!--[\s\S]*?-->/g, '');
    s = s.replace(/<br\s*\/?>/gi, '\n');
    s = s.replace(
      /<\/?(p|div|li|tr|h[1-6]|section|article|dd|dt|blockquote|pre|ul|ol|table)[^>]*>/gi,
      '\n',
    );
    s = s.replace(/<[^>]+>/g, '');
  }
  s = he.decode(s);
  s = s
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/\u3000/g, ' ')
    .replace(/[ \t]+/g, ' ');
  const lines = s
    .split('\n')
    .map(line => line.trim())
    // 去掉部分书源正文里残留的 Markdown 标题符号（如「##风卷」→「风卷」）
    .map(line => line.replace(/^(?:#{2,6}\s*|#\s+)/, '').trim())
    .filter(line => line.length > 0);
  return lines.join('\n').trim();
}

/* ============================== 规则求值：上下文 / 状态 ============================== */

export interface EvalContext {
  $: cheerio.CheerioAPI;
  html: string;
  rawText: string;
  baseUrl: string;
  source: LegadoSource;
  json?: unknown;
  vars: Record<string, string>;
  chapter?: Record<string, string>;
  bookVars?: Record<string, string>;
}

type EvalState =
  | {kind: 'elements'; elements: cheerio.AnyNode[]; root?: boolean}
  | {kind: 'string'; text: string}
  | {kind: 'json'; json: unknown};

function createContext(
  html: string,
  baseUrl: string,
  source: LegadoSource,
  vars: Record<string, string> = {},
  json?: unknown,
  chapter?: Record<string, string>,
  bookVars?: Record<string, string>,
): EvalContext {
  const text = html ?? '';
  let $: cheerio.CheerioAPI;
  try {
    $ = cheerio.load(text);
  } catch {
    $ = cheerio.load('');
  }
  return {
    $,
    html: text,
    rawText: text,
    baseUrl,
    source,
    json,
    vars,
    chapter,
    bookVars,
  };
}

function rootState(ctx: EvalContext): EvalState {
  const root = ctx.$.root();
  return {kind: 'elements', elements: root.toArray(), root: true};
}

function isRootState(state: EvalState): boolean {
  if (state.kind !== 'elements') return false;
  if (state.root) return true;
  const els = state.elements;
  return els.length === 1 && (els[0] as {type?: string})?.type === 'root';
}

function isElementNode(v: unknown): v is cheerio.Element {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.type === 'string' &&
    (o.type === 'tag' || o.type === 'script' || o.type === 'style') &&
    Array.isArray(o.children) &&
    !!o.attribs &&
    typeof o.attribs === 'object'
  );
}

function stateToString(state: EvalState, ctx: EvalContext): string {
  if (state.kind === 'string') return state.text;
  if (state.kind === 'json') {
    const v = state.json;
    if (v === undefined || v === null) return '';
    if (typeof v === 'string') return v;
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    if (Array.isArray(v)) {
      const parts = v.map(item => {
        if (item === undefined || item === null) return '';
        if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') {
          return String(item);
        }
        return JSON.stringify(item);
      });
      return parts.filter(p => p !== '').join('\n');
    }
    return JSON.stringify(v);
  }
  // elements
  if (isRootState(state)) return ctx.rawText;
  return state.elements
    .map(node => {
      try {
        return ctx.$.html(node as cheerio.Element) || '';
      } catch {
        return '';
      }
    })
    .filter(Boolean)
    .join('\n');
}

function stateToJsValue(state: EvalState, ctx: EvalContext): unknown {
  if (state.kind === 'string') return state.text;
  if (state.kind === 'json') return state.json;
  if (isRootState(state)) return ctx.rawText;
  return stateToString(state, ctx);
}

function isEmptyState(state: EvalState): boolean {
  if (state.kind === 'string') return state.text.trim() === '';
  if (state.kind === 'elements') return state.elements.length === 0;
  const v = state.json;
  if (v === undefined || v === null) return true;
  if (typeof v === 'string') return v.trim() === '';
  if (Array.isArray(v)) return v.length === 0;
  if (isRecord(v)) return Object.keys(v).length === 0;
  return false;
}

/* ============================== 规则切分 ============================== */

/** 按 `###` 与顶层换行切分阶段（跳过引号/括号/<js>/@js:/##正则尾部） */
function splitStages(rule: string): string[] {
  const stages: string[] = [];
  let cur = '';
  let i = 0;
  let quote = '';
  let depth = 0;
  while (i < rule.length) {
    const ch = rule[i];
    if (quote) {
      cur += ch;
      if (ch === '\\') {
        cur += rule[i + 1] ?? '';
        i += 2;
        continue;
      }
      if (ch === quote) quote = '';
      i++;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      cur += ch;
      i++;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      depth++;
      cur += ch;
      i++;
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      depth = Math.max(0, depth - 1);
      cur += ch;
      i++;
      continue;
    }
    if (ch === '<' && /^<js>/i.test(rule.slice(i))) {
      const end = rule.toLowerCase().indexOf('</js>', i + 4);
      const block = end >= 0 ? rule.slice(i, end + 5) : rule.slice(i);
      cur += block;
      i += block.length;
      continue;
    }
    if (ch === '@' && /^@js:/i.test(rule.slice(i))) {
      cur += rule.slice(i);
      i = rule.length;
      continue;
    }
    if (ch === '#' && rule[i + 1] === '#' && rule[i + 2] === '#') {
      if (cur.trim()) stages.push(cur);
      cur = '';
      i += 3;
      continue;
    }
    if (ch === '#' && rule[i + 1] === '#') {
      const rest = rule.slice(i);
      const m = /###|\r?\n/.exec(rest);
      if (m && typeof m.index === 'number') {
        const endIdx = i + m.index;
        cur += rule.slice(i, endIdx);
        i = endIdx;
        continue;
      }
      cur += rest;
      i = rule.length;
      continue;
    }
    if (depth === 0 && (ch === '\n' || ch === '\r')) {
      if (cur.trim()) stages.push(cur);
      cur = '';
      i++;
      continue;
    }
    cur += ch;
    i++;
  }
  if (cur.trim()) stages.push(cur);
  return stages.map(s => s.trim()).filter(Boolean);
}

/** 按顶层 `&&` / `||` 切分（跳过引号/括号/<js>/@js:/##正则尾部） */
function splitLogical(rule: string, sep: '&&' | '||'): string[] {
  const parts: string[] = [];
  let cur = '';
  let i = 0;
  let quote = '';
  let depth = 0;
  while (i < rule.length) {
    const ch = rule[i];
    if (quote) {
      cur += ch;
      if (ch === '\\') {
        cur += rule[i + 1] ?? '';
        i += 2;
        continue;
      }
      if (ch === quote) quote = '';
      i++;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      cur += ch;
      i++;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      depth++;
      cur += ch;
      i++;
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      depth = Math.max(0, depth - 1);
      cur += ch;
      i++;
      continue;
    }
    if (ch === '<' && /^<js>/i.test(rule.slice(i))) {
      cur += rule.slice(i);
      break;
    }
    if (ch === '@' && /^@js:/i.test(rule.slice(i))) {
      cur += rule.slice(i);
      break;
    }
    if (ch === '#' && rule[i + 1] === '#') {
      cur += rule.slice(i);
      break;
    }
    if (depth === 0 && rule.startsWith(sep, i)) {
      parts.push(cur);
      cur = '';
      i += sep.length;
      continue;
    }
    cur += ch;
    i++;
  }
  if (cur.trim()) parts.push(cur);
  return parts.map(s => s.trim()).filter(Boolean);
}

/** 按顶层 `@` 切分操作链（跳过引号/括号/<js> 块；`@js:` 之后整段作为 JS） */
function splitOps(segment: string): string[] {
  const ops: string[] = [];
  let cur = '';
  let i = 0;
  let quote = '';
  let depth = 0;
  while (i < segment.length) {
    const ch = segment[i];
    if (quote) {
      cur += ch;
      if (ch === '\\') {
        cur += segment[i + 1] ?? '';
        i += 2;
        continue;
      }
      if (ch === quote) quote = '';
      i++;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      cur += ch;
      i++;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      depth++;
      cur += ch;
      i++;
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      depth = Math.max(0, depth - 1);
      cur += ch;
      i++;
      continue;
    }
    if (ch === '<' && /^<js>/i.test(segment.slice(i))) {
      const end = segment.toLowerCase().indexOf('</js>', i + 4);
      const block = end >= 0 ? segment.slice(i, end + 5) : segment.slice(i);
      cur += block;
      i += block.length;
      continue;
    }
    if (ch === '@' && /^@js:/i.test(segment.slice(i))) {
      if (cur.trim()) ops.push(cur);
      ops.push(segment.slice(i + 1));
      cur = '';
      i = segment.length;
      continue;
    }
    if (ch === '@' && depth === 0) {
      if (cur.trim()) ops.push(cur);
      cur = '';
      i++;
      continue;
    }
    cur += ch;
    i++;
  }
  if (cur.trim()) ops.push(cur);
  return ops.map(s => s.trim()).filter(Boolean);
}

function splitRegexTail(stage: string): {
  base: string;
  regex?: string;
  replacement?: string;
} {
  let quote = '';
  let depth = 0;
  for (let i = 0; i < stage.length; i++) {
    const ch = stage[i];
    if (quote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      depth++;
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (ch === '<' && /^<js>/i.test(stage.slice(i))) return {base: stage};
    if (ch === '@' && /^@js:/i.test(stage.slice(i))) return {base: stage};
    if (depth === 0 && ch === '#' && stage[i + 1] === '#') {
      const base = stage.slice(0, i);
      const tail = stage.slice(i + 2);
      const parts = tail.split('##');
      return {
        base,
        regex: parts[0],
        replacement: parts.length > 1 ? parts.slice(1).join('##') : undefined,
      };
    }
  }
  return {base: stage};
}

/* ============================== JSONPath ============================== */

function getJsonProp(v: unknown, key: string): unknown {
  if (v === null || v === undefined) return undefined;
  if (Array.isArray(v)) {
    if (/^-?\d+$/.test(key)) {
      const idx = parseInt(key, 10);
      return v[idx < 0 ? v.length + idx : idx];
    }
    return undefined;
  }
  if (typeof v === 'object') {
    return (v as Record<string, unknown>)[key];
  }
  return undefined;
}

function collectRecursive(node: unknown, key: string, out: unknown[]): void {
  if (node === null || node === undefined) return;
  if (Array.isArray(node)) {
    for (const item of node) collectRecursive(item, key, out);
    return;
  }
  if (typeof node === 'object') {
    const obj = node as Record<string, unknown>;
    if (key === '*') {
      for (const val of Object.values(obj)) out.push(val);
    } else if (Object.prototype.hasOwnProperty.call(obj, key)) {
      out.push(obj[key]);
    }
    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') collectRecursive(val, key, out);
    }
  }
}

function findMatchingBracket(p: string, start: number): number {
  let depth = 0;
  let quote = '';
  for (let i = start; i < p.length; i++) {
    const ch = p[i];
    if (quote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

interface JsonFilter {
  field: string;
  op: '==' | '!=' | '=~';
  value: string;
}

function parseJsonFilter(expr: string): JsonFilter | null {
  const m = /^\(\s*@\.([\w$.-]+)\s*(==|!=|=~)\s*(['"])(.*?)\3\s*\)$/.exec(
    expr.trim(),
  );
  if (!m) return null;
  return {field: m[1], op: m[2] as JsonFilter['op'], value: m[4]};
}

function matchJsonFilter(item: unknown, filter: JsonFilter): boolean {
  let v: unknown = item;
  for (const part of filter.field.split('.')) {
    v = getJsonProp(v, part);
  }
  const actual = v === undefined || v === null ? '' : String(v);
  if (filter.op === '==') return actual === filter.value;
  if (filter.op === '!=') return actual !== filter.value;
  try {
    return new RegExp(filter.value).test(actual);
  } catch {
    return false;
  }
}

function flattenWildcard(values: unknown[]): unknown[] {
  const out: unknown[] = [];
  for (const v of values) {
    if (Array.isArray(v)) {
      out.push(...v);
    } else if (isRecord(v)) {
      out.push(...Object.values(v));
    }
  }
  return out;
}

/** 简化 JSONPath：$.a.b[0].c / $..key / [*] / [?(@.x == 'y')] / [a:b] */
export function jsonPathQuery(data: unknown, rawPath: string): unknown[] {
  let p = String(rawPath || '').trim();
  p = p.replace(/^@json:/i, '').trim();
  if (!p) return [];
  if (!p.startsWith('$')) {
    if (p.startsWith('.')) p = `$${p}`;
    else return [];
  }
  let current: unknown[] = [data];
  let i = 1;
  const len = p.length;
  while (i < len) {
    while (i < len && /\s/.test(p[i])) i++;
    if (i >= len) break;
    const ch = p[i];
    if (ch === '.') {
      if (p[i + 1] === '.') {
        i += 2;
        if (i >= len) break;
        if (p[i] === '[') continue;
        let key = '';
        if (p[i] === '*') {
          key = '*';
          i++;
        } else {
          while (i < len && p[i] !== '.' && p[i] !== '[') {
            key += p[i];
            i++;
          }
        }
        key = key.trim();
        if (!key) continue;
        const found: unknown[] = [];
        for (const node of current) collectRecursive(node, key, found);
        current = found;
        continue;
      }
      i++;
      if (i >= len) break;
      if (p[i] === '[') continue;
      if (p[i] === '*') {
        i++;
        current = flattenWildcard(current);
        continue;
      }
      let key = '';
      while (i < len && p[i] !== '.' && p[i] !== '[') {
        key += p[i];
        i++;
      }
      key = key.trim();
      if (!key) continue;
      current = current
        .map(v => getJsonProp(v, key))
        .filter(v => v !== undefined);
    } else if (ch === '[') {
      const end = findMatchingBracket(p, i);
      if (end < 0) break;
      const expr = p.slice(i + 1, end).trim();
      i = end + 1;
      if (expr === '*') {
        current = flattenWildcard(current);
      } else if (expr.startsWith('?')) {
        const filter = parseJsonFilter(expr.slice(1));
        if (!filter) {
          current = [];
          continue;
        }
        const next: unknown[] = [];
        for (const v of current) {
          if (Array.isArray(v)) {
            for (const item of v) {
              if (matchJsonFilter(item, filter)) next.push(item);
            }
          } else if (matchJsonFilter(v, filter)) {
            next.push(v);
          }
        }
        current = next;
      } else if (/^-?\d+$/.test(expr)) {
        const idx = parseInt(expr, 10);
        current = current
          .map(v =>
            Array.isArray(v)
              ? v[idx < 0 ? v.length + idx : idx]
              : getJsonProp(v, expr),
          )
          .filter(v => v !== undefined);
      } else if (/^-?\d*:-?\d*$/.test(expr)) {
        const m = /^(-?\d*):(-?\d*)$/.exec(expr) as RegExpExecArray;
        const start = m[1] ? parseInt(m[1], 10) : undefined;
        const endIdx = m[2] ? parseInt(m[2], 10) : undefined;
        current = current.flatMap(v => (Array.isArray(v) ? v.slice(start, endIdx) : []));
      } else {
        const key = expr.replace(/^['"]|['"]$/g, '');
        current = current
          .map(v => getJsonProp(v, key))
          .filter(v => v !== undefined);
      }
    } else if (ch === '*') {
      i++;
      current = flattenWildcard(current);
    } else {
      let key = '';
      while (i < len && p[i] !== '.' && p[i] !== '[') {
        key += p[i];
        i++;
      }
      key = key.trim();
      if (!key) {
        i++;
        continue;
      }
      current = current
        .map(v => getJsonProp(v, key))
        .filter(v => v !== undefined);
    }
  }
  return current;
}

function jsonPathToState(data: unknown, path: string): EvalState {
  const vals = jsonPathQuery(data, path);
  if (vals.length === 0) return {kind: 'json', json: undefined};
  return {kind: 'json', json: vals.length === 1 ? vals[0] : vals};
}

/* ============================== 模板 {{...}} ============================== */

function templateValueToString(v: unknown): string {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) {
    return v
      .map(item =>
        item === undefined || item === null
          ? ''
          : typeof item === 'object'
            ? JSON.stringify(item)
            : String(item),
      )
      .filter(Boolean)
      .join('\n');
  }
  return JSON.stringify(v);
}

function encodeKeyValue(v: string, opts: {encodeKey?: boolean; gbkKey?: boolean}): string {
  if (!opts.encodeKey) return v;
  return opts.gbkKey ? encodeGbkPercent(v) : encodeURIComponent(v);
}

function resolveTemplateExpr(
  innerRaw: string,
  ctx: EvalContext,
  prev: EvalState | undefined,
  opts: {encodeKey?: boolean; gbkKey?: boolean},
): string {
  const inner = innerRaw.trim();
  if (!inner) return '';
  if (inner === 'key' || inner === 'searchKey') {
    const v = ctx.vars.key ?? ctx.vars.searchKey ?? '';
    return encodeKeyValue(v, opts);
  }
  if (inner === 'page') return ctx.vars.page ?? '1';
  if (inner === 'result') {
    return prev ? stateToString(prev, ctx) : '';
  }
  if (inner.startsWith('$')) {
    const source =
      prev && prev.kind === 'json' ? prev.json : ctx.json !== undefined ? ctx.json : undefined;
    const vals = jsonPathQuery(source, inner);
    return templateValueToString(vals.length <= 1 ? vals[0] : vals);
  }
  if (inner.startsWith('chapter.') || inner.startsWith('book.')) {
    const parts = inner.split('.');
    const dict = parts[0] === 'chapter' ? ctx.chapter : ctx.bookVars;
    const key = parts.slice(1).join('.');
    if (dict && dict[key] !== undefined) return dict[key];
  }
  if (inner.indexOf('@') >= 0 || /^(class|tag|id|text)\./.test(inner)) {
    try {
      return evalRuleString(inner, ctx);
    } catch {
      return '';
    }
  }
  if (/^[A-Za-z_]\w*$/.test(inner)) {
    const v = ctx.vars[inner];
    if (v !== undefined) return encodeKeyValue(v, opts);
    const ch = ctx.chapter?.[inner];
    if (ch !== undefined) return ch;
    const bk = ctx.bookVars?.[inner];
    if (bk !== undefined) return bk;
    return '';
  }
  // 简单表达式（page-1、字符串拼接等）
  if (/^[\w\s+\-*/%().,:?'"[\]]+$/.test(inner)) {
    try {
      const fn = new Function(
        'key',
        'page',
        'result',
        'chapter',
        'book',
        `return (${inner});`,
      );
      const result = stateToJsValue(prev ?? {kind: 'string', text: ''}, ctx);
      const out = fn(
        ctx.vars.key ?? '',
        Number(ctx.vars.page || 1),
        result,
        ctx.chapter ?? {},
        ctx.bookVars ?? {},
      );
      const s = templateValueToString(out);
      return encodeKeyValue(s, opts);
    } catch {
      return '';
    }
  }
  return '';
}

function expandTemplates(
  input: string,
  ctx: EvalContext,
  prev: EvalState | undefined,
  opts: {encodeKey?: boolean; gbkKey?: boolean} = {},
): string {
  if (!input || input.indexOf('{{') < 0) return input;
  return input.replace(/\{\{([^{}]+)\}\}/g, (_m, inner: string) =>
    resolveTemplateExpr(inner, ctx, prev, opts),
  );
}

/* ============================== 正则尾部 ============================== */

function applyRegexRule(
  text: string,
  regex: string,
  replacement: string | undefined,
): string {
  if (!regex) return text;
  try {
    const re = new RegExp(regex, 'g');
    return text.replace(re, replacement ?? '');
  } catch {
    // Java 特有正则语法（如 (?s) / 占有量词）在 JS 中不支持：原样返回
    return text;
  }
}

function parseRegexParts(raw: string): {regex: string; replacement?: string} {
  let s = String(raw || '').trim();
  if (s.startsWith('##')) s = s.slice(2);
  const parts = s.split('##');
  return {
    regex: parts[0],
    replacement: parts.length > 1 ? parts.slice(1).join('##') : undefined,
  };
}

/* ============================== DOM 提取工具 ============================== */

function collectTextNodes(node: unknown, out: string[]): void {
  if (!node || typeof node !== 'object') return;
  const n = node as {
    type?: string;
    data?: string;
    name?: string;
    children?: unknown[];
  };
  if (n.type === 'text') {
    out.push(n.data ?? '');
    return;
  }
  if (n.type === 'tag' || n.type === 'script' || n.type === 'style') {
    const name = (n.name || '').toLowerCase();
    if (name === 'script' || name === 'style') return;
    if (name === 'br') {
      out.push('\n');
      return;
    }
    const block =
      name === 'p' ||
      name === 'div' ||
      name === 'li' ||
      name === 'tr' ||
      name === 'h1' ||
      name === 'h2' ||
      name === 'h3' ||
      name === 'h4' ||
      name === 'h5' ||
      name === 'h6' ||
      name === 'section' ||
      name === 'article' ||
      name === 'dd' ||
      name === 'dt' ||
      name === 'blockquote';
    if (block) out.push('\n');
    if (Array.isArray(n.children)) {
      for (const child of n.children) collectTextNodes(child, out);
    }
    if (block) out.push('\n');
    return;
  }
  if (Array.isArray(n.children)) {
    for (const child of n.children) collectTextNodes(child, out);
  }
}

function nodeText(node: cheerio.AnyNode): string {
  const out: string[] = [];
  collectTextNodes(node, out);
  return out.join('').replace(/\u00a0/g, ' ');
}

function nodeOwnText(node: cheerio.AnyNode): string {
  const n = node as {children?: unknown[]};
  const out: string[] = [];
  if (Array.isArray(n.children)) {
    for (const child of n.children) {
      const c = child as {type?: string; data?: string};
      if (c.type === 'text') out.push(c.data ?? '');
      else if (c.type === 'tag' && (c as {name?: string}).name === 'br') out.push('\n');
    }
  }
  return out.join('').replace(/\u00a0/g, ' ');
}

function extractFromElements(
  ctx: EvalContext,
  elements: cheerio.AnyNode[],
  op: string,
): string {
  const lower = op.toLowerCase();
  const vals: string[] = [];
  for (const node of elements) {
    if (node.type !== 'tag' && node.type !== 'script' && node.type !== 'style') {
      if (lower === 'text' || lower === 'textnodes') {
        vals.push(nodeText(node));
      }
      continue;
    }
    const el = node as cheerio.Element;
    let v = '';
    if (lower === 'text') {
      v = nodeText(el);
    } else if (lower === 'textnodes') {
      v = nodeText(el);
    } else if (lower === 'owntext') {
      v = nodeOwnText(el);
    } else if (lower === 'html') {
      try {
        v = ctx.$(el).html() ?? '';
      } catch {
        v = '';
      }
    } else if (lower === 'all') {
      try {
        v = ctx.$.html(el) ?? '';
      } catch {
        v = '';
      }
    } else {
      const attrName = op === 'text' ? 'text' : op;
      const attr = (el as unknown as {attribs?: Record<string, string>}).attribs?.[
        attrName
      ];
      if (attr !== undefined) v = attr;
    }
    if (v !== '') vals.push(v);
  }
  return vals.join('\n');
}

function isHtmlTag(token: string): boolean {
  const t = token.toLowerCase();
  return /^(a|abbr|article|aside|audio|b|blockquote|body|br|button|canvas|center|code|dd|div|dl|dt|em|figcaption|figure|font|footer|form|h1|h2|h3|h4|h5|h6|head|header|hr|html|i|iframe|img|input|label|li|link|main|meta|nav|ol|option|p|path|pre|script|section|select|small|source|span|strong|style|sub|sup|svg|table|tbody|td|textarea|tfoot|th|thead|title|tr|u|ul|video)$/.test(
    t,
  );
}

function escapeCssIdent(v: string): string {
  return v.replace(/([^a-zA-Z0-9_-])/g, '\\$1');
}

interface IndexSpec {
  include?: number[] | {start: number; end: number};
  exclude?: number[];
}

function extractIndexSpec(raw: string): {base: string; spec: IndexSpec} {
  let s = raw.trim();
  const spec: IndexSpec = {};
  // 排除：!0:1:2
  const ex = /!([\d:]+)$/.exec(s);
  if (ex) {
    spec.exclude = ex[1]
      .split(':')
      .map(x => parseInt(x, 10))
      .filter(n => Number.isFinite(n));
    s = s.slice(0, ex.index).trim();
  }
  // 索引：.0 / .-1 / .0:3
  const idx = /\.(-?\d+)(?::(\d+))?$/.exec(s);
  if (idx && idx.index > 0) {
    if (idx[2] !== undefined) {
      spec.include = {start: parseInt(idx[1], 10), end: parseInt(idx[2], 10)};
    } else {
      spec.include = [parseInt(idx[1], 10)];
    }
    s = s.slice(0, idx.index).trim();
  }
  return {base: s, spec};
}

function applyIndexSpec<T>(list: T[], spec: IndexSpec): T[] {
  let out = list;
  if (spec.exclude && spec.exclude.length > 0) {
    const set = new Set(spec.exclude);
    out = out.filter((_, i) => !set.has(i));
  }
  if (spec.include !== undefined) {
    if (Array.isArray(spec.include)) {
      const picked: T[] = [];
      for (const i of spec.include) {
        const item = i < 0 ? out[out.length + i] : out[i];
        if (item !== undefined) picked.push(item);
      }
      out = picked;
    } else {
      const {start, end} = spec.include;
      out = out.slice(start < 0 ? 0 : start, end + 1);
    }
  }
  return out;
}

function normalizeCssSelector(sel: string): string {
  let s = sel.trim();
  // [property=og:novel:author] -> [property="og:novel:author"]
  s = s.replace(
    /\[([\w:-]+)\s*=\s*([^\]"'\s][^\]]*?)\s*\]/g,
    (_m, key: string, val: string) => {
      const v = String(val).trim();
      if (/^[#.\w-]+$/.test(v)) return `[${key}=${v}]`;
      return `[${key}="${v.replace(/"/g, '\\"')}"]`;
    },
  );
  return s;
}

function dedupeNodes(nodes: cheerio.AnyNode[]): cheerio.AnyNode[] {
  const seen = new Set<cheerio.AnyNode>();
  const out: cheerio.AnyNode[] = [];
  for (const n of nodes) {
    if (!seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  }
  return out;
}

function selectCss(
  ctx: EvalContext,
  nodes: cheerio.AnyNode[],
  cssRaw: string,
): cheerio.AnyNode[] {
  const css = normalizeCssSelector(cssRaw).trim();
  if (!css) return [];
  const eq = /:eq\((\d+)\)/.exec(css);
  const selector = eq ? css.replace(/:eq\(\d+\)/g, '') : css;
  let result: cheerio.AnyNode[] = [];
  const $ = ctx.$;
  const isRoot = nodes.length === 1 && (nodes[0] as {type?: string}).type === 'root';
  try {
    if (isRoot) {
      result = $(selector).toArray();
    } else {
      for (const node of nodes) {
        if ((node as {type?: string}).type === 'root') {
          result.push(...$(selector).toArray());
        } else {
          try {
            // 当前节点自身匹配时也纳入（如 chapterList 已定位到 <a>，章节名规则仍是 tag.a@text）
            if ($(node as cheerio.Element).is(selector)) {
              result.push(node);
            }
            result.push(...$(node as cheerio.Element).find(selector).toArray());
          } catch {
            // 单节点选择失败忽略
          }
        }
      }
    }
  } catch {
    return [];
  }
  result = dedupeNodes(result);
  if (eq) {
    const idx = parseInt(eq[1], 10);
    result = result[idx] ? [result[idx]] : [];
  }
  return result;
}

function selectChildren(
  ctx: EvalContext,
  nodes: cheerio.AnyNode[],
): cheerio.AnyNode[] {
  const out: cheerio.AnyNode[] = [];
  for (const node of nodes) {
    try {
      const children = ctx.$(node as cheerio.Element).children().toArray();
      out.push(...children);
    } catch {
      // ignore
    }
  }
  return dedupeNodes(out);
}

function selectByText(
  ctx: EvalContext,
  nodes: cheerio.AnyNode[],
  needle: string,
): cheerio.AnyNode[] {
  const target = needle.trim();
  if (!target) return [];
  const isRoot = nodes.length === 1 && (nodes[0] as {type?: string}).type === 'root';
  let pool: cheerio.AnyNode[] = [];
  try {
    if (isRoot) {
      pool = ctx.$('*').toArray();
    } else {
      for (const node of nodes) {
        pool.push(...ctx.$(node as cheerio.Element).find('*').toArray());
      }
    }
  } catch {
    return [];
  }
  const exactOwn: cheerio.AnyNode[] = [];
  const partialOwn: cheerio.AnyNode[] = [];
  const fullMatches: Array<{el: cheerio.AnyNode; len: number}> = [];
  for (const el of pool) {
    if ((el as {type?: string}).type !== 'tag') continue;
    const own = nodeOwnText(el).trim();
    if (own === target) {
      exactOwn.push(el);
      continue;
    }
    if (own.includes(target)) {
      partialOwn.push(el);
      continue;
    }
    const full = nodeText(el).trim();
    if (full.includes(target)) {
      fullMatches.push({el, len: full.length});
    }
  }
  let ordered = dedupeNodes([...exactOwn, ...partialOwn]);
  if (ordered.length === 0 && fullMatches.length > 0) {
    // 文本分散在子节点时，取文本最短（最贴近叶子）的匹配元素
    fullMatches.sort((a, b) => a.len - b.len);
    ordered = dedupeNodes(fullMatches.map(m => m.el));
  }
  return ordered;
}

/* ============================== XPath 常用子集 ============================== */

interface XPathResult {
  elements?: cheerio.AnyNode[];
  strings?: string[];
}

function splitTopLevelPipe(xpath: string): string[] {
  const parts: string[] = [];
  let cur = '';
  let quote = '';
  let depth = 0;
  for (let i = 0; i < xpath.length; i++) {
    const ch = xpath[i];
    if (quote) {
      cur += ch;
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '[' || ch === '(') depth++;
    if (ch === ']' || ch === ')') depth = Math.max(0, depth - 1);
    if (ch === '|' && depth === 0) {
      parts.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  return parts.map(s => s.trim()).filter(Boolean);
}

function tokenizeXPathSteps(path: string): Array<{sep: '/' | '//'; step: string}> {
  const tokens: Array<{sep: '/' | '//'; step: string}> = [];
  let i = 0;
  let quote = '';
  let depth = 0;
  let cur = '';
  let pendingSep: '/' | '//' | null = null;
  const flush = (): void => {
    if (pendingSep !== null || cur.trim()) {
      tokens.push({sep: pendingSep ?? '/', step: cur.trim()});
      cur = '';
      pendingSep = null;
    }
  };
  while (i < path.length) {
    const ch = path[i];
    if (quote) {
      cur += ch;
      if (ch === quote) quote = '';
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      i++;
      continue;
    }
    if (ch === '[' || ch === '(') depth++;
    if (ch === ']' || ch === ')') depth = Math.max(0, depth - 1);
    if (ch === '/' && depth === 0) {
      flush();
      if (path[i + 1] === '/') {
        pendingSep = '//';
        i += 2;
      } else {
        pendingSep = '/';
        i += 1;
      }
      continue;
    }
    cur += ch;
    i++;
  }
  if (cur.trim() || pendingSep !== null) flush();
  return tokens;
}

function xpathStepMatch(
  ctx: EvalContext,
  nodes: cheerio.AnyNode[],
  step: string,
  sep: '/' | '//',
  isFirst: boolean,
): {elements?: cheerio.AnyNode[]; strings?: string[]} {
  const s = step.trim();
  if (!s) return {elements: nodes};
  if (s === 'text()') {
    const strings = nodes
      .filter(n => n.type === 'tag' || n.type === 'script' || n.type === 'style')
      .map(n => nodeText(n as cheerio.Element).trim())
      .filter(Boolean);
    return {strings};
  }
  if (s.startsWith('@')) {
    const attr = s.slice(1).trim();
    const strings = nodes
      .map(n => {
        const el = n as cheerio.Element;
        return el.attribs?.[attr] ?? '';
      })
      .filter(Boolean);
    return {strings};
  }
  let tag = s;
  let pred = '';
  const lb = s.indexOf('[');
  if (lb >= 0) {
    tag = s.slice(0, lb).trim();
    const rb = s.lastIndexOf(']');
    pred = s.slice(lb + 1, rb > lb ? rb : undefined).trim();
  }
  let selector = tag === '*' || !tag ? '*' : tag;
  let textEquals: string | null = null;
  let attrEq: {name: string; value: string} | null = null;
  let attrContains: {name: string; value: string} | null = null;
  let numIndex: number | null = null;
  if (pred) {
    const num = /^(\d+)$/.exec(pred);
    if (num) {
      numIndex = parseInt(num[1], 10);
    } else {
      const te = /^text\(\)\s*=\s*['"](.*?)['"]$/.exec(pred);
      const ae = /^@([\w:-]+)\s*=\s*['"](.*?)['"]$/.exec(pred);
      const ac = /^@([\w:-]+)\s*,\s*['"](.*?)['"]$/.exec(pred);
      if (te) {
        textEquals = te[1];
      } else if (ae) {
        attrEq = {name: ae[1], value: ae[2]};
      } else if (ac) {
        attrContains = {name: ac[1], value: ac[2]};
      } else {
        return {elements: []};
      }
    }
  }
  let matched: cheerio.AnyNode[] = [];
  const $ = ctx.$;
  try {
    if (isFirst) {
      const root = nodes.length === 0 || (nodes[0] as {type?: string}).type === 'root';
      if (root) {
        matched = $(selector).toArray();
      } else {
        for (const node of nodes) {
          matched.push(...$(node as cheerio.Element).find(selector).toArray());
        }
      }
    } else {
      for (const node of nodes) {
        try {
          const found =
            sep === '//'
              ? $(node as cheerio.Element).find(selector).toArray()
              : $(node as cheerio.Element).children(selector).toArray();
          matched.push(...found);
        } catch {
          // ignore
        }
      }
    }
  } catch {
    return {elements: []};
  }
  matched = dedupeNodes(matched);
  if (attrEq) {
    matched = matched.filter(el => {
      const a = (el as cheerio.Element).attribs?.[attrEq.name] ?? '';
      if (attrEq.name === 'class') {
        const wanted = attrEq.value.split(/\s+/).filter(Boolean);
        const have = a.split(/\s+/);
        return wanted.every(w => have.includes(w));
      }
      return a === attrEq.value;
    });
  }
  if (attrContains) {
    matched = matched.filter(el => {
      const a = (el as cheerio.Element).attribs?.[attrContains.name] ?? '';
      return a.includes(attrContains.value);
    });
  }
  if (textEquals !== null) {
    const target = textEquals;
    matched = matched.filter(el => nodeText(el).trim() === target);
  }
  if (numIndex !== null) {
    const one = matched[numIndex - 1];
    matched = one ? [one] : [];
  }
  return {elements: matched};
}

function evalXPath(
  xpathRaw: string,
  ctx: EvalContext,
  seedNodes?: cheerio.AnyNode[],
): XPathResult {
  stats.xpathEvaluated++;
  const xpath = xpathRaw.replace(/^@?xpath:/i, '').trim();
  if (!xpath) return {elements: []};
  if (/[^\x00-\x7f]/.test(xpath.replace(/['"][^'"]*['"]/g, ''))) {
    // 形如 "//删掉这行字" 的占位 XPath，直接忽略
    stats.xpathUnsupported++;
    return {elements: []};
  }
  const branches = splitTopLevelPipe(xpath);
  const outElements: cheerio.AnyNode[] = [];
  const outStrings: string[] = [];
  for (const branch of branches) {
    let branchPath = branch;
    let following = '';
    const fsIdx = branch.indexOf('/following-sibling::');
    if (fsIdx >= 0) {
      branchPath = branch.slice(0, fsIdx);
      following = branch.slice(fsIdx + '/following-sibling::'.length);
    }
    let nodes: cheerio.AnyNode[] = seedNodes && seedNodes.length > 0 ? seedNodes : [];
    let strings: string[] | undefined;
    const steps = tokenizeXPathSteps(branchPath);
    for (let si = 0; si < steps.length; si++) {
      const tok = steps[si];
      if (!tok.step) continue;
      const res = xpathStepMatch(ctx, nodes, tok.step, tok.sep, si === 0);
      if (res.strings) {
        strings = res.strings;
        nodes = [];
        break;
      }
      nodes = res.elements ?? [];
    }
    if (following) {
      const fSteps = tokenizeXPathSteps(following);
      const siblings: cheerio.AnyNode[] = [];
      for (const node of nodes) {
        try {
          const next = ctx.$(node as cheerio.Element).nextAll().toArray();
          const firstTag = fSteps[0]?.step.replace(/\[.*$/, '').trim();
          const filtered =
            firstTag && firstTag !== '*'
              ? next.filter(n => (n as {name?: string}).name === firstTag)
              : next;
          siblings.push(...filtered);
        } catch {
          // ignore
        }
      }
      nodes = dedupeNodes(siblings);
      for (let fi = 1; fi < fSteps.length; fi++) {
        const tok = fSteps[fi];
        if (!tok.step) continue;
        const res = xpathStepMatch(ctx, nodes, tok.step, tok.sep, false);
        if (res.strings) {
          strings = res.strings;
          nodes = [];
          break;
        }
        nodes = res.elements ?? [];
      }
    }
    if (strings) outStrings.push(...strings);
    else outElements.push(...nodes);
  }
  if (outElements.length > 0) return {elements: dedupeNodes(outElements)};
  return {strings: outStrings};
}

/* ============================== JS 执行 ============================== */

function base64Decode(input: string): string {
  try {
    const g = typeof globalThis !== 'undefined' ? (globalThis as Record<string, unknown>) : {};
    const atobFn = g.atob as ((s: string) => string) | undefined;
    if (typeof atobFn === 'function') {
      const bin = atobFn(input);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return decodeUtf8(bytes);
    }
  } catch {
    // ignore
  }
  return '';
}

function base64Encode(input: string): string {
  try {
    const g = typeof globalThis !== 'undefined' ? (globalThis as Record<string, unknown>) : {};
    const btoaFn = g.btoa as ((s: string) => string) | undefined;
    if (typeof btoaFn === 'function') {
      const bytes = utf8Encode(input);
      let bin = '';
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      return btoaFn(bin);
    }
  } catch {
    // ignore
  }
  return '';
}

function createJavaBridge(ctx: EvalContext): Record<string, unknown> {
  const store = new Map<string, string>();
  return {
    get(key: string): string {
      const k = String(key);
      if (ctx.vars[k] !== undefined) return ctx.vars[k];
      if (store.has(k)) return store.get(k) as string;
      return '';
    },
    put(key: string, value: unknown): void {
      store.set(String(key), String(value ?? ''));
    },
    log(): void {
      // no-op
    },
    getString(rule: string): string {
      try {
        return evalRuleString(String(rule ?? ''), ctx);
      } catch {
        return '';
      }
    },
    getElements(rule: string): {toArray: () => Array<Record<string, unknown>>} {
      let list: cheerio.AnyNode[] = [];
      try {
        const st = evalRuleToState(String(rule ?? ''), ctx, undefined);
        if (st.kind === 'elements') list = st.elements;
      } catch {
        list = [];
      }
      const wrapped = list.map(el => ({
        text: () => nodeText(el),
        html: () => {
          try {
            return ctx.$(el as cheerio.Element).html() ?? '';
          } catch {
            return '';
          }
        },
        attr: (name: string) =>
          (el as cheerio.Element).attribs?.[String(name)] ?? '',
      }));
      return {toArray: () => wrapped};
    },
    ajax(): never {
      throw new Error('java.ajax 同步网络请求不受支持');
    },
    base64Decode,
    base64Encode,
    encodeURI: (s: unknown) => encodeURIComponent(String(s ?? '')),
    timeFormat: () => String(Date.now()),
  };
}

function runJs(
  code: string,
  state: EvalState,
  ctx: EvalContext,
): EvalState {
  stats.jsEvaluated++;
  const resultValue = stateToJsValue(state, ctx);
  const java = createJavaBridge(ctx);
  const source = ctx.source;
  const key = ctx.vars.key ?? '';
  const page = Number(ctx.vars.page || 1);
  const book = ctx.bookVars ?? {};
  const chapter = ctx.chapter ?? {};
  const baseUrl = ctx.baseUrl;
  const src = ctx.html;
  const cookie = {};
  try {
    // 用直接 eval 取最后一个表达式语句的值（Legado 脚本习惯不写 return）
    const evaluator = new Function(
      'result',
      'baseUrl',
      'src',
      'java',
      'cookie',
      'source',
      'key',
      'page',
      'book',
      'chapter',
      '__code__',
      'return eval(__code__);',
    );
    const out = evaluator(
      resultValue,
      baseUrl,
      src,
      java,
      cookie,
      source,
      key,
      page,
      book,
      chapter,
      code,
    );
    return jsToState(out);
  } catch {
    try {
      const fn = new Function(
        'result',
        'baseUrl',
        'src',
        'java',
        'cookie',
        'source',
        'key',
        'page',
        'book',
        'chapter',
        code,
      );
      const out = fn(
        resultValue,
        baseUrl,
        src,
        java,
        cookie,
        source,
        key,
        page,
        book,
        chapter,
      );
      return jsToState(out);
    } catch {
      stats.jsFailed++;
      return {kind: 'string', text: ''};
    }
  }
}

function jsToState(out: unknown): EvalState {
  if (out === undefined || out === null) return {kind: 'string', text: ''};
  if (typeof out === 'string') return {kind: 'string', text: out};
  if (typeof out === 'number' || typeof out === 'boolean') {
    return {kind: 'string', text: String(out)};
  }
  if (Array.isArray(out)) {
    // JS 返回字符串数组（如章节列表/搜索结果）时按列表处理
    return {kind: 'json', json: out};
  }
  if (typeof out === 'object') return {kind: 'json', json: out};
  return {kind: 'string', text: String(out)};
}

/* ============================== 规则求值主流程 ============================== */

const ATTR_OPS = new Set([
  'href',
  'src',
  'content',
  'value',
  'title',
  'alt',
  'onclick',
  'poster',
  'datetime',
  'action',
  'rel',
  'name',
  'id',
  'class',
  'style',
]);

function isAttrOp(op: string): boolean {
  const lower = op.toLowerCase();
  return ATTR_OPS.has(lower) || lower.startsWith('data-');
}

function evalSelectorOp(
  opRaw: string,
  state: EvalState,
  ctx: EvalContext,
): EvalState {
  let op = opRaw.trim();
  let leading = '';
  if (op.startsWith('+') || op.startsWith('-')) {
    leading = op[0];
    op = op.slice(1).trim();
  }
  if (!op) return state;
  // 字符串态（例如 JS 返回 HTML）时临时用该 HTML 建立选择上下文
  let workCtx = ctx;
  let nodes: cheerio.AnyNode[];
  if (state.kind === 'string') {
    if (state.text.indexOf('<') < 0) return state;
    const sub = createContext(
      state.text,
      ctx.baseUrl,
      ctx.source,
      ctx.vars,
      ctx.json,
      ctx.chapter,
      ctx.bookVars,
    );
    workCtx = sub;
    nodes = sub.$.root().toArray();
  } else if (state.kind === 'elements') {
    nodes = state.elements;
  } else {
    return state;
  }
  const isRoot = nodes.length === 1 && (nodes[0] as {type?: string}).type === 'root';
  let selected: cheerio.AnyNode[] = [];
  if (/^@?css:/i.test(op)) {
    const css = op.replace(/^@?css:/i, '');
    const {base, spec} = extractIndexSpec(css);
    selected = applyIndexSpec(selectCss(workCtx, nodes, base), spec);
  } else if (/^class\./i.test(op)) {
    const rest = op.slice(6).trim();
    const tokens = rest.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return state;
    const last = tokens[tokens.length - 1];
    const {base: lastBase, spec} = extractIndexSpec(last);
    const head = tokens.slice(0, -1);
    let css = '';
    if (head.length === 0) {
      css = `.${escapeCssIdent(lastBase)}`;
    } else {
      const first = tokens[0];
      const second = tokens[1];
      if (
        head.length > 0 &&
        (/^(tag|class|id|text)\./i.test(second) ||
          /^[.#[]/.test(second) ||
          isHtmlTag(second.replace(/\.\d+(?::\d+)?$/, '')))
      ) {
        const restCss = head
          .slice(1)
          .map(t => tokenToCss(t))
          .concat([tokenToCss(lastBase)])
          .join(' ');
        css = `.${escapeCssIdent(first)} ${restCss}`;
      } else {
        const classes = [...head, lastBase].filter(Boolean).map(escapeCssIdent);
        css = `.${classes.join('.')}`;
      }
    }
    selected = applyIndexSpec(selectCss(workCtx, nodes, css), spec);
  } else if (/^tag\./i.test(op)) {
    const rest = op.slice(4).trim();
    const {base, spec} = extractIndexSpec(rest);
    selected = applyIndexSpec(selectCss(workCtx, nodes, base || '*'), spec);
  } else if (/^id\./i.test(op)) {
    const rest = op.slice(3).trim();
    const {base, spec} = extractIndexSpec(rest);
    selected = applyIndexSpec(selectCss(workCtx, nodes, `#${escapeCssIdent(base)}`), spec);
  } else if (/^text\./i.test(op)) {
    const rest = op.slice(5).trim();
    const {base, spec} = extractIndexSpec(rest);
    selected = applyIndexSpec(selectByText(workCtx, nodes, base), spec);
  } else if (op.toLowerCase() === 'children') {
    selected = selectChildren(workCtx, nodes);
  } else {
    const {base, spec} = extractIndexSpec(op);
    selected = applyIndexSpec(selectCss(workCtx, nodes, base), spec);
  }
  if (leading === '-' && !isRoot && state.kind === 'elements') {
    const exclude = new Set(selected);
    selected = state.elements.filter(n => !exclude.has(n));
  }
  return {kind: 'elements', elements: selected};
}

function tokenToCss(token: string): string {
  const t = token.trim();
  if (/^class\./i.test(t)) return `.${escapeCssIdent(t.slice(6))}`;
  if (/^tag\./i.test(t)) return t.slice(4);
  if (/^id\./i.test(t)) return `#${escapeCssIdent(t.slice(3))}`;
  if (/^text\./i.test(t)) return `:contains(${t.slice(5)})`;
  return t;
}

function evalSimpleOp(opRaw: string, state: EvalState, ctx: EvalContext): EvalState {
  const op = opRaw.trim();
  if (!op) return state;
  const lower = op.toLowerCase();

  // JS 前缀（@ 已在 splitOps 去掉）
  if (lower.startsWith('js:')) {
    return runJs(op.slice(3), state, ctx);
  }
  // 选择器类前缀
  if (/^@?(css|xpath):/i.test(op)) {
    if (/^@?xpath:/i.test(op)) {
      const seed = state.kind === 'elements' ? state.elements : undefined;
      const res = evalXPath(op, ctx, seed);
      if (res.strings) return {kind: 'string', text: res.strings.join('\n')};
      return {kind: 'elements', elements: res.elements ?? []};
    }
    return evalSelectorOp(op, state, ctx);
  }
  // XPath（裸 //）
  if (op.startsWith('//')) {
    const seed = state.kind === 'elements' ? state.elements : undefined;
    const res = evalXPath(op, ctx, seed);
    if (res.strings) return {kind: 'string', text: res.strings.join('\n')};
    return {kind: 'elements', elements: res.elements ?? []};
  }
  // JSON 前缀
  if (lower.startsWith('json:')) {
    const path = op.slice(5).trim();
    let data: unknown;
    if (state.kind === 'json') data = state.json;
    else if (state.kind === 'elements' && isRootState(state)) data = ctx.json;
    else if (state.kind === 'string') {
      try {
        data = JSON.parse(state.text);
      } catch {
        data = ctx.json;
      }
    }
    return jsonPathToState(data, path);
  }
  // JSONPath 裸写
  if (op.startsWith('$')) {
    let data: unknown;
    if (state.kind === 'json') data = state.json;
    else if (state.kind === 'elements' && isRootState(state)) data = ctx.json;
    else if (state.kind === 'string') {
      try {
        data = JSON.parse(state.text);
      } catch {
        data = ctx.json;
      }
    } else {
      data = ctx.json;
    }
    return jsonPathToState(data, op);
  }
  // 纯模板：{{$.x}} / {{@css:id@text}} / {{result}}
  if (/^\{\{[^{}]+\}\}$/.test(op)) {
    const out = expandTemplates(op, ctx, state);
    return {kind: 'string', text: out};
  }
  // 模板型 JSON：{$.a},{$.b}
  if (op.startsWith('{') && op.indexOf('$.') >= 0) {
    const data = state.kind === 'json' ? state.json : ctx.json;
    const out = op.replace(/\{\$[^{}]*\}/g, m => {
      const path = m.slice(1, -1).trim();
      const vals = jsonPathQuery(data, path);
      return templateValueToString(vals.length <= 1 ? vals[0] : vals);
    });
    return {kind: 'string', text: out};
  }
  // 字符串里可能带模板（如 {{result}}）
  if (op.indexOf('{{') >= 0 && !op.startsWith('{')) {
    const expanded = expandTemplates(op, ctx, state);
    if (expanded !== op) {
      return {kind: 'string', text: expanded};
    }
  }

  // 提取类操作
  if (lower === 'text' || lower === 'html' || lower === 'all' || lower === 'textnodes' || lower === 'owntext') {
    if (state.kind === 'elements') {
      return {kind: 'string', text: extractFromElements(ctx, state.elements, op)};
    }
    if (state.kind === 'json') {
      return {kind: 'string', text: stateToString(state, ctx)};
    }
    return state;
  }
  if (lower === 'children') {
    return evalSelectorOp(op, state, ctx);
  }
  if (isAttrOp(op)) {
    if (state.kind === 'elements') {
      return {kind: 'string', text: extractFromElements(ctx, state.elements, op)};
    }
    if (state.kind === 'json' && /^[A-Za-z_]\w*$/.test(op)) {
      return {kind: 'json', json: getJsonProp(state.json, op)};
    }
    return state;
  }
  if (lower.startsWith('put:') || lower.startsWith('get:')) {
    // 变量存取未实现：保持原状态
    return state;
  }

  // JSON 对象属性访问：name / n / u / serialID / bid ...
  if (state.kind === 'json' && /^[A-Za-z_$][\w$]*$/.test(op)) {
    return {kind: 'json', json: getJsonProp(state.json, op)};
  }

  // 选择器
  if (
    /^(@?css:|class\.|tag\.|id\.|text\.)/i.test(op) ||
    /^[.#[]/.test(op) ||
    isHtmlTag(op.replace(/[.!:].*$/, '')) ||
    /[#.>\[]/.test(op) ||
    op.indexOf(' ') >= 0
  ) {
    return evalSelectorOp(op, state, ctx);
  }

  // 未知操作：若元素态尝试当 CSS 标签处理，否则忽略
  if (state.kind === 'elements' && /^[a-zA-Z][\w-]*$/.test(op)) {
    return evalSelectorOp(op, state, ctx);
  }
  return state;
}

function evalOp(opRaw: string, state: EvalState, ctx: EvalContext): EvalState {
  const op = opRaw.trim();
  if (!op) return state;
  // <js> 块可能出现在 op 中间：href<js>...</js>
  const jsMatch = /^(.*?)<js>([\s\S]*?)(?:<\/js>([\s\S]*))?$/i.exec(op);
  if (jsMatch) {
    let st = state;
    const before = (jsMatch[1] || '').trim();
    if (before) st = evalSimpleOp(before, st, ctx);
    const code = jsMatch[2] || '';
    st = runJs(code, st, ctx);
    const after = (jsMatch[3] || '').trim();
    if (after) st = evalOpsChain(after, ctx, st);
    return st;
  }
  return evalSimpleOp(op, state, ctx);
}

function evalOpsChain(
  segment: string,
  ctx: EvalContext,
  prev: EvalState | undefined,
): EvalState {
  const seg = segment.trim();
  if (!seg) return prev ?? rootState(ctx);
  // 模板整段（例如 https://...{{result}} 或 {{$.sound_id||...}}）
  if (seg.indexOf('{{') >= 0 && seg.indexOf('@') < 0 && !/^<js>/i.test(seg)) {
    const expanded = expandTemplates(seg, ctx, prev);
    if (expanded !== seg) {
      return {kind: 'string', text: expanded};
    }
  }
  let state = prev ?? rootState(ctx);
  const ops = splitOps(seg);
  for (const op of ops) {
    state = evalOp(op, state, ctx);
  }
  return state;
}

function evalAnd(segment: string, ctx: EvalContext, prev: EvalState | undefined): EvalState {
  const parts = splitLogical(segment, '&&');
  if (parts.length <= 1) return evalOpsChain(segment, ctx, prev);
  const results = parts.map(p => evalOpsChain(p, ctx, prev));
  if (results.every(r => r.kind === 'elements')) {
    const merged: cheerio.AnyNode[] = [];
    for (const r of results) {
      if (r.kind === 'elements') merged.push(...r.elements);
    }
    return {kind: 'elements', elements: dedupeNodes(merged)};
  }
  if (results.every(r => r.kind === 'json' && Array.isArray(r.json))) {
    const merged: unknown[] = [];
    for (const r of results) {
      if (r.kind === 'json' && Array.isArray(r.json)) merged.push(...r.json);
    }
    return {kind: 'json', json: merged};
  }
  const texts = results.map(r => stateToString(r, ctx)).filter(t => t.trim() !== '');
  return {kind: 'string', text: texts.join('\n')};
}

function evalLogic(rule: string, ctx: EvalContext, prev: EvalState | undefined): EvalState {
  const alts = splitLogical(rule, '||');
  if (alts.length === 0) return {kind: 'string', text: ''};
  let last: EvalState = {kind: 'string', text: ''};
  for (const alt of alts) {
    const st = evalAnd(alt, ctx, prev);
    if (!isEmptyState(st)) return st;
    last = st;
  }
  return last;
}

function evalStage(stageRaw: string, ctx: EvalContext, prev: EvalState | undefined): EvalState {
  let stage = stageRaw.trim();
  if (!stage) return prev ?? rootState(ctx);
  // 整段 JS：不展开模板、不切正则
  if (/^<js>/i.test(stage)) {
    const m = /^<js>([\s\S]*?)(?:<\/js>([\s\S]*))?$/i.exec(stage);
    if (m) {
      let st = runJs(m[1] || '', prev ?? rootState(ctx), ctx);
      const after = (m[2] || '').trim();
      if (after) st = evalOpsChain(after, ctx, st);
      return st;
    }
  }
  // 模板展开（URL / {{$.x}} 等）
  if (stage.indexOf('{{') >= 0 && !/^@?js:/i.test(stage)) {
    const original = stage;
    const expanded = expandTemplates(stage, ctx, prev);
    const isPureTemplate =
      expanded !== original &&
      original.indexOf('@') < 0 &&
      original.indexOf('##') < 0 &&
      !/^(class\.|tag\.|id\.|text\.|[.#]|\/\/|<js>)/i.test(original);
    if (isPureTemplate) {
      return {kind: 'string', text: expanded};
    }
    stage = expanded;
  }
  const {base, regex, replacement} = splitRegexTail(stage);
  const baseRule = base.trim();
  let state: EvalState;
  if (baseRule) {
    state = evalLogic(baseRule, ctx, prev);
  } else {
    state = prev ?? rootState(ctx);
  }
  if (regex !== undefined) {
    const text = stateToString(state, ctx);
    state = {kind: 'string', text: applyRegexRule(text, regex, replacement)};
  }
  return state;
}

function evalRuleToState(
  ruleRaw: string,
  ctx: EvalContext,
  seed: EvalState | undefined,
): EvalState {
  const rule = String(ruleRaw ?? '').trim();
  if (!rule) return seed ?? {kind: 'string', text: ''};
  const stages = splitStages(rule);
  if (stages.length === 0) return seed ?? {kind: 'string', text: ''};
  let state: EvalState | undefined = seed;
  for (const stage of stages) {
    state = evalStage(stage, ctx, state);
  }
  return state ?? {kind: 'string', text: ''};
}

/** 求值字符串规则（用于字段 / 正文） */
export function evalRuleString(
  rule: string,
  ctx: EvalContext,
  seed?: EvalState,
): string {
  return stateToString(evalRuleToState(rule, ctx, seed), ctx);
}

/** 求值列表规则（bookList / chapterList），返回 Element[] 或 JSON 数组元素 */
export function evalRuleList(rule: string, ctx: EvalContext): unknown[] {
  const state = evalRuleToState(rule, ctx, undefined);
  if (state.kind === 'elements') return state.elements;
  if (state.kind === 'json') {
    const v = state.json;
    if (v === undefined || v === null) return [];
    if (Array.isArray(v)) return v;
    return [v];
  }
  const text = state.text.trim();
  return text ? [text] : [];
}

/* ============================== 书源操作 ============================== */

function tryParseJson(text: string): unknown | undefined {
  const t = String(text || '').trim();
  if (!t) return undefined;
  const first = t[0];
  if (first !== '{' && first !== '[') return undefined;
  try {
    return JSON.parse(t);
  } catch {
    return undefined;
  }
}

interface PageData {
  text: string;
  finalUrl: string;
  ctx: EvalContext;
  json?: unknown;
}

async function fetchSourcePage(
  source: LegadoSource,
  url: string,
  opts: {
    timeoutMs?: number;
    charset?: string;
    method?: string;
    body?: string;
    headers?: Record<string, string>;
  } = {},
): Promise<PageData> {
  const headers = {...parseSourceHeaders(source), ...(opts.headers ?? {})};
  const res = await httpGet(url, {
    method: opts.method,
    body: opts.body,
    headers,
    timeoutMs: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    charset: opts.charset || source.charset,
    referer: encodeUrlUnicode(sanitizeBaseUrl(source.bookSourceUrl)),
  });
  const finalUrl = res.finalUrl || url;
  const json = tryParseJson(res.text);
  const ctx = createContext(res.text, finalUrl, source, {}, json);
  return {text: res.text, finalUrl, ctx, json};
}

export interface SearchRequestOptions {
  url: string;
  method: string;
  body?: string;
  headers: Record<string, string>;
  charset?: string;
}

/** 根据书源 searchUrl 构造搜索请求（处理 {{key}}/{{page}}、相对路径、,{...} 选项、POST body） */
export function buildSearchRequest(
  source: LegadoSource,
  keyword: string,
  page = 1,
): SearchRequestOptions {
  const raw = String(source.searchUrl ?? '').trim();
  if (!raw) throw new BookEngineError('RULE', '书源缺少 searchUrl');
  const {url: rawUrl, options} = splitUrlOptions(raw);
  const charset =
    typeof options.charset === 'string' ? options.charset : source.charset;
  const gbkKey = normalizeCharset(charset) === 'gbk';
  const vars: Record<string, string> = {
    key: keyword,
    searchKey: keyword,
    page: String(page),
  };
  const baseCtx = createContext('', sanitizeBaseUrl(source.bookSourceUrl), source, vars);
  const urlPart = expandTemplates(rawUrl, baseCtx, undefined, {
    encodeKey: true,
    gbkKey,
  });
  const method = String(options.method ?? 'GET').toUpperCase();
  let body: string | undefined;
  if (options.body !== undefined && options.body !== null) {
    if (typeof options.body === 'string') {
      body = expandTemplates(options.body, baseCtx, undefined, {encodeKey: false});
    } else {
      body = JSON.stringify(options.body);
    }
  }
  const headers: Record<string, string> = {...parseSourceHeaders(source)};
  if (isRecord(options.headers)) {
    for (const [k, v] of Object.entries(options.headers)) {
      if (v !== undefined && v !== null) headers[k] = String(v);
    }
  }
  if (method === 'POST' && body !== undefined) {
    const hasContentType = Object.keys(headers).some(
      k => k.toLowerCase() === 'content-type',
    );
    if (!hasContentType) {
      headers['Content-Type'] = /^\s*[{[]/.test(body)
        ? 'application/json'
        : 'application/x-www-form-urlencoded';
    }
  }
  const resolved = encodeUrlUnicode(
    resolveUrl(sanitizeBaseUrl(source.bookSourceUrl), urlPart),
  );
  const out: SearchRequestOptions = {url: resolved, method, headers};
  if (body !== undefined) out.body = body;
  if (charset) out.charset = charset;
  return out;
}

function evalFieldOnItem(
  rule: string,
  item: unknown,
  ctx: EvalContext,
): string {
  if (!rule) return '';
  const seed: EvalState = isElementNode(item)
    ? {kind: 'elements', elements: [item]}
    : {kind: 'json', json: item};
  return cleanField(evalRuleString(rule, ctx, seed));
}

function evalFieldOnItemRaw(
  rule: string,
  item: unknown,
  ctx: EvalContext,
): string {
  if (!rule) return '';
  const seed: EvalState = isElementNode(item)
    ? {kind: 'elements', elements: [item]}
    : {kind: 'json', json: item};
  return evalRuleString(rule, ctx, seed).trim();
}

function evalPageField(rule: string, ctx: EvalContext): string {
  if (!rule) return '';
  return cleanField(evalRuleString(rule, ctx));
}

function evalPageFieldRaw(rule: string, ctx: EvalContext): string {
  if (!rule) return '';
  return evalRuleString(rule, ctx).trim();
}

export interface SourceOpOptions {
  timeoutMs?: number;
}

/** 搜索规则未命中时，结合页面特征给出可读且真实的失败原因 */
export function describeEmptySearchPage(text: string): string {
  const t = String(text || '');
  if (/验证码|captcha|人机验证|安全验证|滑动验证/i.test(t)) {
    return '源站搜索需验证码（反爬拦截）';
  }
  if (/没有找到|未找到|没有结果|无结果|暂无结果|暂无相关|no\s*results?|not\s*found/i.test(t)) {
    return '源站搜索无结果';
  }
  return '搜索规则未解析到书籍';
}

/* ============================== 封面兜底提取 ============================== */

const COVER_PLACEHOLDER_RE =
  /^(?:data:|javascript:|about:blank)|blank\.gif|spacer\.gif|pixel\.gif|loading\.(?:png|gif|jpe?g|webp)/i;

const FALLBACK_COVER_KEYS = [
  'coverUrl',
  'cover_url',
  'cover',
  'imgUrl',
  'img_url',
  'imageUrl',
  'image_url',
  'img',
  'image',
  'picUrl',
  'pic_url',
  'pic',
  'thumb',
  'thumbnail',
  'bookCover',
  'book_cover',
];

function cleanCoverCandidate(value: unknown): string {
  if (typeof value !== 'string') return '';
  const s = value.trim();
  if (!s || s.length > 800) return '';
  if (COVER_PLACEHOLDER_RE.test(s)) return '';
  const looksLikeUrl =
    /^(?:https?:)?\/\//i.test(s) ||
    /^\.{0,2}\//.test(s) ||
    /\.(?:jpe?g|png|webp|gif|bmp|avif)(?:[?#]|$)/i.test(s);
  if (!looksLikeUrl) return '';
  return s;
}

function extractCoverFromHtmlString(input: string): string {
  const html = String(input || '');
  if (!html || html.indexOf('<') < 0) return '';
  const metaTag = /<meta[^>]+(?:property|name)\s*=\s*["'](?:og:image|twitter:image|image)["'][^>]*>/i.exec(
    html,
  );
  if (metaTag) {
    const content = /content\s*=\s*["']([^"']+)["']/i.exec(metaTag[0]);
    const c = cleanCoverCandidate(content?.[1] || '');
    if (c) return c;
  }
  const imgTagRe = /<img\b[^>]*>/gi;
  let tag: RegExpExecArray | null;
  while ((tag = imgTagRe.exec(html)) !== null) {
    const tagText = tag[0];
    for (const attr of ['data-original', 'data-src', 'data-lazy-src', 'data-url', 'src']) {
      const m = new RegExp(`\\b${attr}\\s*=\\s*["']([^"']+)["']`, 'i').exec(tagText);
      const c = cleanCoverCandidate(m?.[1] || '');
      if (c) return c;
    }
  }
  return '';
}

function extractCoverFromAny(value: unknown, depth = 0): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') {
    const direct = cleanCoverCandidate(value);
    if (direct && !/[<>]/.test(direct)) return direct;
    return extractCoverFromHtmlString(value);
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const c = extractCoverFromAny(item, depth);
      if (c) return c;
    }
    return '';
  }
  if (depth >= 2 || !isRecord(value)) return '';
  for (const key of FALLBACK_COVER_KEYS) {
    if (!(key in value)) continue;
    const c = extractCoverFromAny(value[key], depth + 1);
    if (c) return c;
  }
  for (const key of ['data', 'item', 'info', 'book', 'bookInfo']) {
    if (!(key in value)) continue;
    const nested = value[key];
    if (nested && typeof nested === 'object') {
      const c = extractCoverFromAny(nested, depth + 1);
      if (c) return c;
    }
  }
  return '';
}

/**
 * 搜索/详情规则未命中封面时的 best-effort 提取：
 * 支持 JSON 条目常见字段（cover/img/imageUrl/picUrl…）、HTML `<img>`（含 data-src 懒加载）与元素节点。
 */
export function extractFallbackCover(
  item: unknown,
  ctx?: EvalContext,
): string {
  if (!item) return '';
  if (ctx && isElementNode(item)) {
    try {
      const root = ctx.$(item);
      const targets = root.is('img') ? [item] : root.find('img').toArray();
      for (const el of targets) {
        const attribs = (el as cheerio.Element).attribs || {};
        for (const attr of ['data-original', 'data-src', 'data-lazy-src', 'data-url', 'src']) {
          const c = cleanCoverCandidate(attribs[attr]);
          if (c) return c;
        }
      }
      return extractCoverFromHtmlString(ctx.$.html(item) || '');
    } catch {
      return '';
    }
  }
  return extractCoverFromAny(item);
}

/** 详情页规则未命中 coverUrl 时的保守兜底：og:image / 常见书封选择器 */
function extractPageCoverFallback(ctx: EvalContext): string {
  try {
    const fromMeta = cleanCoverCandidate(
      ctx
        .$(
          'meta[property="og:image"], meta[name="og:image"], meta[name="twitter:image"], meta[itemprop="image"]',
        )
        .first()
        .attr('content'),
    );
    if (fromMeta) return fromMeta;
    const selectors = [
      '#bookcover img',
      '.book-cover img',
      '.bookcover img',
      '.book_cover img',
      '.cover img',
      '.book-img img',
      '.bookimg img',
      'img#bookcover',
      'img.bookcover',
      'img.book-cover',
      'img[alt*="封面"]',
    ];
    for (const selector of selectors) {
      const el = ctx.$(selector).first();
      if (!el.length) continue;
      for (const attr of ['data-original', 'data-src', 'data-lazy-src', 'src']) {
        const c = cleanCoverCandidate(el.attr(attr));
        if (c) return c;
      }
    }
  } catch {
    return '';
  }
  return '';
}

/** 搜索书源：返回去重前的原始结果（name 为空或 bookUrl 为空的项会被过滤） */
export async function searchBook(
  source: LegadoSource,
  keyword: string,
  page = 1,
  opts: SourceOpOptions = {},
): Promise<SearchBookItem[]> {
  try {
    const rs = source.ruleSearch ?? {};
    const listRule = ruleOf(rs, 'bookList');
    if (!source.searchUrl || !listRule) {
      throw new BookEngineError('RULE', '书源缺少 searchUrl 或 ruleSearch.bookList');
    }
    const req = buildSearchRequest(source, keyword, page);
    const data = await fetchSourcePage(source, req.url, {
      timeoutMs: opts.timeoutMs,
      charset: req.charset,
      method: req.method,
      body: req.body,
      headers: req.headers,
    });
    data.ctx.vars = {key: keyword, searchKey: keyword, page: String(page)};
    const items = evalRuleList(listRule, data.ctx);
    if (items.length === 0) {
      throw new BookEngineError('EMPTY', describeEmptySearchPage(data.text));
    }
    const out: SearchBookItem[] = [];
    const nameRule = ruleOf(rs, 'name');
    const authorRule = ruleOf(rs, 'author');
    const urlRule = ruleOf(rs, 'bookUrl');
    const coverRule = ruleOf(rs, 'coverUrl');
    const introRule = ruleOf(rs, 'intro');
    const kindRule = ruleOf(rs, 'kind');
    const lastRule = ruleOf(rs, 'lastChapter');
    const wordRule = ruleOf(rs, 'wordCount');
    for (const item of items.slice(0, 40)) {
      try {
        const name = evalFieldOnItem(nameRule, item, data.ctx);
        if (!name) continue;
        const rawUrl = evalFieldOnItemRaw(urlRule, item, data.ctx);
        if (!rawUrl) continue;
        const bookUrl = encodeUrlUnicode(
          resolveUrl(data.finalUrl, rawUrl),
        );
        if (!bookUrl) continue;
        const author = evalFieldOnItem(authorRule, item, data.ctx);
        const entry: SearchBookItem = {name, author, bookUrl};
        let rawCover = evalFieldOnItemRaw(coverRule, item, data.ctx);
        if (!rawCover) {
          // 仅当 coverUrl 规则未配置或未命中时，best-effort 从条目源码提取
          rawCover = extractFallbackCover(item, data.ctx);
        }
        if (rawCover) {
          const coverUrl = encodeUrlUnicode(resolveUrl(data.finalUrl, rawCover));
          if (coverUrl) entry.coverUrl = coverUrl;
        }
        const intro = evalFieldOnItem(introRule, item, data.ctx);
        if (intro) entry.intro = intro;
        const kind = evalFieldOnItem(kindRule, item, data.ctx);
        if (kind) entry.kind = kind;
        const lastChapter = evalFieldOnItem(lastRule, item, data.ctx);
        if (lastChapter) entry.lastChapter = lastChapter;
        const wordCount = evalFieldOnItem(wordRule, item, data.ctx);
        if (wordCount) entry.wordCount = wordCount;
        out.push(entry);
      } catch {
        // 单项解析失败跳过
      }
    }
    return out;
  } catch (err) {
    if (err instanceof BookEngineError) throw err;
    throw new BookEngineError(
      'RULE',
      `搜索解析失败：${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/** 获取书籍详情（不包含目录；tocUrl 缺省为 bookUrl） */
export async function getBookInfo(
  source: LegadoSource,
  bookUrl: string,
  opts: SourceOpOptions = {},
): Promise<BookInfo> {
  try {
    const target = encodeUrlUnicode(
      resolveUrl(sanitizeBaseUrl(source.bookSourceUrl), bookUrl) || bookUrl,
    );
    if (!target) throw new BookEngineError('RULE', 'bookUrl 为空');
    const data = await fetchSourcePage(source, target, {
      timeoutMs: opts.timeoutMs,
    });
    const ri = source.ruleBookInfo ?? {};
    const ctx = data.ctx;
    const name = evalPageField(ruleOf(ri, 'name'), ctx);
    const author = evalPageField(ruleOf(ri, 'author'), ctx);
    let rawCover = evalPageFieldRaw(ruleOf(ri, 'coverUrl'), ctx);
    if (!rawCover) {
      rawCover = extractPageCoverFallback(ctx);
    }
    const coverUrl = rawCover
      ? encodeUrlUnicode(resolveUrl(data.finalUrl, rawCover))
      : undefined;
    const intro = evalPageField(ruleOf(ri, 'intro'), ctx);
    const kind = evalPageField(ruleOf(ri, 'kind'), ctx);
    const lastChapter = evalPageField(ruleOf(ri, 'lastChapter'), ctx);
    const wordCount = evalPageField(ruleOf(ri, 'wordCount'), ctx);
    const rawToc = evalPageFieldRaw(ruleOf(ri, 'tocUrl'), ctx);
    const tocUrl = rawToc
      ? encodeUrlUnicode(resolveUrl(data.finalUrl, rawToc))
      : target;
    const info: BookInfo = {
      name,
      author,
      tocUrl: tocUrl || target,
    };
    if (coverUrl) info.coverUrl = coverUrl;
    if (intro) info.intro = intro;
    if (kind) info.kind = kind;
    if (lastChapter) info.lastChapter = lastChapter;
    if (wordCount) info.wordCount = wordCount;
    return info;
  } catch (err) {
    if (err instanceof BookEngineError) throw err;
    throw new BookEngineError(
      'RULE',
      `详情解析失败：${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/** 获取目录：支持 nextTocUrl 简单翻页（最多 3 页） */
export async function getToc(
  source: LegadoSource,
  tocUrl: string,
  bookUrl?: string,
  opts: SourceOpOptions = {},
): Promise<ChapterItem[]> {
  try {
    const rt = source.ruleToc ?? {};
    const listRule = ruleOf(rt, 'chapterList');
    if (!listRule) {
      throw new BookEngineError('RULE', '书源缺少 ruleToc.chapterList');
    }
    const startUrl = encodeUrlUnicode(
      resolveUrl(bookUrl || sanitizeBaseUrl(source.bookSourceUrl), tocUrl) ||
        tocUrl,
    );
    const nameRule = ruleOf(rt, 'chapterName');
    const urlRule = ruleOf(rt, 'chapterUrl');
    const volumeRule = ruleOf(rt, 'volumeName');
    const nextRule = ruleOf(rt, 'nextTocUrl');
    const chapters: ChapterItem[] = [];
    const seen = new Set<string>();
    const triedPages = new Set<string>();
    let pageUrl = startUrl;
    let pageCount = 0;
    while (pageUrl && pageCount < 3) {
      pageCount++;
      triedPages.add(pageUrl);
      const data = await fetchSourcePage(source, pageUrl, {
        timeoutMs: opts.timeoutMs,
      });
      const ctx = data.ctx;
      const items = evalRuleList(listRule, ctx);
      for (const item of items) {
        try {
          const name = evalFieldOnItem(nameRule, item, ctx);
          if (!name) continue;
          const rawUrl = evalFieldOnItemRaw(urlRule, item, ctx);
          if (!rawUrl) continue;
          const url = encodeUrlUnicode(resolveUrl(data.finalUrl, rawUrl));
          if (!url || seen.has(url)) continue;
          seen.add(url);
          const chapter: ChapterItem = {name, url};
          if (volumeRule) {
            const volumeName = evalFieldOnItem(volumeRule, item, ctx);
            if (volumeName) chapter.volumeName = volumeName;
          }
          chapters.push(chapter);
        } catch {
          // 单项失败跳过
        }
      }
      if (!nextRule || pageCount >= 3) break;
      try {
        const nextItems = evalRuleList(nextRule, ctx);
        const candidates = nextItems
          .map(v =>
            typeof v === 'string'
              ? v
              : isElementNode(v)
                ? nodeText(v)
                : stateToString({kind: 'json', json: v}, ctx),
          )
          .map(s => s.trim())
          .filter(Boolean);
        let nextUrl = '';
        for (const cand of candidates) {
          const resolved = encodeUrlUnicode(resolveUrl(data.finalUrl, cand));
          if (resolved && !triedPages.has(resolved)) {
            nextUrl = resolved;
            break;
          }
        }
        if (!nextUrl) break;
        pageUrl = nextUrl;
      } catch {
        stats.nextTocIgnored++;
        break;
      }
    }
    if (chapters.length === 0) {
      throw new BookEngineError('EMPTY', '目录解析为空');
    }
    return chapters;
  } catch (err) {
    if (err instanceof BookEngineError) throw err;
    throw new BookEngineError(
      'RULE',
      `目录解析失败：${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/** 获取正文纯文本（段落以 \n 分隔） */
export async function getContent(
  source: LegadoSource,
  chapterUrl: string,
  opts: SourceOpOptions = {},
): Promise<string> {
  try {
    const rc = source.ruleContent ?? {};
    const contentRule = ruleOf(rc, 'content');
    if (!contentRule) {
      throw new BookEngineError('RULE', '书源缺少 ruleContent.content');
    }
    const target = encodeUrlUnicode(
      resolveUrl(sanitizeBaseUrl(source.bookSourceUrl), chapterUrl) ||
        chapterUrl,
    );
    if (!target) throw new BookEngineError('RULE', 'chapterUrl 为空');
    const data = await fetchSourcePage(source, target, {
      timeoutMs: opts.timeoutMs,
    });
    let raw = evalRuleString(contentRule, data.ctx);
    const replaceRegex = ruleOf(rc, 'replaceRegex');
    if (replaceRegex) {
      const parsed = parseRegexParts(replaceRegex);
      if (parsed.regex) raw = applyRegexRule(raw, parsed.regex, parsed.replacement);
    }
    const text = htmlToPlainText(raw);
    if (!text) {
      throw new BookEngineError('EMPTY', '正文解析为空');
    }
    return text;
  } catch (err) {
    if (err instanceof BookEngineError) throw err;
    throw new BookEngineError(
      'RULE',
      `正文解析失败：${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/* ============================== 书源可解析性评估 ============================== */

export interface SourceQuality {
  complete: boolean;
  missing: string[];
  unsupportedRequired: string[];
  score: number;
}

function hasUnsupportedRule(rule: string): string | null {
  const r = String(rule || '');
  if (/@XPath:/i.test(r) || r.trim().startsWith('//')) return 'xpath';
  if (/@js:|<js>/i.test(r)) return 'js';
  return null;
}

/** 供自测/调试：用给定 HTML 构造规则求值上下文 */
export {createContext as createEvalContext};

/** 评估书源规则完整度与必需字段中的 JS/XPath 依赖（用于排序/筛选） */
export function evaluateSourceQuality(source: LegadoSource): SourceQuality {
  const rs = source.ruleSearch ?? {};
  const rt = source.ruleToc ?? {};
  const rc = source.ruleContent ?? {};
  const missing: string[] = [];
  if (!source.searchUrl) missing.push('searchUrl');
  if (!ruleOf(rs, 'bookList')) missing.push('ruleSearch.bookList');
  if (!ruleOf(rs, 'name')) missing.push('ruleSearch.name');
  if (!ruleOf(rs, 'bookUrl')) missing.push('ruleSearch.bookUrl');
  if (!ruleOf(rt, 'chapterList')) missing.push('ruleToc.chapterList');
  if (!ruleOf(rt, 'chapterName')) missing.push('ruleToc.chapterName');
  if (!ruleOf(rt, 'chapterUrl')) missing.push('ruleToc.chapterUrl');
  if (!ruleOf(rc, 'content')) missing.push('ruleContent.content');
  const unsupportedRequired: string[] = [];
  const checks: Array<[string, string]> = [
    ['searchUrl', String(source.searchUrl ?? '')],
    ['ruleSearch.bookList', ruleOf(rs, 'bookList')],
    ['ruleSearch.bookUrl', ruleOf(rs, 'bookUrl')],
    ['ruleToc.chapterList', ruleOf(rt, 'chapterList')],
    ['ruleToc.chapterUrl', ruleOf(rt, 'chapterUrl')],
    ['ruleContent.content', ruleOf(rc, 'content')],
  ];
  for (const [label, rule] of checks) {
    const kind = hasUnsupportedRule(rule);
    if (kind) unsupportedRequired.push(`${label}:${kind}`);
  }
  const complete = missing.length === 0;
  let score = 0;
  if (complete) score += 100;
  score -= unsupportedRequired.length * 20;
  if (!/,\s*\{/.test(String(source.searchUrl ?? ''))) score += 5;
  if (/^https:/i.test(source.bookSourceUrl || '')) score += 2;
  if (ruleOf(rs, 'coverUrl') && !hasUnsupportedRule(ruleOf(rs, 'coverUrl'))) score += 1;
  if (ruleOf(source.ruleBookInfo, 'tocUrl') && !hasUnsupportedRule(ruleOf(source.ruleBookInfo, 'tocUrl'))) score += 1;
  return {complete, missing, unsupportedRequired, score};
}
