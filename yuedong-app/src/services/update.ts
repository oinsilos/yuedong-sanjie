/**
 * 悦动三界 · 应用内自更新（走服务器，纯 TS + fetch + react-native-fs）
 *
 * 更新源与现有源服务器同目录：把当前生效的清单地址（默认
 * https://api.vip8pro.dpdns.org/sources/sources_manifest.json）最后一段文件名
 * 替换为 app_update.json 即得到更新清单地址（server/app_update.json）；
 * 清单中的 apkUrl 若为相对路径（如 /app/yuedong-1.0.1.apk），按 manifest URL
 * 同目录（或调用方提供的 manifest baseUrl）解析。
 *
 * 下载到 App 私有目录 DocumentDirectoryPath/悦动三界/update/yuedong-<versionName>.apk，
 * 先写 .part 再 rename，避免半包；完成后调用原生 AppInstaller.installApk 调起系统安装。
 *
 * 纯函数（resolveUpdateManifestUrl / resolveApkUrl / parseUpdateInfo / compareUpdate 等）
 * 不依赖 React Native，可在 Node 中直接导入单测；原生模块与 RNFS 仅在真正执行时懒加载。
 */
import {getServerConfig, isPlaceholderManifestUrl} from './remoteSources';

declare function require(name: string): unknown;

/* ============================== 类型 / 常量 ============================== */

export interface AppUpdateInfo {
  versionCode: number;
  versionName: string;
  apkUrl: string;
  sizeBytes?: number;
  sha256?: string;
  notes?: string[];
  force?: boolean;
  publishedAt?: string;
}

export interface UpdateCheckResult {
  available: boolean;
  info?: AppUpdateInfo;
  currentVersionCode: number;
  currentVersionName: string;
  downloadUrl?: string;
  error?: string;
}

export interface UpdateDownloadProgress {
  bytesWritten: number;
  /** 总字节数；未知时为 0 */
  totalBytes: number;
  /** 0..1；总字节未知时为 0 */
  ratio: number;
}

export interface DownloadUpdateResult {
  filePath: string;
  bytes: number;
}

export interface AppVersionInfo {
  versionCode: number;
  versionName: string;
}

export type InstallApkResult = 'started' | 'needs_permission' | 'error';

export interface CheckUpdateOptions {
  /** 覆盖清单地址（默认读取当前生效服务器配置） */
  manifestUrl?: string;
  /** manifest.baseUrl（可选；未提供时按清单地址同目录解析 apkUrl） */
  manifestBaseUrl?: string;
  /** 覆盖当前版本（测试用） */
  currentVersionCode?: number;
  currentVersionName?: string;
  /** 可注入 fetch（测试用） */
  fetchImpl?: typeof fetch;
  /** 覆盖更新清单请求超时（默认 8000ms） */
  timeoutMs?: number;
}

/** 原生安装失败时回退展示的版本号（与 android/app/build.gradle 保持一致） */
export const APP_VERSION_CODE = 4;
export const APP_VERSION_NAME = '1.1.0';

/** 更新清单文件名（与 sources_manifest.json 同目录） */
export const UPDATE_MANIFEST_FILENAME = 'app_update.json';
/** 更新清单请求超时（ms） */
export const UPDATE_FETCH_TIMEOUT_MS = 8000;
/** 下载目录（相对 DocumentDirectoryPath） */
export const UPDATE_SUBDIR = '悦动三界/update';
/** 安装包最小有效字节数（1MB）；过小视为无效半包 */
export const UPDATE_MIN_APK_BYTES = 1024 * 1024;
/** 下载进度回调节流间隔（ms） */
export const UPDATE_PROGRESS_THROTTLE_MS = 300;

export class UpdateDownloadCancelledError extends Error {
  constructor() {
    super('下载已取消');
    this.name = 'UpdateDownloadCancelledError';
    Object.setPrototypeOf(this, UpdateDownloadCancelledError.prototype);
  }
}

/* ============================== 纯函数 ============================== */

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 取清单 URLs 的目录根（保留协议/主机与目录路径，去掉最后一段文件名）：
 *   https://host/sources/sources_manifest.json -> https://host/sources/
 *   https://host/sources                        -> https://host/sources/
 *   https://host                                -> https://host/
 */
export function resolveUpdateBaseDir(manifestUrl: string): string {
  const raw = (manifestUrl ?? '').trim();
  const match = /^(https?:\/\/[^/?#]+)([^?#]*)/i.exec(raw);
  if (!match) return '';
  let path = match[2] || '/';
  if (!path.endsWith('/')) {
    const lastSegment = path.slice(path.lastIndexOf('/') + 1);
    if (lastSegment.includes('.')) {
      path = path.replace(/\/[^/]*$/, '/');
    } else {
      path = `${path}/`;
    }
  }
  if (!path.startsWith('/')) path = `/${path}`;
  return `${match[1]}${path}`;
}

/**
 * 由当前生效的 manifest 地址推导更新清单地址：
 * 同目录 app_update.json；占位地址 / 非法地址 / 空地址返回 ''（不发起请求）。
 */
export function resolveUpdateManifestUrl(manifestUrl: string): string {
  const raw = (manifestUrl ?? '').trim();
  if (!raw) return '';
  if (isPlaceholderManifestUrl(raw)) return '';
  if (!/^https?:\/\//i.test(raw)) return '';
  const baseDir = resolveUpdateBaseDir(raw);
  if (!baseDir) return '';
  return `${baseDir}${UPDATE_MANIFEST_FILENAME}`;
}

/**
 * 解析 apkUrl：
 *   - 绝对 http(s) 地址原样返回；
 *   - 相对路径按 manifest baseUrl（非占位、合法 http(s)）解析，否则按 manifestUrl 同目录解析；
 *   - 无可用 base 返回 ''。
 */
export function resolveApkUrl(
  apkUrl: string,
  opts: {baseUrl?: string | null; manifestUrl?: string | null} = {},
): string {
  const raw = (apkUrl ?? '').trim();
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) return raw;
  const rawBase = (opts.baseUrl ?? '').trim();
  let baseDir = '';
  if (
    rawBase &&
    !isPlaceholderManifestUrl(rawBase) &&
    /^https?:\/\//i.test(rawBase)
  ) {
    baseDir = rawBase.replace(/\/+$/, '');
  } else if (opts.manifestUrl) {
    const manifestUrl = String(opts.manifestUrl).trim();
    if (manifestUrl && !isPlaceholderManifestUrl(manifestUrl)) {
      baseDir = resolveUpdateBaseDir(manifestUrl).replace(/\/+$/, '');
    }
  }
  if (!baseDir) return '';
  const normalizedPath = `/${raw.replace(/^\/+/, '')}`;
  return `${baseDir}${normalizedPath}`;
}

/** 校验并规整更新清单 JSON（非法返回 null） */
export function parseUpdateInfo(raw: unknown): AppUpdateInfo | null {
  if (!isRecord(raw)) return null;
  const rawCode = raw.versionCode;
  let versionCode = NaN;
  if (typeof rawCode === 'number') {
    versionCode = rawCode;
  } else if (typeof rawCode === 'string' && rawCode.trim() !== '') {
    versionCode = Number(rawCode.trim());
  }
  if (
    !Number.isFinite(versionCode) ||
    versionCode <= 0 ||
    !Number.isInteger(versionCode)
  ) {
    return null;
  }
  const versionName =
    typeof raw.versionName === 'string' ? raw.versionName.trim() : '';
  const apkUrl = typeof raw.apkUrl === 'string' ? raw.apkUrl.trim() : '';
  if (!versionName || !apkUrl) return null;
  const info: AppUpdateInfo = {versionCode, versionName, apkUrl};
  if (
    typeof raw.sizeBytes === 'number' &&
    Number.isFinite(raw.sizeBytes) &&
    raw.sizeBytes > 0
  ) {
    info.sizeBytes = Math.floor(raw.sizeBytes);
  }
  if (typeof raw.sha256 === 'string' && raw.sha256.trim()) {
    info.sha256 = raw.sha256.trim();
  }
  if (Array.isArray(raw.notes)) {
    info.notes = raw.notes
      .filter((note): note is string => typeof note === 'string')
      .map(note => note.trim())
      .filter(note => note.length > 0);
  }
  if (typeof raw.force === 'boolean') {
    info.force = raw.force;
  }
  if (typeof raw.publishedAt === 'string' && raw.publishedAt.trim()) {
    info.publishedAt = raw.publishedAt.trim();
  }
  return info;
}

/** info.versionCode 大于当前 versionCode 才可更新 */
export function compareUpdate(
  info: AppUpdateInfo | null | undefined,
  currentVersionCode: number,
): boolean {
  if (!info || !Number.isFinite(info.versionCode)) return false;
  if (!Number.isFinite(currentVersionCode)) return false;
  return info.versionCode > currentVersionCode;
}

/** 文件大小格式化（B / KB / MB / GB） */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${Math.round(bytes)} B`;
}

/** 生成安装包文件名：yuedong-<安全 versionName>.apk */
export function buildUpdateFileName(versionName: string): string {
  const safe =
    (versionName ?? '')
      .trim()
      .replace(/[\\/:*?"<>|\s]+/g, '_')
      .replace(/^[._]+/, '') || 'unknown';
  return `yuedong-${safe}.apk`;
}

/* ============================== 原生 / RNFS 懒加载 ============================== */

interface NativeAppInstaller {
  getAppVersion?: () => Promise<{
    versionCode?: number | string;
    versionName?: string;
  }>;
  canInstallApks?: () => Promise<boolean>;
  installApk?: (filePath: string) => Promise<string>;
  openInstallPermissionSettings?: () => Promise<boolean>;
}

function getNativeAppInstaller(): NativeAppInstaller | null {
  try {
    const RN = require('react-native') as {
      NativeModules?: Record<string, NativeAppInstaller | undefined>;
    };
    return RN.NativeModules?.AppInstaller ?? null;
  } catch {
    return null;
  }
}

let rnfsInstance: typeof import('react-native-fs') | null = null;

function getRNFS(): typeof import('react-native-fs') {
  if (!rnfsInstance) {
    rnfsInstance = require('react-native-fs') as typeof import('react-native-fs');
  }
  return rnfsInstance;
}

/* ============================== 版本 / 检查更新 ============================== */

/** 读取当前 App 版本：优先原生 AppInstaller.getAppVersion()，失败回退构建常量 */
export async function getCurrentAppVersion(): Promise<AppVersionInfo> {
  const native = getNativeAppInstaller();
  if (native && typeof native.getAppVersion === 'function') {
    try {
      const res = await native.getAppVersion();
      const code = Number(res?.versionCode);
      const name = typeof res?.versionName === 'string' ? res.versionName.trim() : '';
      if (Number.isFinite(code) && code > 0 && name) {
        return {versionCode: code, versionName: name};
      }
    } catch {
      // 原生读取失败：回退常量
    }
  }
  return {versionCode: APP_VERSION_CODE, versionName: APP_VERSION_NAME};
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message || '未知错误';
  return String(err);
}

async function fetchUpdateText(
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
        headers: {
          Accept: 'application/json, text/plain, */*',
          'Cache-Control': 'no-cache',
        },
      });
    } catch (err) {
      if (controller.signal.aborted) {
        throw new Error(`超时（${Math.max(1, Math.round(timeoutMs / 1000))}s）`);
      }
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`网络错误：${msg || '请求失败'}`);
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    try {
      return await res.text();
    } catch (err) {
      if (controller.signal.aborted) {
        throw new Error(`超时（${Math.max(1, Math.round(timeoutMs / 1000))}s）`);
      }
      throw new Error(`读取失败：${errorMessage(err)}`);
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 检查更新：读取当前服务器配置同目录的 app_update.json，与当前版本比较。
 * 失败（未配置 / 网络 / 解析）不抛出，返回 error 字段由调用方静默或提示。
 */
export async function checkForUpdate(
  opts: CheckUpdateOptions = {},
): Promise<UpdateCheckResult> {
  let currentVersionCode = opts.currentVersionCode;
  let currentVersionName = opts.currentVersionName;
  if (
    typeof currentVersionCode !== 'number' ||
    !Number.isFinite(currentVersionCode) ||
    !currentVersionName
  ) {
    const cur = await getCurrentAppVersion();
    if (
      typeof currentVersionCode !== 'number' ||
      !Number.isFinite(currentVersionCode)
    ) {
      currentVersionCode = cur.versionCode;
    }
    if (!currentVersionName) currentVersionName = cur.versionName;
  }
  const base = {available: false, currentVersionCode, currentVersionName};

  let manifestUrl = opts.manifestUrl;
  if (manifestUrl === undefined) {
    try {
      const config = await getServerConfig();
      manifestUrl = config.manifestUrl;
    } catch {
      manifestUrl = '';
    }
  }
  const rawManifestUrl = (manifestUrl ?? '').trim();
  if (!rawManifestUrl || isPlaceholderManifestUrl(rawManifestUrl)) {
    return {...base, error: '请先在「我的」页配置服务器地址'};
  }
  const updateManifestUrl = resolveUpdateManifestUrl(rawManifestUrl);
  if (!updateManifestUrl) {
    return {...base, error: '服务器地址无效（需以 http(s):// 开头）'};
  }

  try {
    const text = await fetchUpdateText(
      updateManifestUrl,
      opts.timeoutMs ?? UPDATE_FETCH_TIMEOUT_MS,
      opts.fetchImpl ?? fetch,
    );
    const rawText = (text ?? '').replace(/^\uFEFF/, '').trim();
    if (!rawText) return {...base, error: '更新清单响应为空'};
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return {...base, error: '更新清单 JSON 解析失败'};
    }
    const info = parseUpdateInfo(parsed);
    if (!info) {
      return {...base, error: '更新清单格式错误（缺少 versionCode / versionName / apkUrl）'};
    }
    const downloadUrl = resolveApkUrl(info.apkUrl, {
      baseUrl: opts.manifestBaseUrl,
      manifestUrl: rawManifestUrl,
    });
    if (!downloadUrl) {
      return {...base, info, error: '更新包地址无效'};
    }
    return {
      available: compareUpdate(info, currentVersionCode),
      info,
      currentVersionCode,
      currentVersionName,
      downloadUrl,
    };
  } catch (err) {
    return {...base, error: errorMessage(err)};
  }
}

/* ============================== 下载安装包 ============================== */

export interface UpdateDownloadPaths {
  dir: string;
  fileName: string;
  finalPath: string;
  partPath: string;
}

export function getUpdateDownloadPaths(versionName: string): UpdateDownloadPaths {
  const RNFS = getRNFS();
  const base =
    RNFS.DocumentDirectoryPath ||
    RNFS.ExternalDirectoryPath ||
    RNFS.CachesDirectoryPath ||
    '';
  const dir = `${base}/${UPDATE_SUBDIR}`;
  const fileName = buildUpdateFileName(versionName);
  const finalPath = `${dir}/${fileName}`;
  return {dir, fileName, finalPath, partPath: `${finalPath}.part`};
}

async function removeIfExists(RNFS: typeof import('react-native-fs'), path: string): Promise<void> {
  try {
    if (await RNFS.exists(path)) {
      await RNFS.unlink(path);
    }
  } catch {
    // 清理失败不影响主流程
  }
}

/** 合法 SHA-256 十六进制摘要（恰好 64 位，大小写不敏感） */
const APK_SHA256_RE = /^[0-9a-f]{64}$/i;

/** 规整清单中的 sha256：非空且为 64 位 hex 时返回小写值，否则返回 ''（不启用强校验） */
export function normalizeApkSha256(raw?: string | null): string {
  const s = (raw ?? '').trim().toLowerCase();
  return APK_SHA256_RE.test(s) ? s : '';
}

/**
 * 校验本地 APK 的 SHA-256（使用 react-native-fs 自带的原生 hash，2.20 版本已支持
 * RNFS.hash(path,'sha256')，无需新增原生依赖）：
 *   - expectedSha256 不是合法 64 位 hex 时直接跳过（兼容未配置摘要的清单）；
 *   - 摘要不一致或读取哈希失败时删除该 APK，并抛出中文 Error。
 * 下载完成 rename 后、复用已存在安装包、再次点击安装前统一调用本函数。
 */
export async function verifyApkSha256(
  filePath: string,
  expectedSha256?: string | null,
): Promise<void> {
  const expected = normalizeApkSha256(expectedSha256);
  if (!expected || !filePath) return;
  const RNFS = getRNFS();
  let actual = '';
  try {
    actual = String(await RNFS.hash(filePath, 'sha256'))
      .trim()
      .toLowerCase();
  } catch (err) {
    await removeIfExists(RNFS, filePath);
    throw new Error(
      `安装包校验失败，请重新更新（读取摘要失败：${errorMessage(err)}）`,
    );
  }
  if (actual !== expected) {
    // 不保留摘要不符（损坏/被篡改）的安装包，避免再次安装坏包
    await removeIfExists(RNFS, filePath);
    throw new Error('安装包校验失败，请重新更新');
  }
}

/**
 * 下载更新 APK 到 DocumentDirectoryPath/悦动三界/update/yuedong-<versionName>.apk：
 *   - 已有同版本且大小合理（>1MB，若有 sizeBytes 则必须一致）且 SHA-256 一致时直接复用；
 *   - 先写 .part，校验大小与 SHA-256 后 rename 为正式文件；失败/取消清理 .part；
 *   - 回调进度节流约 300ms；支持 AbortSignal 取消（RNFS.stopDownload）。
 * SHA-256 走 RNFS 原生 hash（清单 sha256 为合法 64 位 hex 时强制校验，不符删包并抛错）。
 */
export async function downloadUpdateApk(
  info: AppUpdateInfo,
  onProgress?: (progress: UpdateDownloadProgress) => void,
  signal?: AbortSignal,
): Promise<DownloadUpdateResult> {
  if (!info || typeof info.apkUrl !== 'string' || !info.apkUrl.trim()) {
    throw new Error('更新信息无效');
  }
  let url = info.apkUrl.trim();
  if (!/^https?:\/\//i.test(url)) {
    const config = await getServerConfig();
    url = resolveApkUrl(url, {manifestUrl: config.manifestUrl});
  }
  if (!url) throw new Error('更新包下载地址无效');
  if (signal?.aborted) throw new UpdateDownloadCancelledError();

  const RNFS = getRNFS();
  const paths = getUpdateDownloadPaths(info.versionName || 'update');
  const expectedSize =
    typeof info.sizeBytes === 'number' &&
    Number.isFinite(info.sizeBytes) &&
    info.sizeBytes > 0
      ? Math.floor(info.sizeBytes)
      : 0;

  const safeEmit = (bytesWritten: number, totalBytes: number, ratio: number): void => {
    try {
      onProgress?.({bytesWritten, totalBytes, ratio});
    } catch {
      // 回调异常不影响下载
    }
  };

  try {
    if (!(await RNFS.exists(paths.dir))) {
      await RNFS.mkdir(paths.dir);
    }
  } catch {
    // 目录可能已存在/并发创建；后续下载失败会给出明确错误
  }

  // 已有同版本安装包：大小合理则复用
  try {
    if (await RNFS.exists(paths.finalPath)) {
      const stat = await RNFS.stat(paths.finalPath);
      const existingSize = Number(stat.size) || 0;
      const sizeOk =
        expectedSize > 0
          ? existingSize === expectedSize
          : existingSize > UPDATE_MIN_APK_BYTES;
      if (existingSize > UPDATE_MIN_APK_BYTES && sizeOk) {
        // 复用本地已存在的安装包前同样强校验 SHA-256：
        // 不符时 verifyApkSha256 已删包，shaOk=false 落到下方重新下载
        let shaOk = true;
        if (normalizeApkSha256(info.sha256)) {
          try {
            await verifyApkSha256(paths.finalPath, info.sha256);
          } catch {
            shaOk = false;
          }
        }
        if (shaOk) {
          const total = expectedSize > 0 ? expectedSize : existingSize;
          safeEmit(existingSize, total, 1);
          return {filePath: paths.finalPath, bytes: existingSize};
        }
      }
      await removeIfExists(RNFS, paths.finalPath);
    }
  } catch {
    // 检查旧文件失败：忽略并重新下载
  }

  await removeIfExists(RNFS, paths.partPath);

  let jobId: number | null = null;
  let cancelled = false;
  let lastEmitAt = 0;
  let lastEmittedBytes = -1;
  let totalBytes = expectedSize;

  const emit = (bytes: number, force: boolean): void => {
    const now = Date.now();
    if (!force && now - lastEmitAt < UPDATE_PROGRESS_THROTTLE_MS) return;
    if (!force && bytes === lastEmittedBytes) return;
    lastEmitAt = now;
    lastEmittedBytes = bytes;
    const total = expectedSize > 0 ? expectedSize : totalBytes;
    const ratio = total > 0 ? Math.min(1, Math.max(0, bytes / total)) : 0;
    safeEmit(bytes, total, ratio);
  };

  const onAbort = (): void => {
    cancelled = true;
    if (jobId !== null) {
      try {
        RNFS.stopDownload(jobId);
      } catch {
        // 忽略停止失败
      }
    }
  };
  if (signal) signal.addEventListener('abort', onAbort);

  let download: {
    jobId: number;
    promise: Promise<{jobId: number; statusCode: number; bytesWritten: number}>;
  };
  try {
    download = RNFS.downloadFile({
      fromUrl: url,
      toFile: paths.partPath,
      headers: {Accept: '*/*'},
      progressInterval: UPDATE_PROGRESS_THROTTLE_MS,
      progressDivider: 0,
      readTimeout: 60000,
      connectionTimeout: 15000,
      begin: res => {
        jobId = res.jobId;
        if (
          typeof res.contentLength === 'number' &&
          res.contentLength > 0 &&
          expectedSize <= 0
        ) {
          totalBytes = res.contentLength;
        }
        emit(0, true);
      },
      progress: res => {
        if (
          typeof res.contentLength === 'number' &&
          res.contentLength > 0 &&
          expectedSize <= 0
        ) {
          totalBytes = res.contentLength;
        }
        emit(Number(res.bytesWritten) || 0, false);
      },
    });
    jobId = download.jobId;
  } catch (err) {
    if (signal) signal.removeEventListener('abort', onAbort);
    await removeIfExists(RNFS, paths.partPath);
    throw new Error(`下载失败：${errorMessage(err)}`);
  }

  if (cancelled || signal?.aborted) {
    try {
      RNFS.stopDownload(download.jobId);
    } catch {
      // 忽略
    }
    download.promise.catch(() => undefined);
    if (signal) signal.removeEventListener('abort', onAbort);
    await removeIfExists(RNFS, paths.partPath);
    throw new UpdateDownloadCancelledError();
  }

  let result: {jobId: number; statusCode: number; bytesWritten: number};
  try {
    result = await download.promise;
  } catch (err) {
    if (signal) signal.removeEventListener('abort', onAbort);
    await removeIfExists(RNFS, paths.partPath);
    if (cancelled || signal?.aborted) throw new UpdateDownloadCancelledError();
    throw new Error(`下载失败：${errorMessage(err)}`);
  }
  if (signal) signal.removeEventListener('abort', onAbort);

  if (cancelled || signal?.aborted) {
    await removeIfExists(RNFS, paths.partPath);
    throw new UpdateDownloadCancelledError();
  }

  if (result.statusCode < 200 || result.statusCode >= 300) {
    await removeIfExists(RNFS, paths.partPath);
    throw new Error(`下载失败：HTTP ${result.statusCode}`);
  }

  let actualSize = Number(result.bytesWritten) || 0;
  try {
    if (await RNFS.exists(paths.partPath)) {
      const stat = await RNFS.stat(paths.partPath);
      const statSize = Number(stat.size) || 0;
      if (statSize > 0) actualSize = statSize;
    }
  } catch {
    // 取不到 stat 时使用 bytesWritten
  }
  if (expectedSize > 0 && actualSize !== expectedSize) {
    await removeIfExists(RNFS, paths.partPath);
    throw new Error(
      `下载失败：安装包大小校验失败（期望 ${expectedSize} 字节，实际 ${actualSize} 字节）`,
    );
  }
  if (actualSize <= UPDATE_MIN_APK_BYTES) {
    await removeIfExists(RNFS, paths.partPath);
    throw new Error('下载失败：安装包文件无效（大小异常）');
  }

  try {
    await removeIfExists(RNFS, paths.finalPath);
    await RNFS.moveFile(paths.partPath, paths.finalPath);
  } catch (err) {
    await removeIfExists(RNFS, paths.partPath);
    throw new Error(`下载失败：保存安装包失败（${errorMessage(err)}）`);
  }

  // SHA-256 强校验（清单提供合法 64 位 hex 时）：不一致会删除安装包并抛中文错误，
  // 与大小校验失败一样以 Error 形式向上抛出，由 UI 提示「安装包校验失败，请重新更新」
  await verifyApkSha256(paths.finalPath, info.sha256);

  const total = expectedSize > 0 ? expectedSize : actualSize;
  safeEmit(actualSize, total, 1);
  return {filePath: paths.finalPath, bytes: actualSize};
}

/* ============================== 调起系统安装 ============================== */

/**
 * 调起系统安装：
 *   - 'started' 已调起系统安装界面；
 *   - 'needs_permission' API 26+ 未授予「安装未知应用」权限，原生已跳转设置页；
 *   - 'error' 原生模块不可用或调起失败。
 */
export async function installApk(filePath: string): Promise<InstallApkResult> {
  if (!filePath) return 'error';
  const native = getNativeAppInstaller();
  if (!native || typeof native.installApk !== 'function') return 'error';
  try {
    const res = await native.installApk(filePath);
    if (res === 'started' || res === 'needs_permission') return res;
    return 'error';
  } catch {
    return 'error';
  }
}

/** 打开系统「安装未知应用」授权页（API 26+；低版本直接返回 true） */
export async function openInstallPermissionSettings(): Promise<boolean> {
  const native = getNativeAppInstaller();
  if (!native || typeof native.openInstallPermissionSettings !== 'function') {
    return false;
  }
  try {
    return (await native.openInstallPermissionSettings()) === true;
  } catch {
    return false;
  }
}

/** 查询是否允许安装未知应用（未授予时返回 false；低版本返回 true） */
export async function canInstallApks(): Promise<boolean> {
  const native = getNativeAppInstaller();
  if (!native || typeof native.canInstallApks !== 'function') return false;
  try {
    return (await native.canInstallApks()) === true;
  } catch {
    return false;
  }
}
