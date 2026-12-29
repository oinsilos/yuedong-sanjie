/**
 * 悦动三界 · 真实下载引擎（基于 react-native-fs）
 *
 * - 保存目录：App 私有目录 DocumentDirectoryPath/悦动三界（Android/iOS 通用，无需存储权限）
 * - 音频：RNFS.downloadFile 直链落盘（携带 headers：User-Agent / Referer 等，应对 403 防盗链）
 * - 歌词 / 章节：RNFS.writeFile UTF-8 写文本
 * - 暂停 = 取消当前 job（RNFS 不支持断点续传，恢复时重新下载覆盖）
 * - 任务元数据持久化在 AsyncStorage（ydsj_dl_tasks_v1），由 AppStore 调用 persist/load
 */
import * as RNFS from 'react-native-fs';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type {DownloadTask} from '@/types';
import {
  getHeaderIgnoreCase,
  nextByteRange,
  parseContentRange,
  planAudioResume,
  safeFileName,
  utf8ByteLength,
} from './filename';

export * from './filename';

export const DOWNLOAD_SUBDIR = '悦动三界';
export const DL_TASKS_STORAGE_KEY = 'ydsj_dl_tasks_v1';

export class DownloadCancelledError extends Error {
  constructor() {
    super('下载已取消');
    this.name = 'DownloadCancelledError';
    Object.setPrototypeOf(this, DownloadCancelledError.prototype);
  }
}

/* ============================== 目录 ============================== */

export function getDownloadDir(): string {
  const base =
    RNFS.DocumentDirectoryPath ||
    RNFS.ExternalDirectoryPath ||
    RNFS.CachesDirectoryPath ||
    '';
  return `${base}/${DOWNLOAD_SUBDIR}`;
}

export async function ensureDir(): Promise<string> {
  const dir = getDownloadDir();
  try {
    const exists = await RNFS.exists(dir);
    if (!exists) {
      await RNFS.mkdir(dir);
    }
  } catch {
    // 并发创建 / 已存在：忽略
  }
  return dir;
}

/* ============================== 音频下载（支持 HTTP Range 断点续传） ============================== */

export interface DownloadProgressInfo {
  bytesWritten: number;
  /** 服务端返回的总字节数；未知时为 0 */
  contentLength: number;
  /** 0..1；contentLength 未知时为 0 */
  ratio: number;
}

export interface DownloadAudioOptions {
  url: string;
  headers?: Record<string, string>;
  /** 完整文件名（含扩展名） */
  fileName: string;
  onProgress?: (info: DownloadProgressInfo) => void;
  /** 进度回调节流间隔（ms），默认 300 */
  throttleMs?: number;
  /** 是否启用 HTTP Range 分块断点续传（默认 true）；false 时退回整文件直下 */
  resumable?: boolean;
  /** 分块大小（字节），默认 1.5MB（测试可注入更小值） */
  chunkSize?: number;
}

export interface DownloadAudioResult {
  /** 完成后最终文件绝对路径（.part 已在成功时重命名） */
  path: string;
  size: number;
  statusCode: number;
}

export interface DownloadHandle {
  jobId: number;
  promise: Promise<DownloadAudioResult>;
  /** 取消下载（RNFS.stopDownload）；promise 以 DownloadCancelledError 拒绝；保留 .part 供续传 */
  cancel: () => void;
}

/** 服务端未按 Range 返回 206（常见为忽略 Range 返回 200 整包） */
export class RangeNotSupportedError extends Error {
  constructor() {
    super('服务器不支持 Range 断点续传');
    this.name = 'RangeNotSupportedError';
    Object.setPrototypeOf(this, RangeNotSupportedError.prototype);
  }
}

/** 音频分块大小：1.5MB（base64 追加时字符串约 2MB，避免大字符串堆积） */
export const DEFAULT_AUDIO_CHUNK_SIZE = 1.5 * 1024 * 1024;

export interface AudioFilePaths {
  dir: string;
  /** 最终文件：<dir>/<fileName> */
  finalPath: string;
  /** 下载临时文件：<最终文件名>.part（暂停/取消保留，完成后重命名） */
  partPath: string;
  /** 当前分块临时文件：<最终文件名>.chunk */
  chunkPath: string;
  /** Range 能力探测临时文件：<最终文件名>.probe */
  probePath: string;
}

export function getAudioFilePaths(fileName: string): AudioFilePaths {
  const dir = getDownloadDir();
  const safeName = safeFileName(fileName);
  const finalPath = `${dir}/${safeName}`;
  return {
    dir,
    finalPath,
    partPath: `${finalPath}.part`,
    chunkPath: `${finalPath}.chunk`,
    probePath: `${finalPath}.probe`,
  };
}

async function statSize(path: string): Promise<number> {
  try {
    if (!path) return 0;
    if (!(await RNFS.exists(path))) return 0;
    const st = await RNFS.stat(path);
    const size = st && typeof st.size === 'number' ? Number(st.size) : 0;
    return Number.isFinite(size) && size > 0 ? Math.floor(size) : 0;
  } catch {
    return 0;
  }
}

/** 读取同名 `.part` 已下载字节（AppStore 恢复/初始化任务时用于恢复进度显示） */
export async function getAudioPartBytes(fileName: string): Promise<number> {
  if (!fileName) return 0;
  try {
    const {partPath} = getAudioFilePaths(fileName);
    return await statSize(partPath);
  } catch {
    return 0;
  }
}

/** 清理音频任务的临时文件（.part/.chunk/.probe），用于移除任务 */
export async function cleanupAudioTempFiles(fileName: string): Promise<void> {
  if (!fileName) return;
  try {
    const {partPath, chunkPath, probePath} = getAudioFilePaths(fileName);
    await Promise.all([
      deleteFile(partPath),
      deleteFile(chunkPath),
      deleteFile(probePath),
    ]);
  } catch {
    // 清理失败静默
  }
}

/* ---------- 单次 RNFS 下载作业封装（Range 探测 / 分块 / 整文件共用） ---------- */

interface RnfsJobOptions {
  url: string;
  headers: Record<string, string>;
  toFile: string;
  throttleMs: number;
  /** true：期望 206；begin 时若状态码非 206 立即中止（200 -> RangeNotSupportedError） */
  expect206: boolean;
  onBegin?: (info: {
    statusCode: number;
    contentLength: number;
    headers: Record<string, string>;
  }) => void;
  onProgress?: (bytesWritten: number, contentLength: number) => void;
}

interface RnfsJob {
  promise: Promise<{statusCode: number; bytesWritten: number}>;
  cancel: () => void;
  getJobId: () => number;
}

function startRnfsJob(opts: RnfsJobOptions): RnfsJob {
  let jobId = -1;
  let stopped = false;
  let settled = false;
  let rejectOuter: ((err: Error) => void) | null = null;

  const stopNative = (): void => {
    if (jobId < 0) return;
    try {
      RNFS.stopDownload(jobId);
    } catch {
      // 忽略取消失败
    }
  };

  const promise = new Promise<{statusCode: number; bytesWritten: number}>(
    (resolve, reject) => {
      const fail = (err: Error): void => {
        if (settled) return;
        settled = true;
        reject(err);
      };
      const succeed = (val: {statusCode: number; bytesWritten: number}): void => {
        if (settled) return;
        settled = true;
        resolve(val);
      };
      rejectOuter = fail;

      let nativeJob: {
        jobId: number;
        promise: Promise<{statusCode: number; bytesWritten: number}>;
      };
      try {
        nativeJob = RNFS.downloadFile({
          fromUrl: opts.url,
          toFile: opts.toFile,
          headers: opts.headers,
          progressInterval: Math.max(100, opts.throttleMs),
          connectionTimeout: 20000,
          readTimeout: 30000,
          begin: res => {
            if (settled) return;
            const headers = (res.headers ?? {}) as Record<string, string>;
            const contentLength =
              typeof res.contentLength === 'number' && res.contentLength > 0
                ? res.contentLength
                : 0;
            opts.onBegin?.({statusCode: res.statusCode, contentLength, headers});
            if (settled) return;
            if (opts.expect206 && res.statusCode !== 206) {
              // 未按 Range 返回 206（200 整包 / 416 / 其它）：立即中止，避免整文件写入 chunk/probe
              stopped = true;
              try {
                RNFS.stopDownload(res.jobId);
              } catch {
                // 忽略取消失败
              }
              fail(
                res.statusCode === 200
                  ? new RangeNotSupportedError()
                  : new Error(`HTTP ${res.statusCode}`),
              );
            }
          },
          progress: res => {
            if (settled || stopped) return;
            const contentLength =
              res.contentLength > 0 ? res.contentLength : 0;
            opts.onProgress?.(res.bytesWritten, contentLength);
          },
        });
      } catch (err) {
        fail(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      jobId = nativeJob.jobId;
      if (stopped) stopNative();
      nativeJob.promise
        .then(res => {
          if (settled) return;
          if (stopped) {
            fail(new DownloadCancelledError());
            return;
          }
          succeed({statusCode: res.statusCode, bytesWritten: res.bytesWritten});
        })
        .catch(err => {
          if (settled) return;
          if (stopped) {
            fail(new DownloadCancelledError());
            return;
          }
          fail(err instanceof Error ? err : new Error(String(err)));
        });
    },
  );

  return {
    promise,
    getJobId: () => jobId,
    cancel: () => {
      if (stopped) return;
      stopped = true;
      stopNative();
      // 注意：由 fail() 负责置 settled 并 reject，不能先置 settled 否则会被 fail 的防重入判断忽略
      if (!settled) {
        rejectOuter?.(new DownloadCancelledError());
      }
    },
  };
}

/**
 * 音频下载（HTTP Range 断点续传）：
 * 1. 先写 `<最终文件名>.part`，成功后 RNFS.moveFile 原子重命名到最终文件；
 * 2. 用 `Range: bytes=0-0` 探测服务端是否支持 Range 并取总大小（忽略 Range 返回 200 时立即中止）；
 * 3. 支持 Range：按 1.5MB 分块下载到 `.chunk`（请求 `Range: bytes=start-end`，校验 206），
 *    用 base64 追加到 `.part`，每块完成即释放大字符串并删除 `.chunk`；
 * 4. 不支持 Range / 分块中途回退：删除 `.part`，整文件直下到 `.part` 再重命名；
 * 5. 取消：停止当前 RNFS job、清理 `.chunk`、保留 `.part` 供下次续传，promise 以 DownloadCancelledError 拒绝。
 */
export function downloadAudioTask(
  options: DownloadAudioOptions,
): DownloadHandle {
  const {url, headers, fileName, onProgress} = options;
  const throttleMs = options.throttleMs ?? 300;
  const chunkSize = Math.max(
    16 * 1024,
    Math.floor(options.chunkSize ?? DEFAULT_AUDIO_CHUNK_SIZE),
  );
  const resumable = options.resumable !== false;
  const {finalPath, partPath, chunkPath, probePath} =
    getAudioFilePaths(fileName);
  const baseHeaders: Record<string, string> =
    headers && Object.keys(headers).length > 0 ? {...headers} : {};

  let cancelled = false;
  let jobId = -1;
  let activeJob: RnfsJob | null = null;
  let lastEmit = 0;
  let totalBytes = 0;

  const throwIfCancelled = (): void => {
    if (cancelled) throw new DownloadCancelledError();
  };

  const emitProgress = (cumulative: number, force = false): void => {
    if (!onProgress) return;
    const now = Date.now();
    if (!force && now - lastEmit < throttleMs) return;
    lastEmit = now;
    const total = totalBytes > 0 ? totalBytes : 0;
    const bytes = Math.max(0, Math.floor(cumulative));
    onProgress({
      bytesWritten: bytes,
      contentLength: total,
      ratio: total > 0 ? Math.min(1, bytes / total) : 0,
    });
  };

  const setActive = (job: RnfsJob | null): void => {
    activeJob = job;
    if (job) jobId = job.getJobId();
  };

  const finalizePart = async (statusCode: number): Promise<DownloadAudioResult> => {
    await ensureDir();
    // 同名最终文件已存在：先移除，保证 moveFile 成功
    if (await RNFS.exists(finalPath)) {
      await deleteFile(finalPath);
    }
    await RNFS.moveFile(partPath, finalPath);
    let size = await statSize(finalPath);
    if (size <= 0) size = totalBytes;
    return {path: finalPath, size, statusCode};
  };

  /** 整文件直下（不支持 Range 或分块中途回退）：删除 .part 后从 0 写入 .part 再重命名 */
  const runWholeFallback = async (): Promise<DownloadAudioResult> => {
    await ensureDir();
    await deleteFile(partPath);
    await deleteFile(chunkPath);
    await deleteFile(probePath);
    throwIfCancelled();
    totalBytes = 0;
    lastEmit = 0;
    emitProgress(0, true);
    const job = startRnfsJob({
      url,
      headers: baseHeaders,
      toFile: partPath,
      throttleMs,
      expect206: false,
      onBegin: info => {
        if (info.contentLength > 0) totalBytes = info.contentLength;
      },
      onProgress: (bytes, contentLength) => {
        if (contentLength > 0) totalBytes = contentLength;
        emitProgress(bytes);
      },
    });
    setActive(job);
    try {
      const res = await job.promise;
      if (activeJob === job) setActive(null);
      throwIfCancelled();
      if (res.statusCode < 200 || res.statusCode >= 400) {
        throw new Error(`HTTP ${res.statusCode}`);
      }
      const size = await statSize(partPath);
      const finalSize = size > 0 ? size : res.bytesWritten;
      if (finalSize > 0) {
        if (totalBytes <= 0) totalBytes = finalSize;
        emitProgress(finalSize, true);
      }
      return await finalizePart(res.statusCode);
    } catch (err) {
      if (activeJob === job) setActive(null);
      if (cancelled || err instanceof DownloadCancelledError) {
        throw new DownloadCancelledError();
      }
      throw err instanceof Error ? err : new Error(String(err));
    }
  };

  /** 探测服务端是否支持 Range 及文件总大小（Range: bytes=0-0；返回 200 时在 begin 立即中止） */
  const probeRangeSupport = async (): Promise<{
    supportsRange: boolean;
    total: number;
  }> => {
    throwIfCancelled();
    await deleteFile(probePath);
    let probeTotal = 0;
    const job = startRnfsJob({
      url,
      headers: {...baseHeaders, Range: 'bytes=0-0'},
      toFile: probePath,
      throttleMs: 1000,
      expect206: true,
      onBegin: info => {
        const range = parseContentRange(
          getHeaderIgnoreCase(info.headers, 'content-range'),
        );
        if (range?.total && range.total > 0) probeTotal = range.total;
      },
    });
    setActive(job);
    try {
      const res = await job.promise;
      if (activeJob === job) setActive(null);
      throwIfCancelled();
      if (res.statusCode !== 206) {
        return {supportsRange: false, total: 0};
      }
      return {supportsRange: true, total: probeTotal};
    } catch (err) {
      if (activeJob === job) setActive(null);
      if (cancelled || err instanceof DownloadCancelledError) {
        throw new DownloadCancelledError();
      }
      if (err instanceof RangeNotSupportedError) {
        return {supportsRange: false, total: 0};
      }
      const msg = err instanceof Error ? err.message : String(err);
      if (/HTTP 416/.test(msg)) {
        // 极少数服务器对 bytes=0-0 返回 416（空文件等）：按支持 Range 但总大小未知处理
        return {supportsRange: true, total: 0};
      }
      throw err instanceof Error ? err : new Error(String(err));
    } finally {
      await deleteFile(probePath);
    }
  };

  /** 分块续传：从 startOffset 起按 chunkSize 逐块 Range 下载、base64 追加到 .part */
  const runChunked = async (startOffset: number): Promise<DownloadAudioResult> => {
    let offset = startOffset;
    let append = offset > 0;
    let lastStatus = 206;
    while (true) {
      throwIfCancelled();
      if (totalBytes > 0 && offset >= totalBytes) break;
      const range = nextByteRange(offset, totalBytes, chunkSize);
      if (!range) break;
      const requested = range.end - range.start + 1;
      await deleteFile(chunkPath);
      let chunkTotalFromHeader = 0;
      const job = startRnfsJob({
        url,
        headers: {
          ...baseHeaders,
          Range: `bytes=${range.start}-${range.end}`,
        },
        toFile: chunkPath,
        throttleMs,
        expect206: true,
        onBegin: info => {
          const cr = parseContentRange(
            getHeaderIgnoreCase(info.headers, 'content-range'),
          );
          if (cr?.total && cr.total > 0) chunkTotalFromHeader = cr.total;
        },
        onProgress: bytes => {
          emitProgress(offset + bytes);
        },
      });
      setActive(job);
      let res: {statusCode: number; bytesWritten: number};
      try {
        res = await job.promise;
      } catch (err) {
        if (activeJob === job) setActive(null);
        if (cancelled || err instanceof DownloadCancelledError) {
          await deleteFile(chunkPath);
          throw new DownloadCancelledError();
        }
        if (err instanceof RangeNotSupportedError) {
          // 服务端中途不再返回 206：放弃 .part，整文件从头重下
          await deleteFile(chunkPath);
          return await runWholeFallback();
        }
        const msg = err instanceof Error ? err.message : String(err);
        if (/HTTP 416/.test(msg) && offset > 0 && totalBytes <= 0) {
          // 总大小未知且已读到文件末尾：把现有 .part 当作完整内容
          await deleteFile(chunkPath);
          break;
        }
        await deleteFile(chunkPath);
        throw err instanceof Error ? err : new Error(String(err));
      }
      if (activeJob === job) setActive(null);
      throwIfCancelled();
      if (res.statusCode !== 206) {
        await deleteFile(chunkPath);
        if (res.statusCode === 200) {
          return await runWholeFallback();
        }
        if (res.statusCode === 416 && offset > 0) {
          if (totalBytes <= 0) break; // 总大小未知且已到文件末尾：现有 .part 视为完整
          throw new Error('HTTP 416');
        }
        throw new Error(`HTTP ${res.statusCode}`);
      }
      if (chunkTotalFromHeader > 0 && totalBytes !== chunkTotalFromHeader) {
        totalBytes = chunkTotalFromHeader;
      }
      const bytes = res.bytesWritten;
      if (bytes <= 0) {
        await deleteFile(chunkPath);
        if (offset > 0 && totalBytes <= 0) break;
        throw new Error('分块下载返回空内容');
      }
      // base64 追加到 .part（首块覆盖写入，其余追加），随后立即释放 chunk
      let base64: string | null = await RNFS.readFile(chunkPath, 'base64');
      throwIfCancelled();
      if (!append) {
        await RNFS.writeFile(partPath, base64, 'base64');
        append = true;
      } else {
        await RNFS.appendFile(partPath, base64, 'base64');
      }
      base64 = null;
      await deleteFile(chunkPath);
      offset += bytes;
      lastStatus = res.statusCode;
      emitProgress(offset);
      // 结束判断：已知总大小到达末尾；未知总大小则不足一块（短读）视为最后一块
      if (totalBytes > 0) {
        if (offset >= totalBytes) break;
      } else if (bytes < requested) {
        break;
      }
    }
    throwIfCancelled();
    const size = await statSize(partPath);
    if (size > 0) {
      if (totalBytes <= 0) totalBytes = size;
      emitProgress(size, true);
    }
    return finalizePart(lastStatus);
  };

  const run = async (): Promise<DownloadAudioResult> => {
    await ensureDir();
    throwIfCancelled();
    await deleteFile(chunkPath);
    await deleteFile(probePath);

    if (!resumable) {
      return runWholeFallback();
    }

    const probe = await probeRangeSupport();
    throwIfCancelled();
    if (!probe.supportsRange) {
      // 服务器忽略 Range（返回 200）：从 0 整文件重下到 .part
      return runWholeFallback();
    }

    let partBytes = await statSize(partPath);
    // .part 存在于不支持 Range 的历史下载或损坏：已知总大小且 part > total 时丢弃从头
    const knownTotal = probe.total > 0 ? probe.total : 0;
    if (knownTotal > 0 && partBytes > knownTotal) {
      await deleteFile(partPath);
      partBytes = 0;
    }
    const plan = planAudioResume(partBytes, knownTotal);
    if (plan.mode === 'complete') {
      if (knownTotal > 0) totalBytes = knownTotal;
      emitProgress(partBytes, true);
      return finalizePart(206);
    }
    if (knownTotal > 0) totalBytes = knownTotal;
    if (plan.mode === 'fresh') {
      // 从头开始：partBytes 必须为 0（若存在 .part 但 probe 未给总大小且 part>0，仍按续传处理见 plan）
      await deleteFile(partPath);
    }
    return runChunked(plan.offset);
  };

  const promise = run();

  return {
    get jobId(): number {
      return jobId;
    },
    promise,
    cancel: () => {
      if (cancelled) return;
      cancelled = true;
      const job = activeJob;
      activeJob = null;
      if (job) {
        try {
          job.cancel();
        } catch {
          // 忽略取消失败
        }
      }
      // 清理当前分块半成品（不 await；.part 保留供续传）
      void deleteFile(chunkPath).catch(() => undefined);
    },
  };
}

/* ============================== 文本落盘（歌词 / 章节） ============================== */

export async function downloadTextFile(
  text: string,
  fileName: string,
): Promise<{path: string; size: number}> {
  await ensureDir();
  const safeName = safeFileName(fileName);
  const path = `${getDownloadDir()}/${safeName}`;
  await RNFS.writeFile(path, text, 'utf8');
  let size = utf8ByteLength(text);
  try {
    const stat = await RNFS.stat(path);
    if (stat && typeof stat.size === 'number' && stat.size > 0) {
      size = stat.size;
    }
  } catch {
    // 取不到 stat 时用文本字节长度兜底
  }
  return {path, size};
}

/* ============================== 本地文件列表 ============================== */

export interface DownloadedFile {
  name: string;
  path: string;
  size: number;
  /** 修改时间（毫秒时间戳） */
  mtime: number;
}

export async function listDownloaded(): Promise<DownloadedFile[]> {
  try {
    const dir = getDownloadDir();
    const exists = await RNFS.exists(dir);
    if (!exists) return [];
    const items = await RNFS.readDir(dir);
    const files: DownloadedFile[] = [];
    items.forEach(item => {
      let isFile = true;
      try {
        isFile = item.isFile();
      } catch {
        isFile = true;
      }
      if (!isFile) return;
      files.push({
        name: item.name,
        path: item.path,
        size: typeof item.size === 'number' ? item.size : 0,
        mtime: item.mtime ? new Date(item.mtime).getTime() : 0,
      });
    });
    return files.sort((a, b) => b.mtime - a.mtime);
  } catch {
    return [];
  }
}

export async function deleteFile(path: string): Promise<void> {
  try {
    if (path && (await RNFS.exists(path))) {
      await RNFS.unlink(path);
    }
  } catch {
    // 删除失败静默
  }
}

export async function fileExists(path: string): Promise<boolean> {
  try {
    if (!path) return false;
    return await RNFS.exists(path);
  } catch {
    return false;
  }
}

/* ============================== 任务元数据持久化 ============================== */

export async function persistDownloadTasks(
  tasks: DownloadTask[],
): Promise<void> {
  try {
    await AsyncStorage.setItem(DL_TASKS_STORAGE_KEY, JSON.stringify(tasks));
  } catch {
    // 持久化失败静默
  }
}

export async function loadDownloadTasks(): Promise<DownloadTask[] | null> {
  try {
    const raw = await AsyncStorage.getItem(DL_TASKS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    const valid = parsed.filter(
      (item): item is DownloadTask =>
        !!item &&
        typeof item === 'object' &&
        typeof (item as DownloadTask).id === 'string' &&
        typeof (item as DownloadTask).title === 'string',
    );
    return valid.map(t => ({
      ...t,
      kind:
        t.kind === 'book' || t.kind === 'vod' || t.kind === 'music'
          ? t.kind
          : 'music',
      progress:
        typeof t.progress === 'number' && Number.isFinite(t.progress)
          ? Math.max(0, Math.min(100, t.progress))
          : 0,
      status:
        t.status === 'done' || t.status === 'pause' || t.status === 'error'
          ? t.status
          : 'ing',
    }));
  } catch {
    return null;
  }
}
