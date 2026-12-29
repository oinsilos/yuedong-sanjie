# 悦动三界 · 架构分层方案（v2 目标架构）

- 日期：2026-12-29
- 适用范围：`yuedong-app/src`（React Native 0.76.5 + TypeScript strict + Hermes，仅 Android）
- 原则：单一职责、单向依赖、主题令牌单一来源、大文件只拆不堆、公共入口保持稳定（旧 import 路径不破坏）。

---

## 一、五层 + 一个原生桥接层

```
                    ┌──────────────────────────────────────────┐
 app/               │ 装配层：App 入口、Provider 组装、全局 Host │
                    └──────────────────┬───────────────────────┘
                                       │ 依赖 ↓
 navigation/        ┌──────────────────▼───────────────────────┐
 screens/           │ 路由页层（薄壳）：只做布局编排与参数解析    │
                    └──────────────────┬───────────────────────┘
 features/          │ 业务组件层：按领域组织，可复用、可组合     │
                    └──────────────────┬───────────────────────┘
 state/             │ 状态层：Context + slice hooks + 本地持久化 │
                    └──────────────────┬───────────────────────┘
 domains/           │ 领域层：纯业务模型/规则/服务，无 React UI  │
                    └──────────────────┬───────────────────────┘
 shared/ + theme/   │ 共享层 + 设计令牌（最底层，谁都可依赖）    │
                    └──────────────────────────────────────────┘
 native/            │ 原生桥接层（JS 封装）：供 state/features 调用，不反向依赖 UI
```

依赖方向（只允许从左到右/上到下，禁止反向与循环）：

1. `theme/`、`shared/` 不依赖任何上层；`shared/ui` 只依赖 `theme`。
2. `domains/*` 只依赖 `shared/`，禁止 import React 组件、screens、state、navigation。
3. `state/*` 依赖 `domains/`、`shared/`、`theme/`、`native/`；不得 import `features/`、`screens/`。
4. `features/*` 依赖 `state/`、`domains/`（只读纯函数/类型）、`shared/ui`、`theme/`、`native/`；不得 import `screens/`。
5. `screens/*` 只做参数解析、数据装配、布局组合，业务逻辑下沉到 features/state；不得直接写 AsyncStorage、不得直接调 `services` 旧路径（新代码统一走 domains/state）。
6. `navigation/` 只声明路由；`app/` 只做装配。

跨领域共享的内容库（收藏、书架、历史、搜索历史、下载任务）统一收敛到 `domains/library` 与 `state/library`，避免影视/音乐/书斋各自实现一套。

---

## 二、目标目录结构

```
src/
├── App.tsx                        # 兼容入口（转发 app/App）
├── app/
│   ├── App.tsx                    # Provider 装配、冷启动引导
│   └── bootstrap.ts               # 冷启动流程（源清单恢复、hydrate）
├── theme/
│   ├── tokens.ts                  # 唯一令牌来源（颜色/分类色/语义色/圆角/字号/间距/动效/阴影）
│   └── index.ts
├── shared/
│   ├── storage/
│   │   ├── keys.ts                # 全部本地存储 key 常量
│   │   └── kv.ts                  # JSON KV 封装（AsyncStorage，带容错）
│   ├── ui/                        # 纯 UI 基础组件（无业务知识）
│   │   ├── index.ts
│   │   ├── Icon.tsx / Cover.tsx / YButton.tsx / Chip.tsx / Sheet.tsx / Tag.tsx
│   │   ├── ListRow.tsx / StateView.tsx / SectionHeader.tsx / ProgressBar.tsx
│   │   └── SearchBar.tsx / SegmentedTabs.tsx / Avatar.tsx / Switch.tsx / Empty.tsx
│   ├── hooks/                     # useDebounce、usePersistentState 等
│   └── utils/                     # formatBytes、formatMtime 等纯函数
├── domains/
│   ├── vod/
│   │   ├── api/                   # vodApi 拆分：source / list / detail / search / legacy
│   │   ├── models.ts              # MaccmsItem/VodLine/VodEpisode 等类型与契约
│   │   └── downloader/            # vodDownloader 拆分：hls / segments / crypto / tasks / facade
│   ├── music/
│   │   ├── host/                  # pluginStore 拆分：registry / search / resolve / lyric / storage
│   │   ├── lx/                    # lxRuntime
│   │   └── models.ts
│   ├── book/
│   │   ├── engine/                # engine.ts 拆分：rule / parse / select / cookie / url / facade
│   │   ├── api/                   # bookApi
│   │   └── models.ts
│   ├── live/
│   │   └── api.ts
│   └── library/                   # 统一本地内容库（纯函数 + KV）
│       ├── favorites.ts           # 影视收藏
│       ├── bookshelf.ts           # 书架（含进度）
│       ├── readerPrefs.ts         # 阅读器 Aa 偏好
│       ├── searchHistory.ts       # 各域搜索历史
│       └── sources.ts             # 源清单/巡检/更新（从 services 迁入）
├── state/
│   ├── store/                     # AppStore 拆分
│   │   ├── AppStore.tsx           # Provider 装配 + 对外兼容导出
│   │   ├── types.ts               # StoreState / Action / AppStoreValue
│   │   ├── historyModel.ts        # 历史聚合/迁移/净化纯函数
│   │   ├── reducer.ts             # 纯 reducer
│   │   ├── usePlayback.ts         # 播放器控制 + 远程取链 + 音频回调
│   │   ├── useDownloads.ts        # 下载任务引擎（队列/并发/暂停续传/删除）
│   │   └── useLibraryActions.ts   # 歌单/收藏/历史/设置 actions
│   ├── library/                   # 收藏/书架/阅读偏好的响应式 hooks
│   └── playbackProgress.ts        # 窄订阅（保留原路径兼容）
├── features/
│   ├── home/                      # 首页业务组件（搜索入口、分类入口、继续观看、热门）
│   ├── vod/
│   │   ├── list/                  # 片库筛选、海报网格
│   │   ├── detail/                # 详情头部、选集、推荐
│   │   └── player/                # 播放器拆分：PlayerSurface/Controls/Gestures/EpisodeDrawer/HUD
│   ├── music/
│   │   ├── home/                  # 听音首页分轨、搜索历史、结果
│   │   └── player/                # 全屏播放器、歌词、队列、MiniPlayer
│   ├── book/
│   │   ├── home/                  # 书斋：继续阅读、书架、搜书
│   │   ├── detail/                # 书籍详情
│   │   └── reader/                # 阅读器：Aa 面板、目录、进度条、书签
│   ├── live/                      # 频道宫格、收藏置顶
│   ├── search/                    # 全局搜索前页、分组结果
│   ├── downloads/                 # 下载中心
│   ├── history/                   # 历史
│   └── settings/                  # 我的、关于、更新弹窗
├── screens/                       # 路由页（薄壳，路径与路由名保持兼容）
│   ├── main/                      # Home / Vod / Music / Book / Me / MiniPlayer
│   └── overlay/                   # Search / VodDetail / VodPlayer / MusicPlayer / Reader / Live /
│                                  # Playlists / PlaylistDetail / Downloads / History / About / BookDetail
├── navigation/                    # MainTabs / RootNavigator / types
├── components/                    # 兼容层：re-export shared/ui（旧 import 不破坏）
├── services/                      # 兼容层：re-export domains/*（迁移期间不破坏旧 import）
├── data/                          # 残留 mock（逐步清理，最终删除）
└── native/                        # 原生桥接层（JS 封装，P2 逐步接入）
    ├── index.ts
    ├── installer.ts / update.ts / inspection.ts
    ├── tts.ts / pip.ts / cast.ts / mediaSession.ts / widget.ts / blur.ts / brightness.ts
    └── android/                   # 原生模块 Kotlin/Java（AppInstaller 已有，后续补充）
```

统一别名：`@/` 指向 `src/`（现有 tsconfig 与 babel 已配置，不新增别名，避免构建风险）。

---

## 三、大文件拆分清单（先拆后改，保持行为不变）

| 文件 | 现状 | 拆到 | 公共入口 | 说明 |
|---|---|---|---|---|
| store/AppStore.tsx | ~85KB 单文件 | state/store/{types,historyModel,reducer,usePlayback,useDownloads,useLibraryActions}.ts + AppStore.tsx 装配 | 原路径原导出（`AppStoreProvider`/`useAppStore`/`AppStoreContext`） | 纯 reducer 与历史模型先独立；下载引擎与播放控制各自 hook；Provider 只做组合与 value 汇总 |
| screens/overlay/VodPlayerScreen.tsx | ~65KB | features/vod/player/{VodPlayerView,PlayerSurface,PlayerControls,EpisodeDrawer,LiveStage,usePlayerGestures,useVodPlayerSource,playerStyles} | 原路径 default export 薄壳 re-export | 单一 play state 契约不变；手势与 HUD 在新 features/vod/player |
| screens/main/MusicScreen.tsx | ~50KB | features/music/{MusicHomeView,MusicSearchBar,MusicResultList,MusicPlaylistRail,AddToPlaylistSheet,useMusicSearch} | 原路径 default export 薄壳 | 搜索/歌单/说明性 UI 分离 |
| services/musicHost/pluginStore.ts | ~52KB | domains/music/host/{types,registry,search,resolve,lyric,storage,pluginStore} | 原路径 re-export | LX/MusicFree 兼容逻辑不动，只按职责分层 |
| services/download/vodDownloader.ts | ~52KB | domains/vod/downloader/{hls,aes,segments,tasks,index} | 原路径 re-export | TS 流下载、AES-128 解密、续传、删目录语义不变 |
| services/book/engine.ts | ~100KB | domains/book/engine/{rule,parse,select,url,cookie,index} | 原路径 re-export | 最大文件，P1 阶段拆；先保持不动 |
| services/vodApi.ts | ~43KB | domains/vod/api/* | 原路径 re-export | P1 阶段拆 |
| services/remoteSources.ts | ~37KB | domains/library/sources/* | 原路径 re-export | P1 阶段拆 |

兼容策略：所有旧路径保留为 re-export 门面，外部不再新增对旧路径的引用；新代码引用 `@/domains/*`、`@/shared/*`、`@/state/*`、`@/features/*`。

---

## 四、主题令牌单一来源

- `theme/tokens.ts` 是唯一颜色来源；新增语义令牌：`category.{film,music,book,live}.{base,soft,ink,on}`、`text.{primary,secondary,tertiary}`、`radius.{xs,sm,md,lg,xl,pill}`；现有 `colors` 键保持兼容。
- 新组件只使用令牌；禁止在 feature/screen 中硬编码新的十六进制色值（媒体面黑底、渐变遮罩除外，且集中到 `theme/tokens.ts` 的 `media` 组）。
- 深色模式：P2 以 `theme/dark.ts` 映射同一组语义键，不改组件层键名。

---

## 五、状态层边界

- 低频持久化数据（收藏、书架、阅读偏好、搜索历史、设置）→ `domains/library` + `state/library` hooks（读 KV，写 KV，事件通知）。
- 高频播放（进度 500ms）→ 继续走 `playbackProgress.ts` 窄订阅，不进全局 Store。
- 下载任务引擎（队列/并发/暂停续传）→ `state/store/useDownloads.ts`，对外只暴露 `tasks/pauseTask/resumeTask/removeTask/startDownload/downloadMusic/downloadChapter/downloadVod`。
- 远程音源取链与队列切歌 → `state/store/usePlayback.ts`。
- 组件不直接读写 AsyncStorage；统一走 `shared/storage/kv.ts` 与 keys 常量。

---

## 六、原生桥接层（P2 立项，统一入口）

`native/` 封装 JS 侧调用，features 不直接写 `NativeModules.Xxx`：

| 能力 | JS 封装 | 原生侧 | 风险 |
|---|---|---|---|
| 应用安装/自更新 | native/installer.ts（已有 AppInstallerModule） | AppInstallerModule | 低 |
| 系统 TTS 听书 | native/tts.ts（TextToSpeech） | 新增 TtsModule.kt | 中，需重编译 |
| 系统画中画 | native/pip.ts（Activity.enterPictureInPictureMode） | MainActivity + configChanges | 中 |
| 投屏（DLNA） | native/cast.ts | 新增 CastModule（ cling/自研 SSDP，评估体积） | 高，需选型 |
| 通知栏/锁屏媒体控件 | native/mediaSession.ts（在 MusicPlayer 原生侧或 MediaSession 桥） | 新增 MediaSessionModule | 高 |
| 桌面小组件 | native/widget.ts（AppWidgetProvider） | 新增 WidgetProvider + RemoteViews | 高 |
| 真模糊 | native/blur.ts（RenderEffect/BlurMaskFilter 或原生 BlurView） | 原生视图组件 | 中 |
| 亮度/音量 | native/brightness.ts（WindowManager/AppOps） | 轻量桥接 | 低 |

所有原生能力必须先经 `native/` 封装并提供可降级 JS 实现（原生模块不存在时安全 no-op），保证 JS 侧可独立运行与自测。

---

## 七、迁移顺序（与版本阶段对齐）

M0 基础（v1.2 起步）
1. 本架构文档；`theme/tokens.ts` 语义令牌扩展；`shared/storage/{kv,keys}.ts`；`domains/library/{favorites,bookshelf,readerPrefs,searchHistory}.ts`。
2. 拆分 AppStore（先 reducer/historyModel/types，再 playback/download actions）。
3. 拆分 VodPlayerScreen / MusicScreen / pluginStore / vodDownloader（门面兼容）。

M1 v1.2 P0 功能（按模块并行，互不覆盖文件）
- 首页：搜索入口、状态胶囊/副标题、顶导滚动隐藏、下拉刷新、四分类色。
- 影视：详情页信息层级 + 真实收藏 + 续播主按钮；播放器手势/HUD/选集抽屉强化；直播宫格 + 收藏置顶 + 源名改"线路 N"。
- 听音：搜索历史、下一首播放、歌词点击/全屏歌词、横滑切歌/下拉收起、MiniPlayer 上下首、首页分轨。
- 书斋：真实书架/继续阅读、阅读器 Aa 面板 + 进度拖拽、书籍详情屏、搜索历史热词。
- 搜索：前页历史热词 + 分组结果 + 去 mock 回退。
- 下载/历史/我的/关于：信息架构重排、状态胶囊、删数量文案、更新弹窗分级。
- 全局：五状态组件、去技术化清理。

M2 v1.3 P1
- 细化阅读器（翻页模式、目录搜索、书签笔记、章末推荐、整本缓存标识）、书斋频道筛选与书架批量；听音结果分 Tab/联想/歌单内搜索/整单下载/批量；片库二级筛选、Hero 轮播、相似推荐、时间气泡/跳片头/清晰度；历史时间线/失效兜底；下载排序/搜索/批量/存储概览；更新分级。

M3 v2.0 P2（原生桥接层）
- native/ 逐项接入 TTS、PiP、投屏、MediaSession、桌面组件、真模糊、深色模式、长辈模式；每项必须独立开关 + 降级。

---

## 八、验证节奏（每阶段必须）

1. `npx tsc --noEmit` 0 错。
2. `_src_work` 自测全部通过（含新增的 library/storage/readerPrefs 自测）。
3. 同步 `src` 到 ASCII 副本 `D:/dev/yuedong-app`，`./gradlew assembleRelease assembleDebug --no-daemon` 成功；产物复制到 `dist/`，mapping 归档 `dist/mapping/mapping-vX.Y.Z.txt`。
4. 真机 RMX3370 + 模拟器冒烟（首页/片库/详情/播放器/听音/阅读/直播/搜索/下载/历史/我的/关于）。
5. 更新 `server/app_update.json`（versionCode/versionName/apkUrl/sizeBytes/sha256/notes）与 `HANDOFF.md`。