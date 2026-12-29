/**
 * 悦动三界 · LX 音源运行时（React Native / Hermes 可用，纯 TS + axios + crypto-js）
 *
 * LX 脚本协议（参考 LX Music 自定义源）：
 * - 脚本在沙箱中执行，通过 globalThis.lx 访问宿主能力；
 * - 加载后脚本调用 lx.on(lx.EVENT_NAMES.request, handler) 注册取链处理器，
 *   并调用 lx.send(lx.EVENT_NAMES.inited, {sources: {kw: {type:'music', actions:['musicUrl'], qualitys:[...]}}})
 *   声明支持的音乐平台；
 * - 宿主调用 handler({source, action:'musicUrl', info:{type, musicInfo}}) 取播放链接。
 *
 * 本运行时只依赖纯 JS：
 * - 请求走 axios（不依赖 Node http / zlib）；
 * - 加解密走 crypto-js（md5 / AES-CBC / AES-ECB 等）；
 * - 字节缓冲用带 toString(enc) 的 Uint8Array 包装，不依赖 Node Buffer；
 * - 不支持的能力（zlib、rsaEncrypt）提供明确抛错的 stub。
 */
import axios from 'axios';
import CryptoJs from 'crypto-js';

/* ============================== 类型 ============================== */

export interface LxSourceInfo {
  type?: string;
  actions?: string[];
  qualitys?: string[];
  name?: string;
  [key: string]: unknown;
}

export interface LxInitedInfo {
  status?: boolean;
  openDevTools?: boolean;
  sources?: Record<string, LxSourceInfo>;
  [key: string]: unknown;
}

export type LxRequestHandler = (payload: any) => any;

export interface LxState {
  name: string;
  inited?: LxInitedInfo;
  handlers: {
    request: LxRequestHandler[];
    [event: string]: LxRequestHandler[];
  };
  errors: string[];
}

export interface LxResolvedResult {
  url: string;
  headers?: Record<string, string>;
  raw?: unknown;
}

/* ============================== 字节 / 编码工具 ============================== */

interface LxBuffer extends Uint8Array {
  toString(encoding?: string): string;
}

function normalizeEncoding(encoding?: string): string {
  const value = String(encoding || 'utf8')
    .trim()
    .toLowerCase()
    .replace(/_/g, '-');
  if (value === 'utf-8' || value === 'utf8' || value === '') return 'utf8';
  if (value === 'binary' || value === 'latin1' || value === 'ascii') {
    return 'binary';
  }
  return value;
}

function utf8Encode(str: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        i++;
      }
    }
    if (code < 0x80) {
      out.push(code);
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      out.push(
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    } else {
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return Uint8Array.from(out);
}

function utf8Decode(bytes: Uint8Array): string {
  let result = '';
  let i = 0;
  const len = bytes.length;
  while (i < len) {
    const b0 = bytes[i++];
    if (b0 < 0x80) {
      result += String.fromCharCode(b0);
    } else if ((b0 & 0xe0) === 0xc0 && i < len) {
      const b1 = bytes[i++];
      result += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
    } else if ((b0 & 0xf0) === 0xe0 && i + 1 < len) {
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      result += String.fromCharCode(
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
      cp -= 0x10000;
      result += String.fromCharCode(
        0xd800 + (cp >> 10),
        0xdc00 + (cp & 0x3ff),
      );
    } else {
      result += '\ufffd';
    }
  }
  return result;
}

const BASE64_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function base64Encode(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i++];
    const b1 = i < bytes.length ? bytes[i++] : NaN;
    const b2 = i < bytes.length ? bytes[i++] : NaN;
    const has1 = !Number.isNaN(b1);
    const has2 = !Number.isNaN(b2);
    out += BASE64_CHARS[b0 >> 2];
    out += BASE64_CHARS[((b0 & 3) << 4) | (has1 ? b1 >> 4 : 0)];
    out += has1
      ? BASE64_CHARS[((b1 & 15) << 2) | (has2 ? b2 >> 6 : 0)]
      : '=';
    out += has2 ? BASE64_CHARS[b2 & 63] : '=';
  }
  return out;
}

function base64Decode(str: string): Uint8Array {
  const clean = str.replace(/[^A-Za-z0-9+/=]/g, '');
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (ch === '=') break;
    const value = BASE64_CHARS.indexOf(ch);
    if (value < 0) continue;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 0xff);
    }
  }
  return Uint8Array.from(out);
}

function hexEncode(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += (bytes[i] & 0xff).toString(16).padStart(2, '0');
  }
  return out;
}

function hexDecode(str: string): Uint8Array {
  const clean = str.replace(/[^0-9a-fA-F]/g, '');
  const len = Math.floor(clean.length / 2);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function binaryEncode(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    out[i] = str.charCodeAt(i) & 0xff;
  }
  return out;
}

function binaryDecode(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

function encodeString(str: string, encoding?: string): Uint8Array {
  const enc = normalizeEncoding(encoding);
  if (enc === 'hex') return hexDecode(str);
  if (enc === 'base64') return base64Decode(str);
  if (enc === 'binary') return binaryEncode(str);
  return utf8Encode(str);
}

function decodeBytes(bytes: Uint8Array, encoding?: string): string {
  const enc = normalizeEncoding(encoding);
  if (enc === 'hex') return hexEncode(bytes);
  if (enc === 'base64') return base64Encode(bytes);
  if (enc === 'binary') return binaryDecode(bytes);
  return utf8Decode(bytes);
}

function isArrayBufferLike(value: unknown): value is ArrayBuffer {
  return typeof ArrayBuffer !== 'undefined' && value instanceof ArrayBuffer;
}

function toBytes(data: unknown, encoding?: string): Uint8Array {
  if (data === null || data === undefined) return new Uint8Array(0);
  if (typeof data === 'string') return encodeString(data, encoding);
  if (data instanceof Uint8Array) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    const view = data as ArrayBufferView;
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength).slice();
  }
  if (isArrayBufferLike(data)) return new Uint8Array(data).slice();
  if (Array.isArray(data)) return Uint8Array.from(data as number[]);
  if (typeof data === 'object') {
    const record = data as {bytes?: unknown; length?: unknown};
    if (record.bytes instanceof Uint8Array) {
      return new Uint8Array(record.bytes);
    }
    if (typeof record.length === 'number') {
      const out = new Uint8Array(record.length);
      for (let i = 0; i < record.length; i++) {
        const v = (data as Record<number, unknown>)[i];
        out[i] = typeof v === 'number' ? v & 0xff : 0;
      }
      return out;
    }
  }
  return utf8Encode(String(data));
}

function createLxBuffer(bytes: Uint8Array): LxBuffer {
  const buf = new Uint8Array(bytes);
  (buf as unknown as {toString: (encoding?: string) => string}).toString = (
    encoding?: string,
  ): string => decodeBytes(buf, encoding);
  return buf as LxBuffer;
}

function concatBytes(list: Uint8Array[]): Uint8Array {
  let total = 0;
  list.forEach(item => {
    total += item.length;
  });
  const out = new Uint8Array(total);
  let offset = 0;
  list.forEach(item => {
    out.set(item, offset);
    offset += item.length;
  });
  return out;
}

interface LxWordArray {
  words: number[];
  sigBytes: number;
}

function bytesToWordArray(bytes: Uint8Array): LxWordArray {
  const words: number[] = [];
  for (let i = 0; i < bytes.length; i++) {
    words[i >>> 2] = (words[i >>> 2] || 0) | (bytes[i] << (24 - (i % 4) * 8));
  }
  return CryptoJs.lib.WordArray.create(words, bytes.length) as LxWordArray;
}

function wordArrayToBytes(wordArray: LxWordArray): Uint8Array {
  const sigBytes = Math.max(0, wordArray.sigBytes | 0);
  const out = new Uint8Array(sigBytes);
  const words = wordArray.words || [];
  for (let i = 0; i < sigBytes; i++) {
    out[i] = (words[i >>> 2] >>> (24 - (i % 4) * 8)) & 0xff;
  }
  return out;
}

/* ============================== crypto（crypto-js 实现） ============================== */

function padKey(key: unknown): Uint8Array {
  const raw = toBytes(key);
  if (raw.length < 16) {
    const out = new Uint8Array(16);
    out.set(raw);
    return out;
  }
  if (raw.length > 16 && raw.length < 24) {
    const out = new Uint8Array(24);
    out.set(raw);
    return out;
  }
  if (raw.length > 24 && raw.length < 32) {
    const out = new Uint8Array(32);
    out.set(raw);
    return out;
  }
  return raw;
}

function normalizeIv(iv: unknown): Uint8Array {
  if (iv === undefined || iv === null || iv === '') {
    return new Uint8Array(16);
  }
  if (typeof iv === 'string') {
    const padded = padKey(iv);
    return padded.length >= 16 ? padded.slice(0, 16) : padKey(padded);
  }
  const raw = toBytes(iv);
  if (raw.length === 16) return raw;
  const out = new Uint8Array(16);
  out.set(raw.slice(0, 16));
  return out;
}

function resolveAesMode(mode: unknown): {
  mode: unknown;
  name: string;
} {
  const name = String(mode || 'cbc')
    .toLowerCase()
    .replace(/^aes-\d+-/, '');
  switch (name) {
    case 'ecb':
      return {mode: CryptoJs.mode.ECB, name: 'ecb'};
    case 'cfb':
      return {mode: CryptoJs.mode.CFB, name: 'cfb'};
    case 'ofb':
      return {mode: CryptoJs.mode.OFB, name: 'ofb'};
    case 'ctr':
      return {mode: CryptoJs.mode.CTR, name: 'ctr'};
    case 'cbc':
    default:
      return {mode: CryptoJs.mode.CBC, name: 'cbc'};
  }
}

function aesOptions(
  mode: unknown,
  key: unknown,
  iv: unknown,
): {keyWA: LxWordArray; options: Record<string, unknown>} {
  const resolved = resolveAesMode(mode);
  const keyBytes = padKey(key);
  const keyWA = bytesToWordArray(keyBytes);
  const options: Record<string, unknown> = {
    mode: resolved.mode,
    padding: CryptoJs.pad.Pkcs7,
  };
  if (resolved.name !== 'ecb') {
    options.iv = bytesToWordArray(normalizeIv(iv));
  }
  return {keyWA, options};
}

function aesEncrypt(
  input: unknown,
  mode: unknown,
  key: unknown,
  iv: unknown,
): LxBuffer {
  const {keyWA, options} = aesOptions(mode, key, iv);
  const dataBytes =
    typeof input === 'string' ? utf8Encode(input) : toBytes(input);
  const encrypted = CryptoJs.AES.encrypt(
    bytesToWordArray(dataBytes) as never,
    keyWA as never,
    options as never,
  );
  return createLxBuffer(
    wordArrayToBytes(encrypted.ciphertext as unknown as LxWordArray),
  );
}

function aesDecrypt(
  input: unknown,
  mode: unknown,
  key: unknown,
  iv: unknown,
): LxBuffer {
  const {keyWA, options} = aesOptions(mode, key, iv);
  const dataBytes =
    typeof input === 'string' ? utf8Encode(input) : toBytes(input);
  const decrypted = CryptoJs.AES.decrypt(
    {ciphertext: bytesToWordArray(dataBytes)} as never,
    keyWA as never,
    options as never,
  );
  return createLxBuffer(
    wordArrayToBytes(decrypted as unknown as LxWordArray),
  );
}

function md5(input: unknown): string {
  const bytes =
    typeof input === 'string' ? utf8Encode(input) : toBytes(input);
  return CryptoJs.MD5(bytesToWordArray(bytes) as never).toString(
    CryptoJs.enc.Hex,
  );
}

function randomBytes(size: number): LxBuffer {
  const n = Math.max(0, Math.floor(Number(size) || 0));
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = Math.floor(Math.random() * 256) & 0xff;
  }
  return createLxBuffer(out);
}

/* ============================== buffer / 平台 polyfill ============================== */

const lxBufferApi = {
  from(data: unknown, encoding?: string): LxBuffer {
    return createLxBuffer(toBytes(data, encoding));
  },
  alloc(size: number): LxBuffer {
    return createLxBuffer(new Uint8Array(Math.max(0, Math.floor(Number(size) || 0))));
  },
  concat(list: unknown[]): LxBuffer {
    const parts = (Array.isArray(list) ? list : []).map(item => toBytes(item));
    return createLxBuffer(concatBytes(parts));
  },
  isBuffer(value: unknown): boolean {
    return value instanceof Uint8Array;
  },
  byteLength(value: unknown, encoding?: string): number {
    if (typeof value === 'string') return encodeString(value, encoding).length;
    return toBytes(value).length;
  },
  bufToString(buf: unknown, encoding?: string): string {
    return decodeBytes(toBytes(buf), encoding);
  },
};

const lxZlibApi = {
  inflate(): never {
    throw new Error('lx.utils.zlib 在 RN 运行时暂不支持');
  },
  deflate(): never {
    throw new Error('lx.utils.zlib 在 RN 运行时暂不支持');
  },
  gunzip(): never {
    throw new Error('lx.utils.zlib 在 RN 运行时暂不支持');
  },
  gzip(): never {
    throw new Error('lx.utils.zlib 在 RN 运行时暂不支持');
  },
};

/* ============================== URL / URLSearchParams polyfill ============================== */

class SimpleURL {
  href: string;
  protocol: string;
  host: string;
  hostname: string;
  port: string;
  pathname: string;
  search: string;
  hash: string;
  origin: string;

  constructor(input: string, base?: string) {
    let url = String(input || '').trim();
    if (base && !/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
      try {
        const baseUrl = new SimpleURL(base);
        if (url.startsWith('//')) {
          url = `${baseUrl.protocol}${url}`;
        } else if (url.startsWith('/')) {
          url = `${baseUrl.origin}${url}`;
        } else {
          const dir = baseUrl.pathname.replace(/[^/]*$/, '');
          url = `${baseUrl.origin}${dir}${url}`;
        }
      } catch {
        // 保留原始值
      }
    }
    const match = /^([a-z][a-z0-9+.-]*:)?\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/i.exec(
      url,
    );
    if (!match) {
      throw new Error(`Invalid URL: ${input}`);
    }
    const protocol = match[1] ? match[1].toLowerCase() : 'https:';
    const host = match[2] || '';
    const hostname = host.replace(/:\d+$/, '');
    const portMatch = /:(\d+)$/.exec(host);
    const port = portMatch ? portMatch[1] : '';
    const pathname = match[3] || '/';
    const search = match[4] || '';
    const hash = match[5] || '';
    this.protocol = protocol;
    this.host = host;
    this.hostname = hostname;
    this.port = port;
    this.pathname = pathname;
    this.search = search;
    this.hash = hash;
    this.origin = `${protocol}//${host}`;
    this.href = `${this.origin}${pathname}${search}${hash}`;
  }

  toString(): string {
    return this.href;
  }
}

class SimpleURLSearchParams {
  private pairs: Array<[string, string]> = [];

  constructor(init?: unknown) {
    if (typeof init === 'string') {
      const query = init.startsWith('?') ? init.slice(1) : init;
      query.split('&').forEach(part => {
        if (!part) return;
        const idx = part.indexOf('=');
        const key = idx >= 0 ? part.slice(0, idx) : part;
        const value = idx >= 0 ? part.slice(idx + 1) : '';
        this.append(decodeURIComponent(key.replace(/\+/g, ' ')), decodeURIComponent(value.replace(/\+/g, ' ')));
      });
    } else if (init && typeof init === 'object') {
      const record = init as Record<string, unknown>;
      Object.keys(record).forEach(key => {
        const value = record[key];
        if (Array.isArray(value)) {
          value.forEach(v => this.append(key, String(v)));
        } else if (value !== undefined && value !== null) {
          this.append(key, String(value));
        }
      });
    }
  }

  append(key: string, value: string): void {
    this.pairs.push([String(key), String(value)]);
  }

  set(key: string, value: string): void {
    this.pairs = this.pairs.filter(pair => pair[0] !== key);
    this.append(key, value);
  }

  get(key: string): string | null {
    const found = this.pairs.find(pair => pair[0] === key);
    return found ? found[1] : null;
  }

  has(key: string): boolean {
    return this.pairs.some(pair => pair[0] === key);
  }

  toString(): string {
    return this.pairs
      .map(
        ([key, value]) =>
          `${encodeURIComponent(key)}=${encodeURIComponent(value)}`,
      )
      .join('&');
  }
}

function resolveUrlCtor(): unknown {
  const g = globalThis as unknown as {URL?: unknown};
  return typeof g.URL === 'function' ? g.URL : SimpleURL;
}

function resolveUrlSearchParamsCtor(): unknown {
  const g = globalThis as unknown as {URLSearchParams?: unknown};
  return typeof g.URLSearchParams === 'function'
    ? g.URLSearchParams
    : SimpleURLSearchParams;
}

class SimpleTextEncoder {
  encode(input?: string): Uint8Array {
    return utf8Encode(String(input || ''));
  }
}

class SimpleTextDecoder {
  decode(input?: unknown): string {
    return utf8Decode(toBytes(input));
  }
}

/* ============================== 请求实现（axios） ============================== */

const DEFAULT_REQUEST_TIMEOUT_MS = 15000;

function serializeForm(form: unknown): string {
  if (!form || typeof form !== 'object') return '';
  const record = form as Record<string, unknown>;
  return Object.keys(record)
    .filter(key => record[key] !== undefined && record[key] !== null)
    .map(
      key =>
        `${encodeURIComponent(key)}=${encodeURIComponent(String(record[key]))}`,
    )
    .join('&');
}

function parseBodyText(text: string): unknown {
  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return text;
    }
  }
  return text;
}

function lxRequest(
  url: string,
  options: Record<string, any> | undefined,
  callback: (err: Error | null, resp: unknown, body: unknown) => void,
): () => void {
  const opts = options && typeof options === 'object' ? options : {};
  const method = String(opts.method || 'GET').toUpperCase();
  const headers: Record<string, string> = {};
  if (opts.headers && typeof opts.headers === 'object') {
    Object.keys(opts.headers).forEach(key => {
      const value = opts.headers[key];
      if (value !== undefined && value !== null) {
        headers[key] = String(value);
      }
    });
  }

  let data: unknown = opts.body;
  if (opts.form && typeof opts.form === 'object') {
    data = serializeForm(opts.form);
    if (!Object.keys(headers).some(k => k.toLowerCase() === 'content-type')) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
    }
  } else if (opts.formData && typeof opts.formData === 'object') {
    data = serializeForm(opts.formData);
    if (!Object.keys(headers).some(k => k.toLowerCase() === 'content-type')) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
    }
  }
  if (
    data !== undefined &&
    data !== null &&
    typeof data === 'object' &&
    !(data instanceof Uint8Array) &&
    !isArrayBufferLike(data)
  ) {
    data = JSON.stringify(data);
    if (!Object.keys(headers).some(k => k.toLowerCase() === 'content-type')) {
      headers['Content-Type'] = 'application/json';
    }
  }

  const timeoutMs =
    Number(opts.timeout) > 0
      ? Number(opts.timeout)
      : DEFAULT_REQUEST_TIMEOUT_MS;
  const responseType = String(opts.responseType || '').toLowerCase();
  const wantArrayBuffer = responseType === 'arraybuffer';
  const wantText = responseType === 'text';

  let settled = false;
  let abortController: AbortController | null = null;
  try {
    if (typeof AbortController !== 'undefined') {
      abortController = new AbortController();
    }
  } catch {
    abortController = null;
  }

  const finish = (
    err: Error | null,
    resp: unknown,
    body: unknown,
  ): void => {
    if (settled) return;
    settled = true;
    try {
      callback(err, resp, body);
    } catch {
      // 回调内部异常不影响宿主
    }
  };

  const config: Record<string, unknown> = {
    url,
    method,
    headers,
    data,
    timeout: timeoutMs,
    validateStatus: () => true,
    transformResponse: [(d: unknown) => d],
    responseType: wantArrayBuffer ? 'arraybuffer' : 'text',
  };
  if (abortController) config.signal = abortController.signal;

  axios(config as never)
    .then(response => {
      const rawHeaders: Record<string, unknown> =
        response.headers && typeof response.headers === 'object'
          ? (response.headers as Record<string, unknown>)
          : {};
      const respHeaders: Record<string, unknown> = {};
      Object.keys(rawHeaders).forEach(key => {
        respHeaders[key] = rawHeaders[key];
      });
      let body: unknown;
      if (wantArrayBuffer) {
        const rawData = response.data;
        if (rawData instanceof Uint8Array) {
          body = createLxBuffer(rawData);
        } else if (isArrayBufferLike(rawData)) {
          body = createLxBuffer(new Uint8Array(rawData));
        } else if (ArrayBuffer.isView(rawData)) {
          body = createLxBuffer(toBytes(rawData));
        } else {
          body = createLxBuffer(new Uint8Array(0));
        }
      } else {
        const text =
          typeof response.data === 'string'
            ? response.data
            : response.data === undefined || response.data === null
              ? ''
              : String(response.data);
        body = wantText ? text : parseBodyText(text);
      }
      const respUrl =
        typeof (response as {responseURL?: unknown}).responseURL === 'string'
          ? String((response as {responseURL?: unknown}).responseURL)
          : url;
      const resp = {
        statusCode: response.status,
        statusMessage: response.statusText || '',
        headers: respHeaders,
        url: respUrl,
        body,
      };
      finish(null, resp, body);
    })
    .catch(err => {
      const message =
        err && typeof err === 'object' && 'message' in err
          ? String((err as {message?: unknown}).message || '请求失败')
          : String(err || '请求失败');
      finish(new Error(message), null, null);
    });

  return () => {
    try {
      abortController?.abort();
    } catch {
      // ignore
    }
  };
}

/* ============================== 沙箱 console / 恢复 ============================== */

type ConsoleMethodName =
  | 'log'
  | 'warn'
  | 'info'
  | 'error'
  | 'debug'
  | 'trace'
  | 'table';

function snapshotConsole(): Partial<Record<ConsoleMethodName, unknown>> {
  const snapshot: Partial<Record<ConsoleMethodName, unknown>> = {};
  const target = console as unknown as Record<string, unknown>;
  (
    ['log', 'warn', 'info', 'error', 'debug', 'trace', 'table'] as ConsoleMethodName[]
  ).forEach(name => {
    if (typeof target[name] === 'function') snapshot[name] = target[name];
  });
  return snapshot;
}

function restoreConsole(
  snapshot: Partial<Record<ConsoleMethodName, unknown>>,
): void {
  const target = console as unknown as Record<string, unknown>;
  Object.keys(snapshot).forEach(name => {
    try {
      target[name as ConsoleMethodName] = snapshot[name as ConsoleMethodName];
    } catch {
      // 忽略只读 console
    }
  });
}

function createSandboxConsole(): Record<string, (...args: unknown[]) => void> {
  const noop = (): void => {
    // LX 脚本日志静默，避免刷屏
  };
  return {
    log: noop,
    info: noop,
    warn: noop,
    error: noop,
    debug: noop,
    trace: noop,
    table: noop,
  };
}

/* ============================== 脚本加载 ============================== */

const LX_EVENT_NAMES = {
  request: 'request',
  inited: 'inited',
  updateAlert: 'updateAlert',
};

const LX_VERSION = '2.0.0';

/** javascript-obfuscator 字符串数组轮转自保护循环的迭代上限 */
const LX_SELF_PROTECT_LOOP_LIMIT = 2000;
const LX_SELF_PROTECT_LOOP_RE = /while\s*\(\s*!!\[\]\s*\)/g;

/**
 * 预处理 LX 脚本：
 * 1) 把混淆器生成的 `while(!![])` 字符串数组轮转自保护循环改写为有界 for 循环
 *    （正常脚本约数百次即 break；Hermes 无 JIT，若异常无界会卡死 JS 线程，设上限兜底）；
 * 2) async/await 已由服务器端在发布前预编译为 Promise/状态机（Hermes new Function 不支持
 *    async/generator 语法），运行时不再做语法变换。
 */
export function prepareLxCode(code: string): string {
  if (typeof code !== 'string' || code.indexOf('!![]') < 0) return code;
  let index = 0;
  return code.replace(LX_SELF_PROTECT_LOOP_RE, () => {
    index += 1;
    const guard = `__ydsjLxLoopGuard${index}`;
    return `for(var ${guard}=0;${guard}<${LX_SELF_PROTECT_LOOP_LIMIT};${guard}++)`;
  });
}

/**
 * 在隔离函数作用域中执行 LX 原始脚本（vendor.js 文本）。
 * 脚本执行异常会被捕获并记录到 state.errors，不抛出。
 */
export function loadLxScript(code: string, name: string): LxState {
  const scriptName = String(name || 'lx-script');
  const state: LxState = {
    name: scriptName,
    handlers: {request: []},
    errors: [],
  };
  if (typeof code !== 'string' || !code.trim()) {
    state.errors.push('脚本内容为空');
    return state;
  }

  const lx = {
    EVENT_NAMES: LX_EVENT_NAMES,
    version: LX_VERSION,
    env: 'mobile',
    currentScriptInfo: {
      name: scriptName,
      description: '',
      version: '',
      author: '',
      homepage: '',
      rawScript: code,
    },
    stat: {
      info: (): void => {
        // noop
      },
      logs: [] as unknown[],
    },
    request: lxRequest,
    on(eventName: string, handler: LxRequestHandler): void {
      if (typeof handler !== 'function') return;
      const key = String(eventName || '');
      if (!Array.isArray(state.handlers[key])) state.handlers[key] = [];
      state.handlers[key].push(handler);
    },
    send(eventName: string, data: unknown): void {
      if (eventName === LX_EVENT_NAMES.inited && data && typeof data === 'object') {
        state.inited = data as LxInitedInfo;
      }
    },
    utils: {
      crypto: {
        md5,
        aesEncrypt,
        aesDecrypt,
        randomBytes,
        rsaEncrypt: (): never => {
          throw new Error('lx.utils.crypto.rsaEncrypt 在 RN 运行时暂不支持');
        },
      },
      buffer: lxBufferApi,
      zlib: lxZlibApi,
    },
  };

  const sandboxConsole = createSandboxConsole();
  const sandbox: Record<string, unknown> = {};
  const processShim = {
    env: {} as Record<string, string>,
    version: '',
    platform: 'android',
    browser: false,
  };
  const g = globalThis as unknown as {
    URL?: unknown;
    URLSearchParams?: unknown;
    TextDecoder?: unknown;
    TextEncoder?: unknown;
  };
  const atobShim = (input: string): string => binaryDecode(base64Decode(String(input)));
  const btoaShim = (input: string): string => base64Encode(binaryEncode(String(input)));

  const sandboxValues: Record<string, unknown> = {
    lx,
    console: sandboxConsole,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Buffer: lxBufferApi,
    process: processShim,
    URL: resolveUrlCtor(),
    URLSearchParams: resolveUrlSearchParamsCtor(),
    encodeURIComponent,
    decodeURIComponent,
    encodeURI,
    decodeURI,
    atob: atobShim,
    btoa: btoaShim,
    Promise,
    TextDecoder:
      typeof g.TextDecoder === 'function' ? g.TextDecoder : SimpleTextDecoder,
    TextEncoder:
      typeof g.TextEncoder === 'function' ? g.TextEncoder : SimpleTextEncoder,
  };
  sandbox.lx = lx;
  sandbox.console = sandboxConsole;
  Object.keys(sandboxValues).forEach(key => {
    sandbox[key] = sandboxValues[key];
  });
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.global = sandbox;
  sandbox.process = processShim;
  sandbox.Buffer = lxBufferApi;
  sandbox.URL = sandboxValues.URL;
  sandbox.URLSearchParams = sandboxValues.URLSearchParams;
  sandbox.TextDecoder = sandboxValues.TextDecoder;
  sandbox.TextEncoder = sandboxValues.TextEncoder;
  sandbox.atob = atobShim;
  sandbox.btoa = btoaShim;
  sandbox.encodeURIComponent = encodeURIComponent;
  sandbox.decodeURIComponent = decodeURIComponent;
  sandbox.encodeURI = encodeURI;
  sandbox.decodeURI = decodeURI;
  sandbox.Promise = Promise;
  sandbox.setTimeout = setTimeout;
  sandbox.clearTimeout = clearTimeout;
  sandbox.setInterval = setInterval;
  sandbox.clearInterval = clearInterval;

  const paramNames = [
    'lx',
    'globalThis',
    'window',
    'self',
    'global',
    'console',
    'setTimeout',
    'clearTimeout',
    'setInterval',
    'clearInterval',
    'Buffer',
    'process',
    'URL',
    'URLSearchParams',
    'encodeURIComponent',
    'decodeURIComponent',
    'encodeURI',
    'decodeURI',
    'atob',
    'btoa',
    'Promise',
    'TextDecoder',
    'TextEncoder',
  ];
  const args = [
    lx,
    sandbox,
    sandbox,
    sandbox,
    sandbox,
    sandboxConsole,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    lxBufferApi,
    processShim,
    sandboxValues.URL,
    sandboxValues.URLSearchParams,
    encodeURIComponent,
    decodeURIComponent,
    encodeURI,
    decodeURI,
    atobShim,
    btoaShim,
    Promise,
    sandboxValues.TextDecoder,
    sandboxValues.TextEncoder,
  ];

  const consoleSnapshot = snapshotConsole();
  try {
    // eslint-disable-next-line no-new-func
    const runner = new Function(...paramNames, prepareLxCode(code));
    runner(...args);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    state.errors.push(message.slice(0, 300));
  } finally {
    restoreConsole(consoleSnapshot);
  }
  return state;
}

function hasInitedSources(state: LxState): boolean {
  const sources = state.inited?.sources;
  return !!sources && typeof sources === 'object' && Object.keys(sources).length > 0;
}

/** 轮询等待脚本完成 inited 声明（部分脚本异步初始化） */
export function waitLxInited(
  state: LxState,
  timeoutMs = 3000,
): Promise<boolean> {
  if (hasInitedSources(state)) return Promise.resolve(true);
  return new Promise<boolean>(resolve => {
    const startedAt = Date.now();
    const tick = (): void => {
      if (hasInitedSources(state)) {
        resolve(true);
        return;
      }
      if (Date.now() - startedAt >= timeoutMs) {
        resolve(false);
        return;
      }
      setTimeout(tick, 25);
    };
    setTimeout(tick, 0);
  });
}

/* ============================== 取链 ============================== */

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

function normalizeLxUrl(raw: unknown): {url: string; headers?: Record<string, string>} {
  let url = '';
  let headers: Record<string, string> | undefined;
  if (typeof raw === 'string') {
    url = raw.trim();
  } else if (raw && typeof raw === 'object') {
    const record = raw as Record<string, unknown>;
    const data = record.data;
    const dataUrl =
      typeof data === 'string'
        ? data
        : data && typeof data === 'object'
          ? (data as Record<string, unknown>).url
          : undefined;
    const candidates = [
      record.url,
      dataUrl,
      record.musicUrl,
      record.playUrl,
      record.src,
    ];
    for (const candidate of candidates) {
      if (typeof candidate === 'string' && candidate.trim()) {
        url = candidate.trim();
        break;
      }
    }
    const rawHeaders = record.headers;
    if (rawHeaders && typeof rawHeaders === 'object') {
      const collected: Record<string, string> = {};
      Object.keys(rawHeaders as Record<string, unknown>).forEach(key => {
        const value = (rawHeaders as Record<string, unknown>)[key];
        if (value !== undefined && value !== null) {
          collected[key] = String(value);
        }
      });
      if (Object.keys(collected).length > 0) headers = collected;
    }
  }
  if (!url) throw new Error('LX 音源未返回播放地址');
  if (url.startsWith('//')) url = `https:${url}`;
  if (!/^https?:\/\//i.test(url)) {
    throw new Error(`LX 音源返回的地址无效：${url.slice(0, 80)}`);
  }
  return headers ? {url, headers} : {url};
}

/**
 * 调用 LX 脚本注册的 request 处理器取链。
 * 兼容返回 string / {url} / {data:{url}} / {url, headers}。
 */
export async function resolveWithLx(
  state: LxState,
  source: string,
  musicInfo: Record<string, unknown>,
  quality = '128k',
  timeoutMs = 15000,
): Promise<LxResolvedResult> {
  const handlers = state.handlers?.request;
  const handler = Array.isArray(handlers) ? handlers[0] : undefined;
  if (typeof handler !== 'function') {
    throw new Error('LX 脚本未注册 request 处理器');
  }
  const payload = {
    source,
    action: 'musicUrl',
    info: {type: quality || '128k', musicInfo},
  };
  let raw: unknown;
  try {
    raw = await withTimeout(
      Promise.resolve().then(() => handler(payload)),
      timeoutMs,
      `LX「${state.name}」取链`,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(message || 'LX 取链失败');
  }
  const normalized = normalizeLxUrl(raw);
  return normalized.headers
    ? {url: normalized.url, headers: normalized.headers, raw}
    : {url: normalized.url, raw};
}
