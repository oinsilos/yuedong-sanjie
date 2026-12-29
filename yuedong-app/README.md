# 悦动三界 · YuedongApp

聚合类 Android App：**影视（maccms）、听音（LX / MusicFree 插件）、书斋（Legado 书源）、直播（IPTV）**。所有资源源**不内置**，首次启动从服务器拉取清单并本地缓存，之后冷启动零网络；内容数据（列表/搜索/正文/取链）仍实时请求。

- 技术栈：React Native 0.76.5 + TypeScript 5.9 + Hermes；正式签名 + R8 混淆。
- 当前版本：**1.1.0（versionCode 4）**，包名 `com.yuedongapp`，应用名「悦动三界」。
- 工程目录：`yuedong-app/`（中文路径下可跑 tsc / Metro / 自测，**不能直接构建 APK**）。

## 目录结构

```
yuedong-app/
├── index.js / app.json / babel.config.js / metro.config.js / tsconfig.json
├── android/                  # 原生壳（RN 0.76.5 官方模板，已接签名/R8/权限治理）
├── src/
│   ├── App.tsx               # SafeAreaProvider + AppStoreProvider + RootNavigator + ToastHost + UpdateHost
│   ├── theme/                # 设计令牌（禁止硬编码色值）
│   ├── types/                 # 领域类型 + RootStackParamList（导航契约）
│   ├── data/mock.ts          # 残留兜底数据（仅 ALL_SONGS / INITIAL_HISTORY / PLAYLISTS 引用，待清理）
│   ├── components/            # 组件库（含 Cover 真实封面、UpdateHost 自更新）
│   ├── store/AppStore.tsx     # Context + useReducer：播放器/歌单/下载/历史/旧数据迁移
│   ├── navigation/            # MainTabs(home/vod/music/book/me) + RootNavigator
│   ├── screens/
│   │   ├── main/              # Home / Vod / Music / Book / Me + MiniPlayer
│   │   └── overlay/          # Search/VodDetail/VodPlayer/MusicPlayer/Reader/Live/Playlists/PlaylistDetail/Downloads/History/About
│   └── services/
│       ├── manifest.ts        # 源清单拉取 + 缓存（ydsj_manifest_cache_v1 / ydsj_domain_cache_v1）
│       ├── remoteSources.ts   # 按域分发影视/直播/书源/音乐插件
│       ├── vodApi.ts          # 影视单一事实源（集数/线路/分类/进度契约，见下）
│       ├── vodCache.ts        # 已下载缓存索引
│       ├── vodDownloader.ts   # HLS 下载：AES-128 解密、4 并发分片、.part 续传、删任务清目录
│       ├── book/{bookApi,engine,gbkTable}.ts   # Legado 引擎 + 源健康降权
│       ├── liveApi.ts         # IPTV 多线路 + 收藏
│       ├── musicHost/{lxRuntime,pluginEngine,pluginStore}.ts  # 统一音源插件宿主（LX 已预编译兼容 Hermes）
│       ├── download/{downloader,vodDownloader,filename}.ts   # 音乐 Range 分块续传
│       ├── inspection.ts      # 每日巡检（按项独立超时）
│       ├── playbackProgress.ts # 进度窄订阅（useSyncExternalStore，避免全局重渲染）
│       └── update.ts          # 应用内自更新（下载 + SHA-256 强校验 + 安装）
└── android/keystore.properties   # 签名凭据（本地，不入库；模板见 keystore.properties.example）
```

## 构建（重要：必须在纯 ASCII 副本里构建）

Gradle 对中文路径敏感，构建前把 `src` 同步到 ASCII 副本：

```bash
rm -rf /d/dev/yuedong-app/src && cp -r src /d/dev/yuedong-app/src
# 若改了版本号，还要同步 android/app/build.gradle 的 versionCode/versionName

export JAVA_HOME="/d/AAA_soft/1_environmental/jdk-17.0.12"
export ANDROID_HOME="/d/AAA_soft/1_environmental/SDK"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$PATH"
cd /d/dev/yuedong-app/android && ./gradlew assembleRelease assembleDebug --no-daemon
```

产物：`android/app/build/outputs/apk/release/app-release.apk` 与 `debug/app-debug.apk`，复制回项目 `dist/yuedong-release.apk` / `dist/yuedong-debug.apk`；R8 mapping 归档到 `dist/mapping/mapping-vX.Y.Z.txt`。

- JDK 17 + Android SDK 35（NDK 27.1.12297006）；Gradle 8.10.2 / AGP 8.6.0 / Kotlin 1.9.24。
- `newArchEnabled=false`、`hermesEnabled=true`；release 用 `yuedong-release.keystore`（口令见 `android/keystore.properties`），开 R8 minify + shrinkResources。
- npm 用 `.npmrc` 的 npmmirror；依赖基线锁定 RN 0.76.5 / reanimated 3.17.5 / svg 15.11.2 / safe-area 5.4.0（勿升级）。

## 日常开发

```bash
cd yuedong-app
npm install --no-audit --no-fund
npx tsc --noEmit          # 必须 0 错
npx react-native start   # Metro（debug 包需 adb reverse tcp:8081）
```

自测脚本在 `_src_work/`（不入库、不入项目）：

```bash
cd d:/Desktop/项目/myfp-main/_src_work
node episodes_contract_selftest.mjs    # 53/0 影视集数契约
node vod_downloader_selftest.mjs      # 149/0 HLS 下载/解密/续传
node update_selftest.mjs              # 42/0 自更新
node vod_cover_selftest.mjs           # 25/0 封面
node book_engine_selftest.mjs        # 21/21 书源引擎
node live_selftest.mjs               # 直播多线路
```

改完代码先跑 `npx tsc --noEmit` 再用 `codesight_refresh` 更新索引。

## 关键设计约束（改动前必读）

1. **影视单一事实源**（`services/vodApi.ts`）：
   - `VodEpisode{index,name,url}` / `VodLine{name,episodes}` / `VodPlayInfo`；「共 N 集」= 当前线路集数，详情胶囊只显示净化后 remarks；
   - 详情 → 播放器导航参数固定 `{title,vodId?,sourceApi?,lines,lineIndex,epIndex,url,epName,totalCount}`；
   - 播放器只允许一个 `play` state；切集 `key={play.url}` 强制换流；进度只用真实 currentTime/duration 写入历史；
   - 历史聚合键 `vod:<vodId|剧名>`，续播按 `positionSec`（同集 >5s）seek。
2. **界面去技术化**：禁止对用户显示协议名、插件 id、HTTP 码、源数量、英文工程标签、文件路径、大段说明；卡片尺寸/圆角/间距统一、分组明确。
3. **源健康**：失败源不删除，持久化降权（书源 `ydsj_book_source_health_v1`），成功自动恢复。
4. **下载任务 ID 全局唯一**（`filename.ts takeTaskId()`），避免 id 冲突写坏文件。
5. **插件沙箱**：LX 脚本已离线 Babel 预编译兼容 Hermes（`hermesPrecompiled`）；fish 的自保护反调试已中和；`while(!![])` 有 2000 次上限兜底。

## 服务器侧（`server/`，静态目录直接部署）

- 生产清单：`https://api.vip8pro.dpdns.org/sources/sources_manifest.json`（`services/manifest.ts DEFAULT_MANIFEST_URL`）。
- 通过验证的源：影视 11 / 直播 11 / 书源 709（命中 304）/ 统一音乐插件 24（`server/plugins-unified/`，契约 `yuedong-music-plugin/1`）；未通过放项目根 `failed/`，不下发。
- 自更新：`server/app_update.json`（versionCode/versionName/apkUrl/sizeBytes/sha256/notes）+ `server/app/yuedong-<ver>.apk`。
- 完整验证记录见项目根 [源验证报告.md](file:///d:/Desktop/项目/myfp-main/悦动三界/源验证报告.md)。

## 当前版本与待办

- 当前发布：**1.1.0 / code4**（2026-12-29），APK 54,909,932 B，SHA-256 `70342ad7…77bd`。
- 待用户上传：`server/app_update.json` + `server/app/yuedong-1.1.0.apk` → `/opt/vip8pro-api/sources/`（APK 放 `/sources/app/`）。
- 剩余待办与技术陷阱见根目录 [HANDOFF.md](file:///d:/Desktop/项目/myfp-main/悦动三界/HANDOFF.md)。
