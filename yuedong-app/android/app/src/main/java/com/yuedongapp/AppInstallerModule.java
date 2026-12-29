package com.yuedongapp;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.SystemClock;
import android.provider.Settings;

import androidx.core.content.FileProvider;

import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.WritableMap;

import java.io.File;

/**
 * 应用内自更新安装桥接：
 *   getAppVersion()                 读取真实 versionCode / versionName
 *   canInstallApks()                API 26+ 是否允许安装未知应用（低版本恒为 true）
 *   installApk(filePath)            校验文件 -> 无权限跳转授权页返回 needs_permission
 *                                   -> 有权限用 FileProvider + ACTION_VIEW 调起系统安装返回 started
 *   openInstallPermissionSettings() 打开系统「安装未知应用」授权页
 */
public class AppInstallerModule extends ReactContextBaseJavaModule {

    private static final String NAME = "AppInstaller";
    private static final String APK_MIME_TYPE = "application/vnd.android.package-archive";
    private static final long INSTALL_DEBOUNCE_MS = 1000L;

    private final Object installLock = new Object();
    private long lastInstallLaunchAt = 0L;

    public AppInstallerModule(ReactApplicationContext reactContext) {
        super(reactContext);
    }

    @Override
    public String getName() {
        return NAME;
    }

    @ReactMethod
    public void getAppVersion(Promise promise) {
        try {
            Context context = getReactApplicationContext();
            PackageManager pm = context.getPackageManager();
            PackageInfo info = pm.getPackageInfo(context.getPackageName(), 0);
            long versionCode;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                versionCode = info.getLongVersionCode();
            } else {
                versionCode = info.versionCode;
            }
            WritableMap result = Arguments.createMap();
            result.putDouble("versionCode", (double) versionCode);
            result.putString(
                    "versionName",
                    info.versionName == null ? "" : info.versionName);
            promise.resolve(result);
        } catch (Exception e) {
            promise.reject(
                    "ERR_APP_VERSION",
                    "读取应用版本失败：" + (e.getMessage() == null ? e.toString() : e.getMessage()),
                    e);
        }
    }

    @ReactMethod
    public void canInstallApks(Promise promise) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                boolean canInstall = getReactApplicationContext()
                        .getPackageManager()
                        .canRequestPackageInstalls();
                promise.resolve(canInstall);
            } else {
                promise.resolve(true);
            }
        } catch (Exception e) {
            promise.reject(
                    "ERR_INSTALL_PERMISSION",
                    "无法检查安装权限：" + (e.getMessage() == null ? e.toString() : e.getMessage()),
                    e);
        }
    }

    @ReactMethod
    public void openInstallPermissionSettings(Promise promise) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            promise.resolve(true);
            return;
        }
        try {
            Context context = getReactApplicationContext();
            Intent intent = new Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + context.getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(intent);
            promise.resolve(true);
        } catch (Exception e) {
            promise.reject(
                    "ERR_INSTALL_PERMISSION",
                    "无法打开未知来源安装权限设置：" + (e.getMessage() == null ? e.toString() : e.getMessage()),
                    e);
        }
    }

    @ReactMethod
    public void installApk(String filePath, Promise promise) {
        if (filePath == null || filePath.trim().isEmpty()) {
            promise.reject("ERR_INSTALL_ARGS", "安装包路径为空");
            return;
        }
        ReactApplicationContext context = getReactApplicationContext();
        String packageName = context.getPackageName();
        File apkFile = new File(filePath);
        if (!apkFile.exists() || !apkFile.isFile()) {
            promise.reject("ERR_INSTALL_FILE", "安装包不存在：" + filePath);
            return;
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            boolean canInstall;
            try {
                canInstall = context.getPackageManager().canRequestPackageInstalls();
            } catch (Exception e) {
                promise.reject(
                        "ERR_INSTALL_PERMISSION",
                        "无法检查安装权限：" + (e.getMessage() == null ? e.toString() : e.getMessage()),
                        e);
                return;
            }
            if (!canInstall) {
                try {
                    Intent settingsIntent = new Intent(
                            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                            Uri.parse("package:" + packageName));
                    settingsIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    context.startActivity(settingsIntent);
                    promise.resolve("needs_permission");
                } catch (Exception e) {
                    promise.reject(
                            "ERR_INSTALL_PERMISSION",
                            "无法打开未知来源安装权限设置：" + (e.getMessage() == null ? e.toString() : e.getMessage()),
                            e);
                }
                return;
            }
        }

        synchronized (installLock) {
            long now = SystemClock.elapsedRealtime();
            if (lastInstallLaunchAt > 0 && now - lastInstallLaunchAt < INSTALL_DEBOUNCE_MS) {
                promise.reject("ERR_INSTALL_BUSY", "正在调起系统安装，请稍候");
                return;
            }
            lastInstallLaunchAt = now;
        }

        try {
            Uri apkUri = FileProvider.getUriForFile(
                    context,
                    packageName + ".fileprovider",
                    apkFile);
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(apkUri, APK_MIME_TYPE);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            Activity activity = getCurrentActivity();
            if (activity != null) {
                activity.startActivity(intent);
            } else {
                context.startActivity(intent);
            }
            promise.resolve("started");
        } catch (Exception e) {
            synchronized (installLock) {
                lastInstallLaunchAt = 0L;
            }
            promise.reject(
                    "ERR_INSTALL",
                    "调起系统安装失败：" + (e.getMessage() == null ? e.toString() : e.getMessage()),
                    e);
        }
    }
}
