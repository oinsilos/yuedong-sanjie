/**
 * 悦动三界 · 下载命名与格式化纯函数
 * 与 Web 版 app-ui/scripts/features.js 的 fileName(song, settings) 规则保持一致；
 * 不依赖 react-native / RNFS，可在 Node 中直接单测。
 */
import type {DownloadNaming} from '../../types';

export interface NamedSong {
  title?: string;
  artist?: string;
}

/** 非法文件名字符替换为下划线（与 Web 版一致：\ / : * ? " < > |） */
export function buildFileName(
  song: NamedSong,
  naming: DownloadNaming = 'title-artist',
): string {
  const safe = (v: string | undefined, fallback: string): string =>
    (v || fallback).replace(/[\\/:*?"<>|]/g, '_');
  const t = safe(song.title, '未知歌曲');
  const a = safe(song.artist, '未知艺术家');
  if (naming === 'artist-title') return `${a} - ${t}`;
  if (naming === 'title') return t;
  return `${t} - ${a}`;
}

/** 通用文件名清洗：替换非法字符、折叠空白、限制长度 */
export function sanitizeFileName(name: string): string {
  const cleaned = (name || '')
    .replace(/[\\/:*?"<>|\r\n\t]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  const sliced = cleaned.slice(0, 120).trim();
  return sliced || '未命名';
}

/** 保留扩展名、仅清洗主文件名 */
export function safeFileName(fileName: string): string {
  const match = /(\.[A-Za-z0-9]{1,5})$/.exec(fileName || '');
  const ext = match ? match[1] : '';
  const base = ext ? fileName.slice(0, -ext.length) : fileName || '';
  return `${sanitizeFileName(base)}${ext}`;
}

/** 去掉最后一个扩展名 */
export function stripExt(fileName: string): string {
  return (fileName || '').replace(/\.[^./\\]+$/, '');
}

const AUDIO_EXTS = ['.mp3', '.flac', '.m4a', '.aac', '.ogg', '.wav', '.opus'];

/** 推断音频扩展名：优先 URL 路径后缀，其次按音质兜底 */
export function audioExtFromUrl(url: string | undefined, quality?: string): string {
  if (url) {
    const path = url.split(/[?#]/)[0].toLowerCase();
    for (const ext of AUDIO_EXTS) {
      if (path.endsWith(ext)) return ext;
    }
  }
  const q = (quality ?? '').toLowerCase();
  if (q === '无损' || q === 'flac' || q === 'super' || q === 'lossless') {
    return '.flac';
  }
  return '.mp3';
}

/** 音质展示文案（兼容设置中文值与插件英文值） */
export function qualityLabel(quality?: string): string {
  const q = (quality ?? '').toLowerCase();
  if (q === 'flac24bit' || q === 'hires' || q === 'master') {
    return 'FLAC 24bit';
  }
  if (q === '无损' || q === 'flac' || q === 'super' || q === 'lossless') {
    return 'FLAC 无损';
  }
  if (q === '较高' || q === '320k' || q === 'high' || q === '192k') {
    return '320K MP3';
  }
  return '128K AAC';
}

/** 字节数 -> 人类可读体积 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`;
  }
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** 字节/秒 -> 速率文本 */
export function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 KB/s';
  if (bytesPerSec < 1024) return `${Math.round(bytesPerSec)} B/s`;
  if (bytesPerSec < 1024 * 1024) {
    return `${(bytesPerSec / 1024).toFixed(0)} KB/s`;
  }
  return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
}

/** UTF-8 字节长度（用于 txt 体积展示） */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (const ch of text || '') {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp < 0x80) bytes += 1;
    else if (cp < 0x800) bytes += 2;
    else if (cp < 0x10000) bytes += 3;
    else bytes += 4;
  }
  return bytes;
}

/* ============================== 下载任务 id 纯函数 ============================== */

/** 解析任务 id 中的 d<数字> 序号；非 dN 形式返回 0 */
export function taskIdSeq(id: string): number {
  const match = /^d(\d+)$/.exec(id || '');
  if (!match) return 0;
  const n = Number(match[1]);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** 基于现有全部 id 计算下一个安全序号：max(100, seqHint, 现有 d<N> 最大值 + 1) */
export function nextTaskSeq(
  existingIds: Iterable<string>,
  seqHint = 100,
): number {
  let next = Math.max(100, seqHint);
  for (const id of existingIds) {
    const seq = taskIdSeq(id);
    if (seq >= next) next = seq + 1;
  }
  return next;
}

/**
 * 分配唯一任务 id：`d<seq>`。
 * 序号从 max(100, seqHint, 现有 d<N> 最大值 + 1) 起步，并循环跳过任何已占用 id。
 */
export function allocateTaskId(
  existingIds: Iterable<string>,
  seqHint = 100,
): {id: string; nextSeq: number} {
  const used = new Set<string>(existingIds);
  let seq = nextTaskSeq(used, seqHint);
  let id = `d${seq}`;
  while (used.has(id)) {
    seq += 1;
    id = `d${seq}`;
  }
  return {id, nextSeq: seq + 1};
}

/**
 * 修复持久化任务中的重复 id（历史 bug 导致两个任务同为 d100）：
 * 同一 id 多条时，优先让带 filePath / sizeBytes 的完成项保留原 id（不丢已下载文件信息），
 * 其余重复项按出现顺序重新分配唯一 id；所有任务均保留。
 */
export function dedupeTaskIds<
  T extends {
    id: string;
    status?: string;
    filePath?: string;
    sizeBytes?: number;
  },
>(tasks: T[], seqHint = 100): {tasks: T[]; nextSeq: number} {
  const groups = new Map<string, number[]>();
  tasks.forEach((t, i) => {
    const list = groups.get(t.id);
    if (list) list.push(i);
    else groups.set(t.id, [i]);
  });

  const keepIndex = new Set<number>();
  const duplicateIndexes: number[] = [];
  groups.forEach(indexes => {
    if (indexes.length === 1) {
      keepIndex.add(indexes[0]);
      return;
    }
    let best = indexes[0];
    let bestScore = -1;
    indexes.forEach(i => {
      const t = tasks[i];
      let score = 0;
      if (t.status === 'done') score += 4;
      if (t.filePath) score += 4;
      if (typeof t.sizeBytes === 'number' && t.sizeBytes > 0) score += 1;
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    });
    keepIndex.add(best);
    indexes.forEach(i => {
      if (i !== best) duplicateIndexes.push(i);
    });
  });

  const used = new Set<string>(tasks.map(t => t.id));
  let cursor = nextTaskSeq(used, seqHint);
  const result = tasks.slice();
  duplicateIndexes
    .sort((a, b) => a - b)
    .forEach(i => {
      const alloc = allocateTaskId(used, cursor);
      cursor = alloc.nextSeq;
      used.add(alloc.id);
      result[i] = {...tasks[i], id: alloc.id};
    });
  const nextSeq = nextTaskSeq(used, Math.max(seqHint, cursor));
  return {tasks: result, nextSeq};
}

/* ============================== 断点续传纯函数 ============================== */

/** Content-Range 响应头解析结果 */
export interface ContentRangeInfo {
  /** 起始字节（含） */
  start?: number;
  /** 结束字节（含） */
  end?: number;
  /** 资源总大小（'*' 或缺省时为 undefined） */
  total?: number;
  /** 416 Range Not Satisfiable（bytes * /total） */
  unsatisfied?: boolean;
}

/** 解析 Content-Range（如 bytes 0-1/123456、bytes 星号/1234）；无法解析返回 null */
export function parseContentRange(
  value?: string | null,
): ContentRangeInfo | null {
  if (!value) return null;
  const text = String(value).trim();
  const m = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(text);
  if (m) {
    const total = m[3] === '*' ? undefined : Number(m[3]);
    return {
      start: Number(m[1]),
      end: Number(m[2]),
      ...(total !== undefined && Number.isFinite(total)
        ? {total: Math.max(0, total)}
        : {}),
    };
  }
  const u = /^bytes\s+\*\/(\d+)$/i.exec(text);
  if (u) {
    const total = Number(u[1]);
    return Number.isFinite(total)
      ? {unsatisfied: true, total: Math.max(0, total)}
      : {unsatisfied: true};
  }
  return null;
}

/** 大小写不敏感读取响应头（RNFS begin 回调返回的 headers 键名大小写不固定） */
export function getHeaderIgnoreCase(
  headers: Record<string, string> | undefined | null,
  name: string,
): string | undefined {
  if (!headers) return undefined;
  const target = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === target) return headers[key];
  }
  return undefined;
}

export interface ByteRange {
  start: number;
  /** 闭区间结束字节 */
  end: number;
}

/**
 * 计算下一个分块区间 [start, end]（闭区间）。
 * total <= 0 表示文件总大小未知（按 chunkSize 递进，由调用方按短读判断结束）；
 * 已到末尾（start >= total）返回 null。
 */
export function nextByteRange(
  offset: number,
  total: number,
  chunkSize: number,
): ByteRange | null {
  const start = Math.max(0, Math.floor(offset));
  const size = Math.max(1, Math.floor(chunkSize));
  if (total > 0 && start >= total) return null;
  const end =
    total > 0 ? Math.min(start + size - 1, total - 1) : start + size - 1;
  return {start, end};
}

/** 规划从 offset 到 total 的全部分块区间（total<=0 时仅返回首块，用于未知大小场景） */
export function planByteRanges(
  offset: number,
  total: number,
  chunkSize: number,
): ByteRange[] {
  const ranges: ByteRange[] = [];
  let cursor = Math.max(0, Math.floor(offset));
  const first = nextByteRange(cursor, total, chunkSize);
  if (!first) return ranges;
  ranges.push(first);
  if (!(total > 0)) return ranges;
  cursor = first.end + 1;
  while (cursor < total) {
    const next = nextByteRange(cursor, total, chunkSize);
    if (!next) break;
    ranges.push(next);
    cursor = next.end + 1;
  }
  return ranges;
}

export type AudioResumeMode = 'fresh' | 'resume' | 'complete';

export interface AudioResumePlan {
  mode: AudioResumeMode;
  /** 开始下载的字节偏移（fresh 为 0；resume/complete 为 .part 大小） */
  offset: number;
}

/**
 * 根据已有 .part 大小与已知总大小决定进入分支：
 * - 无 .part / 总大小已知且 .part 反而更大（损坏）：fresh 从头写
 * - .part 已等于总大小：complete 直接重命名完成
 * - 其余：resume 从 .part 末尾续传（总大小未知时也按续传处理）
 */
export function planAudioResume(
  partBytes: number,
  totalBytes: number,
): AudioResumePlan {
  const part =
    Number.isFinite(partBytes) && partBytes > 0 ? Math.floor(partBytes) : 0;
  const total =
    Number.isFinite(totalBytes) && totalBytes > 0 ? Math.floor(totalBytes) : 0;
  if (part <= 0) return {mode: 'fresh', offset: 0};
  if (total > 0) {
    if (part > total) return {mode: 'fresh', offset: 0};
    if (part === total) return {mode: 'complete', offset: part};
    return {mode: 'resume', offset: part};
  }
  return {mode: 'resume', offset: part};
}

/** 已下载字节 -> 进度百分比（0..cap；总大小未知返回 0，由 UI 另显已下载字节） */
export function resumeProgressPercent(
  downloadedBytes: number,
  totalBytes: number,
  cap = 99.5,
): number {
  if (!(downloadedBytes > 0) || !(totalBytes > 0)) return 0;
  return Math.max(0, Math.min(cap, (downloadedBytes / totalBytes) * 100));
}
