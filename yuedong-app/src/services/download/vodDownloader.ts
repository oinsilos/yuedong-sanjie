/**
 * 悦动三界 · 影视 HLS(m3u8) 真实离线缓存下载器
 *
 * 目录结构（App 私有目录，无需存储权限）：
 *   DocumentDirectoryPath/悦动三界/vod/<taskId>/seg_00001.ts ...  临时分片（.part 为下载中）
 *   DocumentDirectoryPath/悦动三界/vod/<taskId>/key_<hash>.bin   AES-128 密钥（唯一 URI 仅下载一次）
 *   DocumentDirectoryPath/悦动三界/vod/<安全标题>.ts                合并后的单文件（MPEG-TS 直拼）
 *
 * 能力：
 * - master playlist（#EXT-X-STREAM-INF）自动选择 BANDWIDTH 最高的变体；
 * - media playlist 逐行解析 #EXTINF + 分片 URI，相对地址基于响应最终 URL（302 后）解析，保留 query；
 * - AES-128 加密（#EXT-X-KEY:METHOD=AES-128,URI="...",IV=0x...，支持 KEY 轮换与 METHOD=NONE）：
 *   分片先下载到 .part → 读取密钥（16 字节校验）→ crypto-js AES-CBC + PKCS7 解密 → 明文写入
 *   seg_xxxxx.ts（取消/失败不会留下半成品正式分片）；SAMPLE-AES 等其它算法明确拒绝；
 * - fMP4（#EXT-X-MAP / .m4s）明确抛出中文错误；
 * - 分片有限并发下载（默认 4，常量 VOD_SEGMENT_CONCURRENCY 可调）、进度节流（≥250ms）；
 *   某片失败立即停止调度/在途下载并 reject（保留已完成正式分片供续传）；
 *   取消（RNFS.stopDownload 覆盖所有在途 job）清理 .part 半成品并保留已完成分片与密钥；
 * - 续传：以相同 taskId 重启时，已存在且非空的分片直接跳过（已完成分片均为解密后的明文）；
 * - 加密分片解密限流（默认串行，降低 JS 线程 base64 内存峰值），各分片仍按自身 .part → 解密 → rename；
 * - 完成：按序号把分片 base64 逐片读出并写入/追加到单个 .ts，校验大小后清理临时目录。
 *
 * 说明：解析/解密/命名等纯函数不依赖 React Native，可在 Node 24 中直接导入单测；
 * react-native-fs 仅在真正执行下载时按需 require（顶层不加载原生模块）。
 */
import CryptoJS from 'crypto-js';

declare function require(name: string): unknown;

/* ============================== 公共契约 ============================== */

export interface VodDownloadInput {
  title: string;
  url: string;
  headers?: Record<string, string>;
  sub?: string;
  /** AppStore 传入的任务 id（用作临时目录名；缺省自行生成） */
  taskId?: string;
}

export interface VodDownloadProgress {
  /** 已下载字节（已完成分片大小 + 当前分片已写字节） */
  downloadedBytes: number;
  /** 总字节（仅当可确定时给出，如单分片流；未知时省略） */
  totalBytes?: number;
  /** 已完成分片数（0..segmentTotal；正在下载第 i 个 0-based 分片时也为 i） */
  segmentIndex?: number;
  /** 分片总数 */
  segmentTotal?: number;
}

export interface VodDownloadHandle {
  cancel(): void;
  /** cancel 后以 Error（message 含 'CANCEL'）reject */
  promise: Promise<{filePath: string; sizeBytes: number; fileName: string}>;
}

/* ============================== 常量与纯函数 ============================== */

export const VOD_DOWNLOAD_SUBDIR = 'vod';
export const VOD_PROGRESS_THROTTLE_MS = 250;
/** 分片下载有限并发数（4 并发显著提速且不打满连接） */
export const VOD_SEGMENT_CONCURRENCY = 4;
/** 加密分片解密并发数（串行，限制 base64 读入峰值） */
export const VOD_DECRYPT_CONCURRENCY = 1;

type ConcurrencyGate = <T>(task: () => Promise<T>) => Promise<T>;

/** 简单异步信号量：限制同时执行的任务数（槽位直接移交等待者，避免超额） */
function createConcurrencyGate(limit: number): ConcurrencyGate {
  const max = Math.max(1, Math.floor(Number.isFinite(limit) ? limit : 1));
  let active = 0;
  const waiters: Array<() => void> = [];
  const acquire = (): Promise<void> => {
    if (active < max) {
      active++;
      return Promise.resolve();
    }
    return new Promise<void>(resolve => {
      waiters.push(resolve);
    });
  };
  const release = (): void => {
    const next = waiters.shift();
    if (next) {
      // 槽位直接交给下一个等待者，active 不变
      next();
    } else {
      active--;
    }
  };
  return async function run<T>(task: () => Promise<T>): Promise<T> {
    await acquire();
    try {
      return await task();
    } finally {
      release();
    }
  };
}

/** 清理临时目录内残留的 .part 半成品（保留已完成正式分片与 key_*.bin） */
async function cleanupPartFiles(dir: string): Promise<void> {
  if (!dir) return;
  try {
    const RNFS = getRNFS();
    const items = await RNFS.readDir(dir);
    for (const item of items) {
      if (
        item &&
        typeof item.name === 'string' &&
        item.name.endsWith('.part')
      ) {
        try {
          await RNFS.unlink(item.path);
        } catch {
          // 忽略单个清理失败
        }
      }
    }
  } catch {
    // 目录为空 / 读取失败：忽略
  }
}

export class VodDownloadCancelledError extends Error {
  constructor() {
    super('CANCEL: 下载已取消');
    this.name = 'VodDownloadCancelledError';
    Object.setPrototypeOf(this, VodDownloadCancelledError.prototype);
  }
}

function cancelError(): Error {
  return new VodDownloadCancelledError();
}

function stripBom(text: string): string {
  return (text || '').replace(/^\uFEFF/, '');
}

function normalizeLines(text: string): string[] {
  return stripBom(text)
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.length > 0);
}

/**
 * 解析 HLS 属性列表（支持带引号且含逗号/等号的值，容忍空白与大小写属性名）。
 * 示例：METHOD=AES-128,URI="key.key?x=1,2",IV=0x000...1
 */
export function parseKeyAttributes(input: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const src = input || '';
  const n = src.length;
  let i = 0;
  while (i < n) {
    while (i < n && /[\s,]/.test(src[i])) i++;
    if (i >= n) break;
    const keyStart = i;
    while (i < n && /[A-Za-z0-9\-_.]/.test(src[i])) i++;
    const rawKey = src.slice(keyStart, i).trim();
    while (i < n && /\s/.test(src[i])) i++;
    if (i >= n || src[i] !== '=') {
      // 非法片段：跳到下一个逗号，避免死循环
      while (i < n && src[i] !== ',') i++;
      continue;
    }
    i++; // '='
    while (i < n && /\s/.test(src[i])) i++;
    let value = '';
    if (i < n && src[i] === '"') {
      i++;
      const vStart = i;
      while (i < n && src[i] !== '"') i++;
      value = src.slice(vStart, i);
      if (i < n && src[i] === '"') i++;
    } else {
      const vStart = i;
      while (i < n && src[i] !== ',') i++;
      value = src.slice(vStart, i).trim();
    }
    if (rawKey) attrs[rawKey.toUpperCase()] = value;
    while (i < n && src[i] !== ',') i++;
    if (i < n && src[i] === ',') i++;
  }
  return attrs;
}

/** 解析 HLS 属性列表（兼容旧调用） */
function parseAttributeList(input: string): Record<string, string> {
  return parseKeyAttributes(input);
}

/** 规范化 URL 路径中的 . / .. 片段 */
function normalizeUrlPath(path: string): string {
  const segs = (path || '/').split('/');
  const out: string[] = [];
  segs.forEach(seg => {
    if (seg === '.') return;
    if (seg === '..') {
      if (out.length > 1) out.pop();
      return;
    }
    out.push(seg);
  });
  if (out.length === 0) return '/';
  return out.join('/');
}

/**
 * 把 HLS 清单中的相对/绝对 URI 解析为绝对地址（保留 query / hash）。
 * 不依赖运行时 URL 实现（Hermes / 旧版 RN URL 对相对基准支持不一致），手写 RFC 3986 简化解析。
 */
export function resolveHlsUrl(uri: string, baseUrl: string): string {
  const raw = (uri || '').trim();
  if (!raw) return '';
  // 绝对地址（http: / https: / data: / skd: 等）原样返回
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) return raw;
  const base = (baseUrl || '').trim();
  if (!base) return raw;

  const m =
    /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/.exec(
      base,
    );
  if (!m) {
    // 非标准 base：按目录简单拼接
    const dir = base.replace(/[?#].*$/, '').replace(/\/[^/]*$/, '/');
    return `${dir}${raw.replace(/^\.?\//, '')}`;
  }
  const scheme = m[1];
  const authority = m[2];
  const basePath = m[3] || '/';

  if (raw.startsWith('//')) return `${scheme}:${raw}`;
  if (raw.startsWith('#')) return `${base.replace(/#.*$/, '')}${raw}`;
  if (raw.startsWith('?')) return `${scheme}://${authority}${basePath}${raw}`;

  let pathPart = raw;
  let suffix = '';
  const hashIdx = pathPart.indexOf('#');
  if (hashIdx >= 0) {
    suffix = pathPart.slice(hashIdx);
    pathPart = pathPart.slice(0, hashIdx);
  }
  let query = '';
  const qIdx = pathPart.indexOf('?');
  if (qIdx >= 0) {
    query = pathPart.slice(qIdx);
    pathPart = pathPart.slice(0, qIdx);
  }

  let resolvedPath: string;
  if (pathPart.startsWith('/')) {
    resolvedPath = normalizeUrlPath(pathPart);
  } else {
    const dir = basePath.endsWith('/')
      ? basePath
      : basePath.replace(/[^/]*$/, '');
    resolvedPath = normalizeUrlPath(`${dir}${pathPart}`);
  }
  return `${scheme}://${authority}${resolvedPath}${query}${suffix}`;
}

export interface HlsVariant {
  url: string;
  bandwidth: number;
  resolution?: string;
  codecs?: string;
}

export interface ParsedMasterPlaylist {
  isMaster: boolean;
  variants: HlsVariant[];
  /** BANDWIDTH 最高的变体（并列取第一个） */
  best?: HlsVariant;
}

/** 是否为 master（多码率）清单 */
export function isMasterPlaylist(text: string): boolean {
  return normalizeLines(text).some(line =>
    line.startsWith('#EXT-X-STREAM-INF'),
  );
}

/**
 * 解析 master playlist：返回全部变体及最高 BANDWIDTH 变体。
 * 相对地址基于 baseUrl（响应最终 URL）解析。
 */
export function parseMasterPlaylist(
  text: string,
  baseUrl: string,
): ParsedMasterPlaylist {
  const lines = normalizeLines(text);
  const variants: HlsVariant[] = [];
  let sawStreamInf = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.startsWith('#EXT-X-STREAM-INF')) continue;
    sawStreamInf = true;
    const attrs = parseAttributeList(
      line.includes(':') ? line.slice(line.indexOf(':') + 1) : '',
    );
    // 找到紧随其后的 URI 行（允许中间有注释，但不跨到下一条 STREAM-INF）
    let j = i + 1;
    while (
      j < lines.length &&
      lines[j].startsWith('#') &&
      !lines[j].startsWith('#EXT-X-STREAM-INF')
    ) {
      j++;
    }
    const uri = lines[j];
    if (!uri || uri.startsWith('#')) continue;
    const bwRaw = attrs.BANDWIDTH ?? attrs['AVERAGE-BANDWIDTH'] ?? '0';
    const bandwidth = Number(bwRaw);
    const variant: HlsVariant = {
      url: resolveHlsUrl(uri, baseUrl),
      bandwidth: Number.isFinite(bandwidth) && bandwidth > 0 ? bandwidth : 0,
    };
    if (attrs.RESOLUTION) variant.resolution = attrs.RESOLUTION;
    if (attrs.CODECS) variant.codecs = attrs.CODECS;
    variants.push(variant);
  }

  let best: HlsVariant | undefined;
  variants.forEach(v => {
    if (!best || v.bandwidth > best.bandwidth) best = v;
  });

  return {isMaster: sawStreamInf && variants.length > 0, variants, best};
}

/** 分片生效的 HLS 加密信息（目前仅支持 AES-128-CBC） */
export interface HlsKey {
  method: 'AES-128';
  /** 绝对密钥地址（URI 基于 playlist 最终 URL 解析） */
  uri: string;
  /** 显式 IV（32 位小写 hex）；缺省 undefined 表示按 media sequence + 分片序号 推导 */
  ivHex?: string;
}

export interface HlsSegment {
  url: string;
  /** #EXTINF 时长（秒）；缺失时为 0 */
  duration: number;
  /** 0-based 分片序号 */
  index: number;
  /** 该分片生效的加密信息（缺省表示明文分片） */
  key?: HlsKey;
  /** 该分片实际使用的 IV（32 位小写 hex；明文分片为 undefined） */
  iv?: string;
}

export interface ParsedMediaPlaylist {
  isMedia: boolean;
  segments: HlsSegment[];
  targetDuration: number;
  mediaSequence: number;
  endList: boolean;
  /** 是否存在加密分片 */
  encrypted: boolean;
}

/**
 * 解析 HLS IV：`0x...` 十六进制（大小写不敏感、自动左补零到 32 位小写 hex）。
 * 缺省/空串返回 undefined（由调用方按 media sequence 推导默认 IV）。
 */
export function parseHlsIv(raw?: string | null): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  let s = String(raw).trim();
  if (!s) return undefined;
  if (/^0x/i.test(s)) s = s.slice(2);
  if (!/^[0-9a-fA-F]{1,32}$/.test(s)) {
    throw new Error('HLS 密钥 IV 格式错误');
  }
  return s.toLowerCase().padStart(32, '0');
}

/** 默认 IV：16 字节大端整数（media sequence + 分片 0-based 序号）的小写 hex */
export function buildDefaultIvHex(
  mediaSequence: number,
  segmentIndex: number,
): string {
  const base = Number.isFinite(mediaSequence) ? Math.floor(mediaSequence) : 0;
  const idx = Number.isFinite(segmentIndex) ? Math.floor(segmentIndex) : 0;
  const seq = Math.max(0, base + idx);
  const hex = seq.toString(16);
  return (hex.length >= 32 ? hex.slice(-32) : hex.padStart(32, '0')).toLowerCase();
}

/**
 * 解析分片 IV：显式 IV 优先，否则按 HLS 规范用 (mediaSequence + segmentIndex) 作为 16 字节大端整数。
 */
export function resolveSegmentIv(
  ivHex?: string | null,
  mediaSequence = 0,
  segmentIndex = 0,
): string {
  const explicit = parseHlsIv(ivHex);
  if (explicit) return explicit;
  return buildDefaultIvHex(mediaSequence, segmentIndex);
}

/**
 * 解析 #EXT-X-KEY（入参可为属性列表或完整 tag 行）：
 * - METHOD=NONE → 返回 null（取消加密）；
 * - METHOD=AES-128 → 返回 {method, uri(绝对地址), ivHex?}；
 * - 其它算法（SAMPLE-AES 等）→ 抛出「不支持的 HLS 加密方式（XXX）」。
 */
export function parseHlsKey(
  input: string,
  baseUrl: string,
): HlsKey | null {
  const body = /^#EXT-X-KEY:/i.test((input || '').trim())
    ? input.trim().slice('#EXT-X-KEY:'.length)
    : input || '';
  const attrs = parseKeyAttributes(body);
  const method = (attrs.METHOD || '').trim().toUpperCase();
  if (!method || method === 'NONE') return null;
  if (method === 'AES-128') {
    const uriRaw = (attrs.URI || '').trim();
    if (!uriRaw) throw new Error('HLS 密钥信息缺少 URI');
    const ivHex = parseHlsIv(attrs.IV);
    return {
      method: 'AES-128',
      uri: resolveHlsUrl(uriRaw, baseUrl),
      ...(ivHex ? {ivHex} : {}),
    };
  }
  throw new Error(`不支持的 HLS 加密方式（${method}）`);
}

/**
 * 解析 media playlist（单码率分片列表）。
 * - 相对分片 URI / 密钥 URI 基于 baseUrl（302 后的最终 URL）解析，保留 query；
 * - #EXT-X-KEY 按出现顺序绑定到后续分片（支持密钥轮换与 METHOD=NONE 取消加密），
 *   每个加密分片记录 key（URI/显式 IV）与解析后的实际 IV（缺省按 media sequence+序号）；
 * - SAMPLE-AES 等不支持的加密方式明确抛错；fMP4（#EXT-X-MAP / .m4s）明确抛错。
 */
export function parseMediaPlaylist(
  text: string,
  baseUrl: string,
): ParsedMediaPlaylist {
  const lines = normalizeLines(text);
  const segments: HlsSegment[] = [];
  let targetDuration = 0;
  let mediaSequence = 0;
  let endList = false;
  let fmp4 = false;
  let currentKey: HlsKey | null = null;
  let pendingDuration: number | null = null;

  for (const line of lines) {
    if (line.startsWith('#')) {
      if (line.startsWith('#EXTINF:')) {
        const durRaw = line.slice('#EXTINF:'.length).split(',')[0];
        const dur = parseFloat(durRaw);
        pendingDuration = Number.isFinite(dur) && dur > 0 ? dur : 0;
      } else if (line.startsWith('#EXT-X-TARGETDURATION:')) {
        const v = parseFloat(line.slice('#EXT-X-TARGETDURATION:'.length));
        if (Number.isFinite(v)) targetDuration = v;
      } else if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
        const v = parseInt(line.slice('#EXT-X-MEDIA-SEQUENCE:'.length), 10);
        if (Number.isFinite(v)) mediaSequence = v;
      } else if (line.startsWith('#EXT-X-ENDLIST')) {
        endList = true;
      } else if (line.startsWith('#EXT-X-KEY:')) {
        currentKey = parseHlsKey(line, baseUrl);
      } else if (line.startsWith('#EXT-X-MAP')) {
        fmp4 = true;
      }
      continue;
    }

    // 分片 URI 行
    const pathOnly = line.split(/[?#]/)[0].toLowerCase();
    if (/\.(m4s|mp4|m4a|m4v|cmfv|cmfa)$/.test(pathOnly)) {
      fmp4 = true;
    }
    const index = segments.length;
    segments.push({
      url: resolveHlsUrl(line, baseUrl),
      duration: pendingDuration ?? 0,
      index,
      ...(currentKey ? {key: currentKey} : {}),
    });
    pendingDuration = null;
  }

  if (fmp4) {
    throw new Error('fMP4 流暂不支持离线缓存');
  }

  // media sequence 可能写在分片之后：统一在解析结束后为加密分片绑定实际 IV
  for (const seg of segments) {
    if (seg.key) {
      seg.iv = resolveSegmentIv(seg.key.ivHex, mediaSequence, seg.index);
    }
  }

  return {
    isMedia: segments.length > 0,
    segments,
    targetDuration,
    mediaSequence,
    endList,
    encrypted: segments.some(seg => !!seg.key),
  };
}

/* ============================== AES-128 解密 ============================== */

function readWordArrayByte(words: number[], index: number): number {
  return ((words[index >>> 2] ?? 0) >>> (24 - (index % 4) * 8)) & 0xff;
}

/** base64 字符串对应的字节数（空白会被忽略） */
export function base64ByteLength(base64: string): number {
  const clean = (base64 || '').replace(/\s+/g, '');
  if (!clean) return 0;
  return CryptoJS.enc.Base64.parse(clean).sigBytes;
}

/**
 * AES-128-CBC + PKCS7 解密单个 HLS 分片（crypto-js，Hermes 兼容）。
 * @param ciphertextBase64 密文分片 base64
 * @param keyBase64 16 字节密钥 base64
 * @param ivHex 16 字节 IV 的 32 位 hex（可带 0x）
 * @returns 明文 base64（PKCS7 填充已去除；密钥/IV 不匹配或填充非法时抛出中文错误）
 */
export function decryptAes128Segment(
  ciphertextBase64: string,
  keyBase64: string,
  ivHex: string,
): string {
  const cipherClean = (ciphertextBase64 || '').replace(/\s+/g, '');
  if (!cipherClean) throw new Error('加密分片内容为空');
  const keyClean = (keyBase64 || '').replace(/\s+/g, '');
  if (!keyClean) throw new Error('HLS 密钥为空');
  const keyWA = CryptoJS.enc.Base64.parse(keyClean);
  if (keyWA.sigBytes !== 16) {
    throw new Error(
      `HLS 密钥长度无效（期望 16 字节，实际 ${keyWA.sigBytes} 字节）`,
    );
  }
  const iv = parseHlsIv(ivHex);
  if (!iv) throw new Error('HLS 解密缺少 IV');
  const ciphertext = CryptoJS.enc.Base64.parse(cipherClean);
  if (ciphertext.sigBytes <= 0 || ciphertext.sigBytes % 16 !== 0) {
    throw new Error('加密分片长度无效（不是 16 字节整数倍）');
  }

  // 用 NoPadding 取出完整明文块，手动校验并去除 PKCS7 填充（便于识别密钥/IV 错误）
  let padded;
  try {
    padded = CryptoJS.AES.decrypt(
      CryptoJS.lib.CipherParams.create({ciphertext}),
      keyWA,
      {
        iv: CryptoJS.enc.Hex.parse(iv),
        mode: CryptoJS.mode.CBC,
        padding: CryptoJS.pad.NoPadding,
      },
    );
  } catch (err) {
    throw new Error(
      `AES-128 解密失败：${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const len = padded.sigBytes;
  if (len <= 0 || len % 16 !== 0) {
    throw new Error('AES-128 解密失败（密文块异常）');
  }
  const padLen = readWordArrayByte(padded.words, len - 1);
  if (padLen < 1 || padLen > 16 || padLen > len) {
    throw new Error('AES-128 解密失败（密钥或 IV 不匹配）');
  }
  for (let i = 0; i < padLen; i++) {
    if (readWordArrayByte(padded.words, len - 1 - i) !== padLen) {
      throw new Error('AES-128 解密失败（密钥或 IV 不匹配）');
    }
  }
  padded.sigBytes = len - padLen;
  return CryptoJS.enc.Base64.stringify(padded);
}

/** 密钥 URI → 稳定短哈希（临时密钥文件名 key_<hash>.bin） */
export function hashKeyUri(uri: string): string {
  const s = uri || '';
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = (Math.imul(h2 ^ c, 0x85ebca6b) + 0x27d4eb2f) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2
    .toString(16)
    .padStart(8, '0')}`;
}

/** 临时分片文件名（1-based 补零 5 位：seg_00001.ts） */
export function segmentFileName(index: number): string {
  const idx = Number.isFinite(index) && index >= 0 ? Math.floor(index) : 0;
  return `seg_${String(idx + 1).padStart(5, '0')}.ts`;
}

/** 从分片文件名反推 0-based 序号；非分片文件返回 null */
export function segmentIndexFromFileName(name: string): number | null {
  const m = /^seg_(\d{5,})\.ts$/.exec(name || '');
  if (!m) return null;
  const n = parseInt(m[1], 10);
  return Number.isFinite(n) && n > 0 ? n - 1 : null;
}

/** 过滤并排序分片文件名（按序号升序，用于合并校验） */
export function sortSegmentFileNames(names: string[]): string[] {
  return (names || [])
    .map(name => ({name, idx: segmentIndexFromFileName(name)}))
    .filter(item => item.idx !== null)
    .sort((a, b) => (a.idx as number) - (b.idx as number))
    .map(item => item.name);
}

/** 文件名清洗（替换非法字符、折叠空白、限制长度） */
export function sanitizeVodFileName(name: string): string {
  const cleaned = (name || '')
    .replace(/[\\/:*?"<>|\r\n\t]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  const sliced = cleaned.slice(0, 100).trim();
  return sliced || '未命名影视';
}

/** 临时目录名清洗（taskId 仅允许安全字符） */
export function sanitizeTaskDirName(taskId: string): string {
  const cleaned = (taskId || '')
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/^\.+/, '_')
    .slice(0, 80);
  return cleaned || `vod-${Date.now()}`;
}

/**
 * 生成最终合并文件名（含 .ts 后缀）。
 * 若 sub 提供了「标题之外的集名/副标题」，拼到标题后避免同剧不同集互相覆盖。
 */
export function buildVodOutputName(title: string, sub?: string): string {
  const rawTitle = (title || '').trim();
  const baseTitle = sanitizeVodFileName(rawTitle);
  const subText = (sub || '').trim();
  let detail = '';
  if (subText && subText !== rawTitle) {
    if (rawTitle && subText.startsWith(rawTitle)) {
      detail = subText
        .slice(rawTitle.length)
        .replace(/^[\s·\-—_/]+/, '')
        .trim();
    } else {
      detail = subText;
    }
  }
  const safeDetail = detail ? sanitizeVodFileName(detail) : '';
  const combined =
    safeDetail && !baseTitle.includes(safeDetail)
      ? `${baseTitle} ${safeDetail}`
      : baseTitle;
  return `${sanitizeVodFileName(combined)}.ts`;
}

/* ============================== RNFS 懒加载 ============================== */

let rnfsInstance: typeof import('react-native-fs') | null = null;

function getRNFS(): typeof import('react-native-fs') {
  if (!rnfsInstance) {
    rnfsInstance = require('react-native-fs') as typeof import('react-native-fs');
  }
  return rnfsInstance;
}

function getVodBaseDir(): string {
  const RNFS = getRNFS();
  const base =
    RNFS.DocumentDirectoryPath ||
    RNFS.ExternalDirectoryPath ||
    RNFS.CachesDirectoryPath ||
    '';
  return `${base}/悦动三界/${VOD_DOWNLOAD_SUBDIR}`;
}

async function ensureDirectory(dir: string): Promise<void> {
  const RNFS = getRNFS();
  try {
    const exists = await RNFS.exists(dir);
    if (!exists) {
      await RNFS.mkdir(dir);
    }
  } catch {
    // 并发创建 / 已存在：忽略
  }
}

/* ============================== 删除任务时的磁盘清理 ============================== */

/**
 * 运行中影视任务的取消器登记表（按清洗后的 taskId 索引）。
 * startVodDownload 创建句柄时登记、结算后注销；deleteVodJobArtifacts 据此先取消在途下载。
 */
const activeVodCancels = new Map<string, () => void>();

/**
 * 把候选路径规范化并限制在 vod 根目录内，防路径穿越：
 * 接受绝对路径或相对 vod 根的子路径；逐段解析 . / .. 后，
 * 若逃出 vod 根、等于 vod 根或结果为空则返回 ''。
 */
function resolvePathWithinVodBase(baseDir: string, candidate: string): string {
  const base = (baseDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const raw = (candidate || '').trim().replace(/\\/g, '/');
  if (!base || !raw) return '';
  const abs = raw.startsWith('/') ? raw : `${base}/${raw}`;
  const stack: string[] = [];
  for (const seg of abs.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (stack.length === 0) return ''; // 已到达根，禁止继续上跳
      stack.pop();
      continue;
    }
    stack.push(seg);
  }
  const resolved = `/${stack.join('/')}`;
  const basePrefix = `${base}/`;
  if (resolved === base || !resolved.startsWith(basePrefix)) return '';
  return resolved;
}

/** 判断 target 是否为 vod 根的直接子节点（单层目录/文件，拒绝嵌套或外部路径） */
function isDirectChildOfVodBase(baseDir: string, target: string): boolean {
  const base = (baseDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const rel = target.startsWith(`${base}/`)
    ? target.slice(base.length + 1)
    : '';
  return Boolean(rel) && !rel.includes('/');
}

/** deleteVodJobArtifacts 入参：结构兼容 DownloadTask（直接传任务对象也可） */
export interface VodJobArtifactsRef {
  /** 任务 id（与 vod 根下分片目录同名，如 d102；传 DownloadTask.id 也可） */
  jobId?: string;
  id?: string;
  /** 任务记录中保存的分片目录绝对路径（可选；旧数据缺省时按 jobId 推导） */
  dirPath?: string;
  /** 已完成合并文件的绝对路径（DownloadTask.filePath，vod 根下的单个 .ts） */
  filePath?: string;
}

/**
 * 删除影视任务落盘产物（下载中心删除任务时调用）。全程静默、绝不抛错，不阻断任务记录删除：
 * 1. 若同 taskId 的下载仍在运行，先取消其在途 RNFS job；
 * 2. 删除任务专属分片目录 vod/<taskId>（含 seg_*.ts / .part / key_*.bin）；
 *    显式 dirPath 仅在通过防穿越校验且为 vod 根直接子目录时采用；
 * 3. 已完成任务删除合并后的单个 .ts（filePath 指向的普通文件，同样限制在 vod 根内）。
 */
export async function deleteVodJobArtifacts(
  ref?: VodJobArtifactsRef | null,
): Promise<void> {
  try {
    const r = ref ?? {};
    const rawId = String(r.jobId ?? r.id ?? '').trim();
    const safeId = rawId ? sanitizeTaskDirName(rawId) : '';

    if (safeId) {
      const cancel = activeVodCancels.get(safeId);
      if (cancel) {
        try {
          cancel();
        } catch {
          // 取消失败不影响后续删除
        }
        activeVodCancels.delete(safeId);
      }
    }

    const RNFS = getRNFS();
    const baseDir = getVodBaseDir();
    if (!baseDir) return;

    // 1) 分片目录：显式 dirPath 优先（严格校验），否则按 taskId 推导 vod/<taskId>
    let dirTarget = '';
    const explicitDir = String(r.dirPath ?? '').trim();
    if (explicitDir) {
      const inside = resolvePathWithinVodBase(baseDir, explicitDir);
      if (inside && isDirectChildOfVodBase(baseDir, inside)) {
        dirTarget = inside;
      }
    }
    if (!dirTarget && safeId) {
      const derived = resolvePathWithinVodBase(baseDir, safeId);
      if (derived && isDirectChildOfVodBase(baseDir, derived)) {
        dirTarget = derived;
      }
    }
    if (dirTarget) {
      try {
        if (await RNFS.exists(dirTarget)) {
          // RNFS.unlink 在 Android/iOS 均递归删除目录及其内部文件
          await RNFS.unlink(dirTarget);
        }
      } catch {
        // 目录删除失败静默（可能已被取消/完成流程清理）
      }
    }

    // 2) 合并后的单文件（已完成任务）：只删除 vod 根内的普通文件，目录一律不碰
    const filePath = String(r.filePath ?? '').trim();
    if (filePath) {
      const fileTarget = resolvePathWithinVodBase(baseDir, filePath);
      if (
        fileTarget &&
        isDirectChildOfVodBase(baseDir, fileTarget) &&
        fileTarget !== dirTarget
      ) {
        try {
          if (await RNFS.exists(fileTarget)) {
            let isFile = true;
            try {
              const st = await RNFS.stat(fileTarget);
              isFile = typeof st.isFile === 'function' ? st.isFile() : true;
            } catch {
              // 取不到 stat 时按文件处理（unlink 对异常类型会抛错，外层静默）
              isFile = true;
            }
            if (isFile) await RNFS.unlink(fileTarget);
          }
        } catch {
          // 文件删除失败静默
        }
      }
    }
  } catch {
    // 兜底：清理失败绝不阻断 UI 删除任务记录
  }
}

/* ============================== 播放列表拉取 ============================== */

async function fetchPlaylistText(
  url: string,
  headers: Record<string, string> | undefined,
  signal: AbortSignal,
): Promise<{text: string; finalUrl: string}> {
  const hasHeaders = !!headers && Object.keys(headers).length > 0;
  const mergedHeaders: Record<string, string> = {
    Accept: '*/*',
    ...(hasHeaders ? headers : {}),
  };
  const res = await fetch(url, {
    method: 'GET',
    headers: mergedHeaders,
    redirect: 'follow',
    signal,
  });
  if (!res.ok) {
    throw new Error(`播放列表请求失败（HTTP ${res.status}）`);
  }
  const text = await res.text();
  const finalUrl =
    res.url && /^https?:\/\//i.test(res.url) ? res.url : url;
  return {text, finalUrl};
}

/**
 * 跟随 master -> media 解析出最终分片列表。
 * 相对路径基于每层响应的最终 URL（含 302 重定向后地址）解析。
 */
async function resolveMediaPlaylist(
  inputUrl: string,
  headers: Record<string, string> | undefined,
  signal: AbortSignal,
  isCancelled: () => boolean,
): Promise<{segments: HlsSegment[]; playlistUrl: string}> {
  let currentUrl = inputUrl;
  for (let depth = 0; depth < 4; depth++) {
    if (isCancelled()) throw cancelError();
    const {text, finalUrl} = await fetchPlaylistText(
      currentUrl,
      headers,
      signal,
    );
    if (isCancelled()) throw cancelError();
    const cleanText = stripBom(text).trimStart();
    if (!cleanText.startsWith('#EXTM3U')) {
      throw new Error('不是有效的 HLS 播放列表（缺少 #EXTM3U）');
    }
    if (isMasterPlaylist(cleanText)) {
      const master = parseMasterPlaylist(cleanText, finalUrl);
      if (!master.best) {
        throw new Error('主播放列表中未找到可用清晰度');
      }
      currentUrl = master.best.url;
      continue;
    }
    const media = parseMediaPlaylist(cleanText, finalUrl);
    if (media.segments.length === 0) {
      throw new Error('播放列表中没有可下载的分片');
    }
    return {segments: media.segments, playlistUrl: finalUrl};
  }
  throw new Error('播放列表嵌套层级过深，无法解析');
}

/* ============================== 单分片下载 ============================== */

async function downloadSegment(options: {
  url: string;
  partPath: string;
  finalPath: string;
  headers?: Record<string, string>;
  isCancelled: () => boolean;
  addJobId: (jobId: number) => void;
  removeJobId: (jobId: number) => void;
  onProgress?: (bytesWritten: number, contentLength: number) => void;
  /** AES-128 加密分片：下载完成后先解密再落成正式分片 */
  encryption?: {ivHex: string; getKeyBase64: () => Promise<string>} | null;
  /** 解密限流门（避免多片 base64 同时读入 JS 线程） */
  withDecryptSlot?: ConcurrencyGate;
}): Promise<number> {
  const {
    url,
    partPath,
    finalPath,
    headers,
    isCancelled,
    addJobId,
    removeJobId,
    onProgress,
    encryption,
    withDecryptSlot,
  } = options;
  const RNFS = getRNFS();
  const hasHeaders = !!headers && Object.keys(headers).length > 0;

  // 清理可能残留的 .part（上次取消 / 中断留下的半截文件）
  try {
    if (await RNFS.exists(partPath)) {
      await RNFS.unlink(partPath);
    }
  } catch {
    // 忽略清理失败
  }
  if (isCancelled()) throw cancelError();

  const job = RNFS.downloadFile({
    fromUrl: url,
    toFile: partPath,
    headers: hasHeaders ? headers : undefined,
    progressInterval: 300,
    connectionTimeout: 20000,
    readTimeout: 30000,
    progress: res => {
      if (isCancelled() || !onProgress) return;
      onProgress(res.bytesWritten || 0, res.contentLength || 0);
    },
  });
  addJobId(job.jobId);
  let result: {statusCode: number; bytesWritten: number};
  try {
    if (isCancelled()) {
      try {
        RNFS.stopDownload(job.jobId);
      } catch {
        // 忽略取消失败
      }
      throw cancelError();
    }
    result = await job.promise;
  } catch (err) {
    if (isCancelled()) throw cancelError();
    throw err instanceof Error ? err : new Error(String(err));
  } finally {
    removeJobId(job.jobId);
  }
  if (isCancelled()) throw cancelError();

  if (!result || result.statusCode < 200 || result.statusCode >= 300) {
    try {
      if (await RNFS.exists(partPath)) await RNFS.unlink(partPath);
    } catch {
      // 忽略清理失败
    }
    throw new Error(
      `分片下载失败（HTTP ${result ? result.statusCode : '未知'}）`,
    );
  }

  let decryptedSizeHint = 0;
  if (encryption) {
    if (isCancelled()) throw cancelError();
    const withSlot: ConcurrencyGate =
      withDecryptSlot ?? (async task => task());
    try {
      const keyBase64 = await encryption.getKeyBase64();
      if (isCancelled()) throw cancelError();
      const decrypted = await withSlot(async () => {
        if (isCancelled()) throw cancelError();
        const cipherBase64 = await RNFS.readFile(partPath, 'base64');
        if (!cipherBase64) throw new Error('加密分片内容为空');
        const plainBase64 = decryptAes128Segment(
          cipherBase64,
          keyBase64,
          encryption.ivHex,
        );
        const hint = base64ByteLength(plainBase64);
        if (hint <= 0) {
          throw new Error('解密后的分片为空');
        }
        if (isCancelled()) throw cancelError();
        // 明文覆盖写回 .part，随后再 rename 为正式分片（正式分片只可能是完整明文）
        try {
          await RNFS.writeFile(partPath, plainBase64, 'base64');
        } catch (err) {
          throw new Error(
            `写入解密分片失败：${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
        if (isCancelled()) throw cancelError();
        return hint;
      });
      decryptedSizeHint = decrypted;
    } catch (err) {
      // 密钥获取/解密失败或取消：清理 .part，不留下半成品正式分片
      try {
        if (await RNFS.exists(partPath)) await RNFS.unlink(partPath);
      } catch {
        // 忽略清理失败
      }
      throw err instanceof Error ? err : new Error(String(err));
    }
  }

  // 重命名为正式分片（仅成功后落成 seg_xxxxx.ts，保证续传校验可靠）
  try {
    if (await RNFS.exists(finalPath)) {
      await RNFS.unlink(finalPath);
    }
    await RNFS.moveFile(partPath, finalPath);
  } catch (err) {
    throw new Error(
      `分片保存失败：${err instanceof Error ? err.message : String(err)}`,
    );
  }

  let size = 0;
  try {
    const stat = await RNFS.stat(finalPath);
    size = Number(stat.size) || 0;
  } catch {
    size = 0;
  }
  if (!(size > 0)) {
    size =
      decryptedSizeHint > 0
        ? decryptedSizeHint
        : Number(result.bytesWritten) || 0;
  }
  if (!(size > 0)) {
    try {
      await RNFS.unlink(finalPath);
    } catch {
      // 忽略
    }
    throw new Error('分片内容为空（可能被源站拒绝）');
  }
  return size;
}

/** 下载 HLS 密钥文件（16 字节二进制）到 key_<hash>.bin */
async function downloadKeyFile(options: {
  url: string;
  partPath: string;
  finalPath: string;
  headers?: Record<string, string>;
  isCancelled: () => boolean;
  addJobId: (jobId: number) => void;
  removeJobId: (jobId: number) => void;
}): Promise<void> {
  const {url, partPath, finalPath, headers, isCancelled, addJobId, removeJobId} =
    options;
  const RNFS = getRNFS();
  const hasHeaders = !!headers && Object.keys(headers).length > 0;
  try {
    if (await RNFS.exists(partPath)) {
      await RNFS.unlink(partPath);
    }
  } catch {
    // 忽略清理失败
  }
  if (isCancelled()) throw cancelError();

  const job = RNFS.downloadFile({
    fromUrl: url,
    toFile: partPath,
    headers: hasHeaders ? headers : undefined,
    progressInterval: 500,
    connectionTimeout: 20000,
    readTimeout: 30000,
  });
  addJobId(job.jobId);
  let result: {statusCode: number; bytesWritten: number};
  try {
    if (isCancelled()) {
      try {
        RNFS.stopDownload(job.jobId);
      } catch {
        // 忽略取消失败
      }
      throw cancelError();
    }
    result = await job.promise;
  } catch (err) {
    if (isCancelled()) throw cancelError();
    throw new Error(
      `HLS 密钥下载失败：${err instanceof Error ? err.message : String(err)}`,
    );
  } finally {
    removeJobId(job.jobId);
  }
  if (isCancelled()) throw cancelError();

  if (!result || result.statusCode < 200 || result.statusCode >= 300) {
    try {
      if (await RNFS.exists(partPath)) await RNFS.unlink(partPath);
    } catch {
      // 忽略清理失败
    }
    throw new Error(
      `HLS 密钥下载失败（HTTP ${result ? result.statusCode : '未知'}）`,
    );
  }

  try {
    if (await RNFS.exists(finalPath)) {
      await RNFS.unlink(finalPath);
    }
    await RNFS.moveFile(partPath, finalPath);
  } catch (err) {
    throw new Error(
      `HLS 密钥保存失败：${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/* ============================== 主入口 ============================== */

/**
 * 启动（或续传）影视 HLS 离线缓存。
 * 通过 cancel() 取消：立即停止当前 RNFS 下载并 reject（Error message 含 'CANCEL'），
 * 已完成分片保留在临时目录，之后以相同 taskId 再次调用 startVodDownload 会跳过已完成分片。
 */
export function startVodDownload(
  input: VodDownloadInput,
  onProgress: (p: VodDownloadProgress) => void,
): VodDownloadHandle {
  let cancelled = false;
  /** 所有在途 RNFS 下载 job（分片下载 + 密钥下载），取消/失败时统一停止 */
  const activeJobIds = new Set<number>();
  let abortController: AbortController | null = null;

  const addActiveJob = (jobId: number): void => {
    if (jobId >= 0) activeJobIds.add(jobId);
  };
  const removeActiveJob = (jobId: number): void => {
    activeJobIds.delete(jobId);
  };
  const stopActiveJobs = (): void => {
    if (activeJobIds.size === 0) return;
    const ids = [...activeJobIds];
    activeJobIds.clear();
    ids.forEach(id => {
      try {
        getRNFS().stopDownload(id);
      } catch {
        // 忽略取消失败
      }
    });
  };

  const taskId = sanitizeTaskDirName(
    input.taskId || `vod-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
  );
  const outputName = buildVodOutputName(input.title, input.sub);

  const promise = (async (): Promise<{
    filePath: string;
    sizeBytes: number;
    fileName: string;
  }> => {
    let taskDir = '';
    try {
    if (!input.url) throw new Error('缺少影视缓存地址');
    if (cancelled) throw cancelError();

    const RNFS = getRNFS();
    const baseDir = getVodBaseDir();
    taskDir = `${baseDir}/${taskId}`;
    await ensureDirectory(baseDir);
    await ensureDirectory(taskDir);
    if (cancelled) throw cancelError();

    // 清理上次异常中断残留的 .part 临时文件（不影响已完成分片）
    await cleanupPartFiles(taskDir);
    if (cancelled) throw cancelError();

    // 拉取并解析播放列表（master -> 最高码率 media；不支持的加密方式 / fMP4 在此抛错）
    abortController = new AbortController();
    let segments: HlsSegment[];
    try {
      const resolved = await resolveMediaPlaylist(
        input.url,
        input.headers,
        abortController.signal,
        () => cancelled,
      );
      segments = resolved.segments;
    } catch (err) {
      if (cancelled) throw cancelError();
      throw err instanceof Error ? err : new Error(String(err));
    }
    if (cancelled) throw cancelError();

    const segmentTotal = segments.length;
    const segPaths: string[] = [];
    for (let i = 0; i < segmentTotal; i++) {
      segPaths.push(`${taskDir}/${segmentFileName(i)}`);
    }

    let lastEmit = 0;
    const emit = (p: VodDownloadProgress, force = false): void => {
      if (cancelled) return;
      const now = Date.now();
      if (!force && now - lastEmit < VOD_PROGRESS_THROTTLE_MS) return;
      lastEmit = now;
      try {
        onProgress(p);
      } catch {
        // 回调异常不影响下载
      }
    };

    // 加密 HLS：唯一 key URI 仅下载一次（taskDir/key_<hash>.bin 可跨续传复用）；
    // 并发分片同时请求同一 key 时复用同一个在途 Promise，避免重复下载竞态
    const keyBase64Cache = new Map<string, string>();
    const keyPromiseCache = new Map<string, Promise<string>>();
    const loadKeyBase64 = async (keyUri: string): Promise<string> => {
      const cached = keyBase64Cache.get(keyUri);
      if (cached) return cached;
      if (cancelled) throw cancelError();

      // data: URI（内联密钥）
      if (/^data:/i.test(keyUri)) {
        const comma = keyUri.indexOf(',');
        const meta = comma >= 0 ? keyUri.slice(5, comma) : '';
        const payload = comma >= 0 ? keyUri.slice(comma + 1) : '';
        const b64 = /;base64/i.test(meta) ? payload.replace(/\s+/g, '') : '';
        if (!b64) throw new Error('HLS 密钥 data URI 无法解析');
        const bytes = base64ByteLength(b64);
        if (bytes !== 16) {
          throw new Error(
            `HLS 密钥长度无效（期望 16 字节，实际 ${bytes} 字节）`,
          );
        }
        keyBase64Cache.set(keyUri, b64);
        return b64;
      }

      const keyFile = `${taskDir}/key_${hashKeyUri(keyUri)}.bin`;
      let keyBase64 = '';
      try {
        if (await RNFS.exists(keyFile)) {
          const st = await RNFS.stat(keyFile);
          if ((Number(st.size) || 0) > 0) {
            keyBase64 = await RNFS.readFile(keyFile, 'base64');
          }
        }
      } catch {
        keyBase64 = '';
      }
      if (keyBase64 && base64ByteLength(keyBase64) !== 16) {
        // 旧密钥文件内容不合法：删除后重新下载
        try {
          await RNFS.unlink(keyFile);
        } catch {
          // 忽略清理失败
        }
        keyBase64 = '';
      }
      if (!keyBase64) {
        if (cancelled) throw cancelError();
        await downloadKeyFile({
          url: keyUri,
          partPath: `${keyFile}.part`,
          finalPath: keyFile,
          headers: input.headers,
          isCancelled: () => cancelled,
          addJobId: addActiveJob,
          removeJobId: removeActiveJob,
        });
        if (cancelled) throw cancelError();
        try {
          keyBase64 = await RNFS.readFile(keyFile, 'base64');
        } catch (err) {
          throw new Error(
            `读取 HLS 密钥失败：${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }
      const bytes = base64ByteLength(keyBase64);
      if (bytes !== 16) {
        try {
          if (await RNFS.exists(keyFile)) await RNFS.unlink(keyFile);
        } catch {
          // 忽略清理失败
        }
        throw new Error(
          `HLS 密钥长度无效（期望 16 字节，实际 ${bytes} 字节）`,
        );
      }
      keyBase64Cache.set(keyUri, keyBase64);
      return keyBase64;
    };
    const ensureKeyBase64 = (keyUri: string): Promise<string> => {
      const cached = keyBase64Cache.get(keyUri);
      if (cached) return Promise.resolve(cached);
      const inflight = keyPromiseCache.get(keyUri);
      if (inflight) return inflight;
      let task: Promise<string>;
      task = loadKeyBase64(keyUri).finally(() => {
        if (keyPromiseCache.get(keyUri) === task) {
          keyPromiseCache.delete(keyUri);
        }
      });
      keyPromiseCache.set(keyUri, task);
      return task;
    };

    // 续传：已有且非空的分片跳过，并计入已下载字节
    let completedBytes = 0;
    let completedCount = 0;
    /** 各在途分片已写字节（并发下载时聚合进 downloadedBytes） */
    const inflightBytes = new Map<number, number>();
    const inFlightTotal = (): number => {
      let sum = 0;
      inflightBytes.forEach(v => {
        sum += v;
      });
      return sum;
    };
    const segmentSizes: number[] = new Array(segmentTotal).fill(0);
    for (let i = 0; i < segmentTotal; i++) {
      try {
        if (await RNFS.exists(segPaths[i])) {
          const stat = await RNFS.stat(segPaths[i]);
          const size = Number(stat.size) || 0;
          if (size > 0) {
            segmentSizes[i] = size;
            completedBytes += size;
            completedCount++;
          }
        }
      } catch {
        // 单个校验失败按未下载处理
      }
      if (cancelled) throw cancelError();
    }
    emit(
      {
        downloadedBytes: completedBytes,
        segmentIndex: completedCount,
        segmentTotal,
      },
      true,
    );

    // 有限并发下载缺失分片：每片先写自己的 .part → （加密片）解密/校验 → rename 为 seg_xxxxx.ts；
    // 某片失败立即停止调度其它未开始分片并停止在途下载，已完成正式分片保留供重试续传。
    const decryptGate = createConcurrencyGate(VOD_DECRYPT_CONCURRENCY);
    let nextSegmentIndex = 0;
    let firstError: Error | null = null;

    const worker = async (): Promise<void> => {
      while (true) {
        if (cancelled || firstError) return;
        const i = nextSegmentIndex;
        nextSegmentIndex++;
        if (i >= segmentTotal) return;
        if (segmentSizes[i] > 0) continue; // 续传跳过已完成分片（均为解密后的明文）

        const seg = segments[i];
        let encryption: {
          ivHex: string;
          getKeyBase64: () => Promise<string>;
        } | null = null;
        if (seg.key && seg.iv) {
          const keyUri = seg.key.uri;
          const ivHex = seg.iv;
          encryption = {
            ivHex,
            getKeyBase64: () => ensureKeyBase64(keyUri),
          };
        }
        try {
          const size = await downloadSegment({
            url: seg.url,
            partPath: `${segPaths[i]}.part`,
            finalPath: segPaths[i],
            headers: input.headers,
            isCancelled: () => cancelled,
            addJobId: addActiveJob,
            removeJobId: removeActiveJob,
            encryption,
            withDecryptSlot: decryptGate,
            onProgress: (bytesWritten, contentLength) => {
              if (cancelled || segmentSizes[i] > 0) return;
              inflightBytes.set(i, bytesWritten);
              emit({
                downloadedBytes: completedBytes + inFlightTotal(),
                ...(segmentTotal === 1 && contentLength > 0
                  ? {totalBytes: contentLength}
                  : {}),
                segmentIndex: completedCount,
                segmentTotal,
              });
            },
          });
          if (cancelled) return;
          inflightBytes.delete(i);
          segmentSizes[i] = size;
          completedBytes += size;
          completedCount++;
          emit(
            {
              downloadedBytes: completedBytes + inFlightTotal(),
              segmentIndex: completedCount,
              segmentTotal,
            },
            true,
          );
        } catch (err) {
          inflightBytes.delete(i);
          if (cancelled) return;
          if (!firstError) {
            firstError = err instanceof Error ? err : new Error(String(err));
            // 某片失败：立即停止其它在途下载且不再调度未开始分片；
            // 已完成正式分片保留在临时目录供相同 taskId 续传。
            stopActiveJobs();
          }
          return;
        }
      }
    };

    const workerCount = Math.min(
      VOD_SEGMENT_CONCURRENCY,
      Math.max(1, segmentTotal),
    );
    const workers: Array<Promise<void>> = [];
    for (let w = 0; w < workerCount; w++) {
      workers.push(worker());
    }
    await Promise.all(workers);
    if (cancelled) throw cancelError();
    if (firstError) throw firstError;

    if (completedCount < segmentTotal) {
      throw new Error('分片下载不完整，请重试续传');
    }

    // 合并：按序号逐片以 base64 读取并写入 / 追加到单个 .ts 文件（MPEG-TS 可直接拼接）
    const outPath = `${baseDir}/${outputName}`;
    if (cancelled) throw cancelError();
    try {
      if (await RNFS.exists(outPath)) {
        await RNFS.unlink(outPath);
      }
    } catch {
      // 忽略旧文件清理失败
    }

    for (let i = 0; i < segmentTotal; i++) {
      if (cancelled) throw cancelError();
      let b64 = '';
      try {
        b64 = await RNFS.readFile(segPaths[i], 'base64');
      } catch (err) {
        throw new Error(
          `读取分片 ${i + 1} 失败：${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
      if (!b64) {
        throw new Error(`分片 ${i + 1} 内容为空，无法合并`);
      }
      if (i === 0) {
        await RNFS.writeFile(outPath, b64, 'base64');
      } else {
        await RNFS.appendFile(outPath, b64, 'base64');
      }
    }
    if (cancelled) throw cancelError();

    let sizeBytes = 0;
    try {
      const stat = await RNFS.stat(outPath);
      sizeBytes = Number(stat.size) || 0;
    } catch {
      sizeBytes = 0;
    }
    if (!(sizeBytes > 0)) {
      try {
        await RNFS.unlink(outPath);
      } catch {
        // 忽略
      }
      throw new Error('合并后的文件为空，缓存失败');
    }

    // 成功后清理临时分片目录（失败 / 取消路径不会走到这里，分片会保留用于续传）
    try {
      await RNFS.unlink(taskDir);
    } catch {
      // 清理失败不影响已生成文件
    }

    emit(
      {
        downloadedBytes: sizeBytes,
        totalBytes: sizeBytes,
        segmentIndex: segmentTotal,
        segmentTotal,
      },
      true,
    );

    return {filePath: outPath, sizeBytes, fileName: outputName};
    } catch (err) {
      // 取消 / 某片失败：停止所有在途 job，清理 .part 半成品；
      // 已完成正式分片与 key_*.bin 保留，供相同 taskId 再次续传
      stopActiveJobs();
      await cleanupPartFiles(taskDir);
      throw err;
    }
  })();

  // 调用方可能只关心取消/暂停而忽略 rejection，附挂空 catch 避免未处理拒绝告警
  promise.catch(() => undefined);

  const cancel = (): void => {
    if (cancelled) return;
    cancelled = true;
    try {
      abortController?.abort();
    } catch {
      // 忽略 abort 失败
    }
    // 停止所有在途 RNFS 下载（并发分片 + 密钥）
    stopActiveJobs();
  };

  // 登记取消器供 deleteVodJobArtifacts 按 taskId 先取消在途任务；结算后自动注销
  activeVodCancels.set(taskId, cancel);
  promise
    .catch(() => undefined)
    .finally(() => {
      if (activeVodCancels.get(taskId) === cancel) {
        activeVodCancels.delete(taskId);
      }
    });

  return {
    promise,
    cancel,
  };
}
