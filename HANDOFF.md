# 悦动三界 · 项目交接文档（HANDOFF）

- 交接日期：2026-12-29
- 当前版本：**1.1.0（versionCode 4）**，已构建并安装到真机 RMX3370
- 项目根：`d:\Desktop\项目\myfp-main\悦动三界\`
- App 工程：`yuedong-app/`（RN 0.76.5 + TS + Hermes + 正式签名 + R8）
- 上一轮迭代详细流水账已压缩进本文件附录 A；现役构建/开发指南见 [yuedong-app/README.md](file:///d:/Desktop/项目/myfp-main/悦动三界/yuedong-app/README.md)

---

## 1. 项目是什么

一套聚合四类已验证资源的 Android 应用（iOS 未做）：

| 板块 | 源类型 | 已验证数量 | 入口 |
|---|---|---|---|
| 影视 | 苹果 CMS / maccms 直采 | 11 站 | 首页「影视」卡 → 片库 → 详情 → 播放器 |
| 听音 | LX 脚本 + MusicFree 插件（统一契约 `yuedong-music-plugin/1`） | 24 插件（17 MusicFree + 7 LX） | 听音 Tab |
| 书斋 | Legado 阅读书源 | 709 可达 / 304 命中样例 | 书斋 Tab |
| 直播 | IPTV 多线路 | 11 源（1361 频道） | 首页「直播」卡 |

**硬约束**：APK 不内置任何源；首次启动自动拉取服务器清单并本地缓存（`ydsj_manifest_cache_v1` / `ydsj_domain_cache_v1`），之后冷启动零网络；只有「我的 → 关于 → 同步清单」手动强刷。内容数据始终实时请求。

## 2. 当前状态（已完成）

- 真机 RMX3370（Android 13）端到端验收通过：源同步、影视 HLS 播放/选集/倍速/全屏、音乐搜索/切歌/队列/随机循环/歌词源切换/下载（Range 分块续传）、书斋搜索/阅读、直播多线路/收藏、每日巡检、应用内自更新（本地测试服务器全流程）、真实封面、历史聚合与续播 seek。
- 性能专项已做：Cover 真图加载后卸载 SVG 树、进度心跳剥离全局 Store（`playbackProgress.ts` 窄订阅）、六大列表 FlatList/SectionList 回收。
- 界面去技术化已完成：无协议名/插件 id/HTTP 码/源数量/英文工程标签/文件路径外露。
- 旧历史数据迁移（剥集名后缀、净化 gsm3u8、回收进度）已在真机旧库上跑通。

## 3. 发布待办（最高优先级）

**用户需手动上传两个文件到生产服务器** `/opt/vip8pro-api/sources/`：

1. [server/app_update.json](file:///d:/Desktop/项目/myfp-main/悦动三界/server/app_update.json) → `/sources/app_update.json`
2. [server/app/yuedong-1.1.0.apk](file:///d:/Desktop/项目/myfp-main/悦动三界/server/app/yuedong-1.1.0.apk)（54,909,932 B，SHA-256 `70342ad784819611be56c4248a42cd773d37f78edf95ecfef3aaae00b98677bd`）→ `/sources/app/yuedong-1.1.0.apk`

上传后：老 code3 包启动 1.5s 后静默检测到新版 → 弹更新 Sheet → 下载校验 SHA-256 → 系统安装器覆盖。**1.0.0/code2 老包无更新入口，需手动装一次 1.1.0。**

## 4. 已知缺口 / 下一步计划（按优先级）

1. **真机回归 5 项未走完**（本轮模拟器/静态验证过）：歌词源 Sheet 切换、倍速听感、全屏返回手势、新建歌单弹窗、启动自动更新弹窗（生产清单未上传前弹窗不会出现）。
2. **影视缓存本地播放端到端**：短集完整下载 → 下载中心「播放缓存」本地 `.ts` 的 ExoPlayer 播放未真机点验（代码复核无阻塞；AES-128 解密 Node 已验证合法 TS）。
3. **残留 mock 清理**（低优先级）：`src/data/mock.ts` 仍被 `ALL_SONGS`（SearchScreen 本地队列）、`INITIAL_HISTORY`、`PLAYLISTS` 引用；VodScreen「精选」无结果时用 mockData.films 骨架（图床 URL 已被过滤）。
4. **片源广告**：《明日乐园》正片流内注入赌博广告帧（02685.com），同 CDN 无独立广告分片，无法通用安全过滤 → 建议换集/换源；要做「源广告识别/跳过片头」需逐源样本，用户未要求前不做。
5. **旧历史首次续播**：无 `positionSec` 的旧记录首次从该集开头起一次，之后精准（已向用户说明）。
6. 音乐/章节下载暂停续传、跨插件歌词源可能 null、Android 24/25 安装未知来源弹窗未实测。

## 5. 技术陷阱（新接手必读）

### 构建

- **必须在 ASCII 副本 `D:/dev/yuedong-app` 构建**：每次构建前 `rm -rf /d/dev/yuedong-app/src && cp -r src /d/dev/yuedong-app/src`；改版本号还要同步 `android/app/build.gradle`。中文路径下 Gradle 必挂。
- 构建命令与环境变量见 README「构建」一节；签名凭据在 `android/keystore.properties`（不入库），release 缺凭据会抛明确 GradleException。
- 依赖基线锁死：reanimated 3.17.5 / react-native-svg 15.11.2 / safe-area-context 5.4.0——**勿升级**（svg 15.16 会触发 codegen 报错）。
- 构建产物校验：`python3 zipfile` 确认含 `assets/index.android.bundle`（Hermes 魔数 `c61fbc03…`）；`apksigner verify --print-certs` 应为 `CN=Yuedong Sanjie…`。

### 运行时

- **LX 插件在 Hermes 下不支持 `new Function` 里的 async**：6 个脚本已离线 Babel 预编译（`server/plugins-unified/lx/*/vendor.js` 带 `hermesPrecompiled` 标记）；lx-fish 的 javascript-obfuscator 自保护会在 Hermes 下死循环，已中和为 `void 0`；`while(!![])` 字符串轮转有 2000 次上限。**换 LX 源时必须同步做这两件事。**
- **直播 302 直链**：无媒体后缀的 URL 必须先 fetch 解析 302 最终地址并显式传 `type`（m3u8/mp4），ExoPlayer 才能播。
- **下载任务 ID 必须全局唯一**（`takeTaskId()`），id 冲突会写坏文件；删影视缓存任务要联动清 `vod/<taskId>` 目录（防穿越）。
- RNFS Android **不支持断点续传**：音乐下载用 `.part` + `Range` 分块自行实现，源站不支持 Range 时回退整文件重下。
- 有持续动画（旋转唱片/进度条）时 `uiautomator dump` 会失败 → 截图取证。
- 逍遥模拟器 screencap 白屏 → 用 `mcp_desktop-touch-mcp` 的 `screenshot`（windowTitle="逍遥模拟器9", mode="background"）。
- ColorOS（RMX3370）对 release 包 `dumpsys gfxinfo` 拒绝，性能数据只能靠主观。

### 改代码易犯的集成错误（本轮已踩过）

1. FlatList `ListFooterComponent` 后多一个 `}` → TS1003。
2. SectionList 的分组字段是 `items` 不是 `data` → TS2769。
3. `.then` 回调里 `remoteTrack.pluginId` 可能 undefined → 提前取变量 + early-return 守卫。
4. 「共 N 集」硬门槛：只取当前线路长度；详情胶囊只显示净化后 remarks；不要把 mock Hero 的「全16集」当当前选集。
5. 全局 Store 不要收高频进度（500ms onProgress）→ 用 `playbackProgress.ts` 窄订阅。

### 验证节奏

每次集成后必跑：`npx tsc --noEmit`（0 错）→ `_src_work/` 四个自测 → `codesight_refresh` → 构建 release+debug → 装真机/逍遥冒烟 → 更新 `dist/mapping/mapping-vX.Y.Z.txt` 与 `server/app_update.json`（含 sha256/size）。

## 6. 目录清单（清理后）

```
悦动三界/
├── HANDOFF.md                # 本文件
├── README 已并入 yuedong-app/README.md（现役）
├── 源验证报告.md              # 全量源实测记录（2026-12-28，含第 20 节约 1.1.0）
├── verification_summary.json # 源验证汇总数据
├── yuedong-app/             # RN 工程（源码 + android 壳）
├── server/                   # 生产静态源目录（直接部署）
│   ├── sources_manifest.json / app_update.json
│   ├── app/yuedong-1.1.0.apk
│   ├── vod/ live/ book/ music/ plugins-unified/
├── failed/                   # 未通过验证的源配置（不下发，留档）
├── app-ui/                   # 早期高保真 HTML 原型（设计令牌来源，只读）
├── dist/
│   ├── yuedong-release.apk   # 当前正式包 54,909,932 B
│   ├── yuedong-debug.apk
│   ├── mapping/             # R8 mapping（v1.0.0 / v1.0.1 / v1.1.0）
│   └── screenshots/        # 验收截图（p1~p6 / real-* / p6/，旧轮次已清理）
└── _src_work/               # 自测脚本与临时产物（不入库，勿当源码）
```

## 7. 环境与设备

- Windows；JDK 17 `D:/AAA_soft/1_environmental/jdk-17.0.12`；Android SDK `D:/AAA_soft/1_environmental/SDK`；Node 24。
- 真机 RMX3370（Android 13，arm64）adb `7e466dae`（有锁屏密码，用户手动解锁）。
- 逍遥模拟器 Android 9 adb `127.0.0.1:21503`（备用 `emulator-5554`）；AVD realme Android 14 x86_64（headless）。
- Python 命令一律 `python3`。

---

## 附录 A：历史迭代速查（第 1–12 轮）

| 轮 | 日期 | 主线 | 产物 SHA-256 前 8 位 |
|---|---|---|---|
| 1–3 | 12-28 | RN 脚手架 → 原生壳 → 首版 release（debug 签名） | eff3b6a9 / 284bd397 / fa75f22f |
| 4 | 12-29 | 正式签名 + R8 + 端到端验收 | 474e7d0a |
| 5 | 12-29 | 真机修复：直播 302、Sheet 动画、切歌/队列、书源正文清理 | df104fca |
| 6 | 12-29 | LX 7 源 Hermes 兼容（Babel 预编译 + fish 中和）+ 书斋降权 | 53b36db8 |
| 7 | 12-29 | 歌单真实曲目、离线播放、HLS 缓存（AES-128）、真实历史、直播收藏、巡检 | fa31e63b |
| 8 | 12-29 | 音乐 Range 续传、巡检按项超时、书斋 21 host 降权、发版治理（图标/权限/keystore 外置）→ **1.0.0/code2** | 83b6dba6 |
| 9 | 12-29 | 真实封面、应用内自更新、HLS 4 并发 → **1.0.1/code3** | 7f902546 |
| 10 | 12-29 | 源加载流程定稿（首启拉取、之后手动同步）、删任务清目录、SHA-256 强校验、UI 去技术化 | e2f19796 |
| 11 | 12-29 | 卡顿/排版专项：Cover 减重、进度窄订阅、列表虚拟化、播放器/阅读器排版 | 29ce843c |
| 12 | 12-29 | 集数/选集/历史/分类全链路修复、去假数据、IA 重构（首页功能区+关于页+UpdateHost）→ **1.1.0/code4** | 70342ad7 |
