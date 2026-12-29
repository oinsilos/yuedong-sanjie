/**
 * UpdateHost —— 全局软件更新宿主（挂载于 App 根部）
 *
 * 职责：
 * 1. App 启动约 1.5s 后静默检测一次更新：有新版本才自动弹出更新 Sheet，
 *    无更新 / 失败一律静默（失败仅 console.warn），平时不打扰用户；
 * 2. 通过模块级小总线接收「关于悦动三界」页的手动检查请求
 *    （requestManualUpdateCheck）：立即打开同一个 Sheet 并强制重新检查，
 *    手动检查无更新时 Toast 提示「当前已是最新版本」。
 *
 * 更新 Sheet 的下载 / 进度 / 取消 / SHA 校验 / 安装权限处理逻辑
 * 迁移自原 MeScreen，保证行为不回退。
 */
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Sheet, showToast} from '@/components';
import type {SheetItem} from '@/components';
import {
  UpdateDownloadCancelledError,
  checkForUpdate,
  downloadUpdateApk,
  formatBytes,
  installApk,
  verifyApkSha256,
} from '@/services/update';
import type {
  AppUpdateInfo,
  UpdateDownloadProgress,
} from '@/services/update';

/* ============================== 手动检查小总线 ============================== */

type ManualRequestListener = () => void;

const manualListeners = new Set<ManualRequestListener>();

/** 「关于悦动三界」页点击「检查更新」时调用：通知全局宿主打开 Sheet 并检查 */
export function requestManualUpdateCheck(): void {
  manualListeners.forEach(listener => {
    try {
      listener();
    } catch (err) {
      console.warn('更新检查请求处理失败：', err);
    }
  });
}

/* ============================== 常量 ============================== */

/** 启动后延迟自动检测时间（ms），避开冷启动源引导与首屏渲染高峰 */
const AUTO_CHECK_DELAY_MS = 1500;

const IDLE_PROGRESS: UpdateDownloadProgress = {
  bytesWritten: 0,
  totalBytes: 0,
  ratio: 0,
};

export default function UpdateHost(): React.ReactElement {
  const mountedRef = useRef(true);
  const updateAbortRef = useRef<AbortController | null>(null);
  const updateCheckingRef = useRef(false);
  const installingRef = useRef(false);
  /** 最新的手动请求处理函数（供模块总线回调稳定调用，避免闭包过期） */
  const manualRequestRef = useRef<() => void>(() => undefined);

  const [updateChecking, setUpdateChecking] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<AppUpdateInfo | null>(null);
  const [updateSheetVisible, setUpdateSheetVisible] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] =
    useState<UpdateDownloadProgress>(IDLE_PROGRESS);
  const [downloadedApk, setDownloadedApk] = useState<{
    filePath: string;
    bytes: number;
  } | null>(null);
  const [installing, setInstalling] = useState(false);
  const [installStatus, setInstallStatus] = useState<
    'idle' | 'started' | 'needs_permission' | 'error'
  >('idle');
  const [installError, setInstallError] = useState<string | null>(null);

  /* 组件卸载：取消进行中的下载，避免卸载后 setState */
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const controller = updateAbortRef.current;
      updateAbortRef.current = null;
      if (controller) controller.abort();
    };
  }, []);

  const runInstall = useCallback(async (filePath: string): Promise<void> => {
    if (installingRef.current) return;
    installingRef.current = true;
    setInstalling(true);
    setInstallError(null);
    try {
      const status = await installApk(filePath);
      if (!mountedRef.current) return;
      setInstallStatus(status);
      if (status === 'started') {
        showToast('已调起系统安装', 'live');
      } else if (status === 'needs_permission') {
        showToast(
          '请在系统设置中允许本应用安装未知应用后重试',
          'danger',
        );
      } else {
        setInstallError('无法调起系统安装');
        showToast('无法调起系统安装，请重试', 'danger');
      }
    } catch (err) {
      if (!mountedRef.current) return;
      // 原始错误仅打日志，界面统一展示友好中文
      console.warn('调起安装失败：', err);
      setInstallStatus('error');
      setInstallError(err instanceof Error ? err.message : String(err));
      showToast('无法调起系统安装，请重试', 'danger');
    } finally {
      installingRef.current = false;
      if (mountedRef.current) setInstalling(false);
    }
  }, []);

  /**
   * 执行更新检查。
   * @param mode auto=启动静默检测（仅发现新版本才弹 Sheet）；manual=用户手动检查
   */
  const runUpdateCheck = useCallback(
    async (mode: 'auto' | 'manual'): Promise<void> => {
      if (updateCheckingRef.current) return;
      updateCheckingRef.current = true;
      setUpdateChecking(true);
      try {
        const res = await checkForUpdate();
        if (!mountedRef.current) return;
        if (res.error) {
          // 原始错误码 / 报文只进日志，不直接展示给用户
          console.warn('检查更新失败：', res.error);
          if (mode === 'manual') {
            setUpdateSheetVisible(false);
            showToast('暂时无法检查更新，请稍后重试', 'danger');
          }
          return;
        }
        if (res.available && res.info) {
          setUpdateInfo(res.info);
          setDownloadedApk(null);
          setInstallStatus('idle');
          setInstallError(null);
          setDownloadProgress({
            bytesWritten: 0,
            totalBytes: res.info.sizeBytes ?? 0,
            ratio: 0,
          });
          // 自动检测与手动检查：发现新版本都弹出同一个更新 Sheet
          setUpdateSheetVisible(true);
        } else {
          setUpdateInfo(null);
          setDownloadedApk(null);
          setInstallStatus('idle');
          setInstallError(null);
          if (mode === 'manual') {
            setUpdateSheetVisible(false);
            showToast('当前已是最新版本');
          }
          // auto 模式无更新：完全静默
        }
      } catch (err) {
        if (!mountedRef.current) return;
        const msg = err instanceof Error ? err.message : String(err);
        console.warn('检查更新异常：', msg);
        if (mode === 'manual') {
          setUpdateSheetVisible(false);
          showToast('暂时无法检查更新，请稍后重试', 'danger');
        }
      } finally {
        updateCheckingRef.current = false;
        if (mountedRef.current) setUpdateChecking(false);
      }
    },
    [],
  );

  /* 启动后延迟自动检测一次（同一宿主生命周期只跑一次） */
  useEffect(() => {
    const timer = setTimeout(() => {
      runUpdateCheck('auto').catch(() => undefined);
    }, AUTO_CHECK_DELAY_MS);
    return () => clearTimeout(timer);
  }, [runUpdateCheck]);

  /* 手动请求：打开 Sheet（展示检查中）并强制重新检查 */
  const handleManualRequest = useCallback((): void => {
    setUpdateSheetVisible(true);
    runUpdateCheck('manual').catch(() => undefined);
  }, [runUpdateCheck]);

  useEffect(() => {
    manualRequestRef.current = handleManualRequest;
  }, [handleManualRequest]);

  /* 注册模块总线监听；卸载时移除 */
  useEffect(() => {
    const listener = (): void => manualRequestRef.current();
    manualListeners.add(listener);
    return () => {
      manualListeners.delete(listener);
    };
  }, []);

  const handleStartUpdate = useCallback(async (): Promise<void> => {
    if (!updateInfo || downloading || installingRef.current) return;
    if (downloadedApk) {
      // 再次点击安装：调起系统安装前对本地 APK 再做一次 SHA-256 校验（清单提供摘要时）；
      // 校验失败时 verifyApkSha256 已删除坏包，清空内存记录让用户重新下载
      try {
        await verifyApkSha256(downloadedApk.filePath, updateInfo.sha256);
      } catch (err) {
        if (!mountedRef.current) return;
        setDownloadedApk(null);
        const msg = err instanceof Error ? err.message : String(err);
        setInstallStatus('error');
        setInstallError(msg);
        showToast(msg, 'danger');
        return;
      }
      await runInstall(downloadedApk.filePath);
      return;
    }
    const controller = new AbortController();
    updateAbortRef.current = controller;
    setDownloading(true);
    setInstallStatus('idle');
    setInstallError(null);
    setDownloadProgress({
      bytesWritten: 0,
      totalBytes:
        updateInfo.sizeBytes && updateInfo.sizeBytes > 0
          ? updateInfo.sizeBytes
          : 0,
      ratio: 0,
    });
    try {
      const result = await downloadUpdateApk(
        updateInfo,
        progress => {
          if (mountedRef.current) setDownloadProgress(progress);
        },
        controller.signal,
      );
      if (!mountedRef.current) return;
      setDownloadedApk(result);
      setDownloadProgress({
        bytesWritten: result.bytes,
        totalBytes:
          updateInfo.sizeBytes && updateInfo.sizeBytes > 0
            ? updateInfo.sizeBytes
            : result.bytes,
        ratio: 1,
      });
      setDownloading(false);
      await runInstall(result.filePath);
    } catch (err) {
      if (!mountedRef.current) return;
      const cancelled =
        err instanceof UpdateDownloadCancelledError ||
        (err instanceof Error &&
          err.name === 'UpdateDownloadCancelledError');
      if (cancelled) {
        setDownloadProgress(IDLE_PROGRESS);
        showToast('已取消下载');
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      // 原始下载错误仅打日志，界面展示友好提示
      console.warn('下载更新失败：', msg);
      setInstallStatus('error');
      setInstallError(msg);
      showToast('下载失败，请检查网络后重试', 'danger');
    } finally {
      if (updateAbortRef.current === controller) {
        updateAbortRef.current = null;
      }
      if (mountedRef.current) setDownloading(false);
    }
  }, [updateInfo, downloading, downloadedApk, runInstall]);

  const cancelDownload = useCallback((): void => {
    const controller = updateAbortRef.current;
    if (controller) controller.abort();
  }, []);

  const handleSheetClose = useCallback((): void => {
    if (downloading) {
      cancelDownload();
      return;
    }
    if (
      updateInfo?.force &&
      installStatus !== 'started' &&
      installStatus !== 'needs_permission'
    ) {
      showToast('此版本为必要更新，请先完成更新', 'danger');
      return;
    }
    setUpdateSheetVisible(false);
  }, [downloading, cancelDownload, updateInfo, installStatus]);

  const handleSheetPick = useCallback(
    (item: SheetItem): void => {
      if (item.id === 'update-install') {
        handleStartUpdate();
      } else if (item.id === 'update-install-retry') {
        if (downloadedApk) {
          runInstall(downloadedApk.filePath);
        } else {
          handleStartUpdate();
        }
      }
    },
    [handleStartUpdate, downloadedApk, runInstall],
  );

  /* ---------------- Sheet 条目：检查中 / 下载进度 / 安装状态 / 更新说明 ---------------- */
  const sheetItems: SheetItem[] = (() => {
    if (updateChecking && !updateInfo) {
      return [
        {
          id: 'update-checking',
          name: '正在检查更新…',
          sub: '请稍候',
          tone: 'music',
        },
      ];
    }
    if (!updateInfo) return [];
    if (downloading) {
      const total =
        downloadProgress.totalBytes > 0
          ? downloadProgress.totalBytes
          : updateInfo.sizeBytes && updateInfo.sizeBytes > 0
          ? updateInfo.sizeBytes
          : 0;
      const percent =
        total > 0
          ? Math.min(
              100,
              Math.round((downloadProgress.bytesWritten / total) * 100),
            )
          : 0;
      return [
        {
          id: 'update-progress',
          name: `正在下载安装包 ${percent}%`,
          sub:
            total > 0
              ? `${formatBytes(downloadProgress.bytesWritten)} / ${formatBytes(
                  total,
                )} · ${percent}%`
              : formatBytes(downloadProgress.bytesWritten),
          tone: 'music',
        },
      ];
    }
    if (installing) {
      return [
        {
          id: 'update-installing',
          name: '正在调起系统安装…',
          sub: '请在系统安装界面确认安装',
          tone: 'music',
        },
      ];
    }
    if (installStatus === 'needs_permission') {
      return [
        {
          id: 'update-perm-tip',
          name: '请先允许安装未知应用',
          sub: '在系统设置中允许本应用安装未知应用后返回，点击「重新安装」',
          tone: 'danger',
        },
        {
          id: 'update-install-retry',
          name: '重新安装',
          sub: '已授权后点击重试',
          tone: 'live',
        },
      ];
    }
    if (installStatus === 'error') {
      const isInstallError = downloadedApk !== null;
      return [
        {
          id: 'update-error-tip',
          name: isInstallError ? '安装未完成' : '下载未完成',
          // 原始 installError 仅保存在状态 / 日志中，这里只给友好指引
          sub: installError
            ? isInstallError
              ? '未能打开系统安装界面，请重新尝试'
              : '安装包下载失败，请检查网络后重试'
            : '点击重试',
          tone: 'danger',
        },
        {
          id: 'update-install-retry',
          name: isInstallError ? '重新安装' : '重新下载',
          sub: isInstallError ? '再次调起系统安装' : '重新下载安装包',
          tone: 'live',
        },
      ];
    }
    if (installStatus === 'started') {
      return [
        {
          id: 'update-started-tip',
          name: '已调起系统安装',
          sub: '请在系统界面完成安装；如已取消可点击重新安装',
          tone: 'live',
        },
        {
          id: 'update-install-retry',
          name: '重新安装',
          sub: '再次调起系统安装',
          tone: 'live',
        },
      ];
    }
    const items: SheetItem[] = (updateInfo.notes ?? []).map((note, idx) => ({
      id: `update-note-${idx}`,
      name: note,
      tone: 'brand' as const,
    }));
    const sizeText =
      updateInfo.sizeBytes && updateInfo.sizeBytes > 0
        ? ` · ${formatBytes(updateInfo.sizeBytes)}`
        : '';
    items.push({
      id: 'update-install',
      name: '立即更新',
      sub: `下载并安装${sizeText}`,
      tone: 'live',
    });
    return items;
  })();

  const sheetSubParts: string[] = [];
  if (updateInfo?.publishedAt) {
    sheetSubParts.push(`发布 ${updateInfo.publishedAt}`);
  }
  if (updateInfo?.sizeBytes && updateInfo.sizeBytes > 0) {
    sheetSubParts.push(formatBytes(updateInfo.sizeBytes));
  }
  if (updateInfo?.force) {
    sheetSubParts.push('必须更新');
  }
  const sheetSub = sheetSubParts.join(' · ') || undefined;
  const cancelText = downloading
    ? '取消下载'
    : updateInfo?.force &&
      installStatus !== 'started' &&
      installStatus !== 'needs_permission'
    ? '必须更新'
    : '取消';

  return (
    <Sheet
      visible={updateSheetVisible}
      title={updateInfo ? `发现新版本 ${updateInfo.versionName}` : '软件更新'}
      sub={sheetSub}
      items={sheetItems}
      cancelText={cancelText}
      onClose={handleSheetClose}
      onPick={handleSheetPick}
    />
  );
}
