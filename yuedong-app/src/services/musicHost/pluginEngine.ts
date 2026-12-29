/**
 * 悦动三界 · MusicFree 插件执行引擎（精简版沙箱）
 *
 * 参考 Musicgo（MusicFree 0.6.2）的 Plugin.mountPlugin 实现：
 * - 用 new Function 注入 require / __musicfree_require / module / exports / console / env / URL / process，
 *   在隔离函数作用域内执行服务器下发的原始 MusicFree 插件脚本（vendor.js）；
 * - require 白名单仅暴露 17 个插件脚本实际用到的纯 JS 依赖；
 * - 统一补全 `.default` 互操作，兼容 `require('axios').default` 与 `require('axios')` 两种写法；
 * - 插件脚本不内置在 App 里，全部由 pluginStore 从服务器拉取后传入 loadPluginFromCode。
 */
import axios from 'axios';
import CryptoJs from 'crypto-js';
import * as cheerio from 'cheerio';
import dayjs from 'dayjs';
import he from 'he';
import qs from 'qs';
import bigInt from 'big-integer';

/** 插件内部 axios 默认超时（ms），避免插件请求挂死；单插件搜索/取链外层还有独立超时 */
export const PLUGIN_AXIOS_TIMEOUT_MS = 12000;

const APP_VERSION = '0.1.0';

export interface MusicFreeMusicItem {
  id?: string | number;
  title?: string;
  artist?: string;
  album?: string;
  artwork?: string;
  duration?: number;
  [key: string]: unknown;
}

export interface MusicFreeSearchResult {
  isEnd?: boolean;
  data?: MusicFreeMusicItem[];
  [key: string]: unknown;
}

export interface MusicFreeMediaSource {
  url?: string;
  headers?: Record<string, string>;
  userAgent?: string;
  [key: string]: unknown;
}

export interface MusicFreeLyric {
  lyric?: string;
  rawLrc?: string;
  lrc?: string;
  tlyric?: string;
  translation?: string;
  [key: string]: unknown;
}

/** MusicFree 插件实例（vendor.js 的 module.exports / default 导出） */
export interface MusicFreePluginInstance {
  platform?: string;
  name?: string;
  version?: string;
  author?: string;
  appVersion?: string;
  srcUrl?: string;
  primaryKey?: string[];
  cacheControl?: string;
  defaultSearchType?: string;
  supportedSearchType?: string[];
  userVariables?: Array<{key: string; name?: string; hint?: string}>;
  hints?: Record<string, string[]>;
  search?(
    query: string,
    page: number,
    type: string,
  ): Promise<MusicFreeSearchResult | null | undefined>;
  getMediaSource?(
    musicItem: MusicFreeMusicItem,
    quality: string,
  ): Promise<MusicFreeMediaSource | null | undefined>;
  getLyric?(
    musicItem: MusicFreeMusicItem,
  ): Promise<MusicFreeLyric | null | undefined>;
  getMusicSheetInfo?(sheetItem: unknown, page: number): Promise<unknown>;
  getAlbumInfo?(albumItem: unknown, page: number): Promise<unknown>;
  getArtistWorks?(artistItem: unknown, page: number, type: string): Promise<unknown>;
  getTopLists?(): Promise<unknown>;
  getTopListDetail?(topListItem: unknown, page: number): Promise<unknown>;
  importMusicSheet?(urlLike: string): Promise<unknown>;
  importMusicItem?(urlLike: string): Promise<unknown>;
  getMusicInfo?(musicItem: unknown): Promise<unknown>;
  getMusicComments?(musicItem: unknown, page?: number): Promise<unknown>;
  [key: string]: unknown;
}

/* ============================== 沙箱依赖白名单 ============================== */

let packagesPrepared = false;
const sandboxPackages: Record<string, unknown> = {};

function prepareSandboxPackages(): void {
  if (packagesPrepared) return;
  packagesPrepared = true;
  const raw: Record<string, unknown> = {
    axios,
    'crypto-js': CryptoJs,
    cheerio,
    dayjs,
    he,
    qs,
    'big-integer': bigInt,
  };
  Object.keys(raw).forEach(name => {
    const mod = raw[name];
    if (mod && (typeof mod === 'object' || typeof mod === 'function')) {
      // 统一 default 指向模块本身：既支持 require('axios').default.get，也支持 require('axios').get
      try {
        (mod as {default?: unknown}).default = mod;
      } catch {
        // 只读/冻结模块忽略
      }
    }
    sandboxPackages[name] = mod;
  });
  try {
    axios.defaults.timeout = PLUGIN_AXIOS_TIMEOUT_MS;
  } catch {
    // 忽略默认值设置失败
  }
}

function sandboxRequire(packageName: string): unknown {
  const pkg = sandboxPackages[packageName];
  if (!pkg) {
    throw new Error(`插件依赖不在宿主白名单中：${packageName}`);
  }
  return pkg;
}

const sandboxConsole = {
  log: (...args: unknown[]): void => {
    try {
      console.log('[plugin]', ...args);
    } catch {
      // ignore
    }
  },
  info: (...args: unknown[]): void => {
    try {
      console.info('[plugin]', ...args);
    } catch {
      // ignore
    }
  },
  warn: (...args: unknown[]): void => {
    try {
      console.warn('[plugin]', ...args);
    } catch {
      // ignore
    }
  },
  error: (...args: unknown[]): void => {
    try {
      console.error('[plugin]', ...args);
    } catch {
      // ignore
    }
  },
  debug: (...args: unknown[]): void => {
    try {
      console.debug('[plugin]', ...args);
    } catch {
      // ignore
    }
  },
};

function createSandboxEnv(): Record<string, unknown> {
  const vars: Record<string, string> = {};
  return {
    getUserVariables: () => vars,
    get userVariables() {
      return vars;
    },
    getAppVersion: () => APP_VERSION,
    appVersion: APP_VERSION,
    os: 'android',
    lang: 'zh-CN',
  };
}

const sandboxProcess = {
  platform: 'android',
  version: APP_VERSION,
  env: {NODE_ENV: 'production'},
};

type ConsoleMethodName =
  | 'log'
  | 'warn'
  | 'info'
  | 'error'
  | 'debug'
  | 'trace'
  | 'table';

/**
 * 部分混淆插件（如 jsjiami 保护的 mf-11）在加载时会通过
 * Function('return this')() 拿到全局对象并把 global.console 的方法替换成空函数；
 * 加载前后快照/恢复，避免影响 App 自身日志与调试。
 */
function snapshotConsole(): Partial<Record<ConsoleMethodName, unknown>> {
  const snapshot: Partial<Record<ConsoleMethodName, unknown>> = {};
  const target = console as unknown as Record<string, unknown>;
  (['log', 'warn', 'info', 'error', 'debug', 'trace', 'table'] as ConsoleMethodName[]).forEach(
    name => {
      if (typeof target[name] === 'function') snapshot[name] = target[name];
    },
  );
  return snapshot;
}

function restoreConsole(
  snapshot: Partial<Record<ConsoleMethodName, unknown>>,
): void {
  const target = console as unknown as Record<string, unknown>;
  Object.keys(snapshot).forEach(name => {
    try {
      target[name] = snapshot[name as ConsoleMethodName];
    } catch {
      // 忽略只读 console 环境
    }
  });
}

/**
 * 在沙箱中执行 vendor.js 文本并返回插件实例。
 * 执行失败 / 导出无效会抛出带文件名的明确错误，由调用方按插件隔离。
 */
export function loadPluginFromCode(
  code: string,
  filename?: string,
): MusicFreePluginInstance {
  prepareSandboxPackages();
  if (typeof code !== 'string' || !code.trim()) {
    throw new Error(`插件脚本为空${filename ? `（${filename}）` : ''}`);
  }
  const moduleObj: {exports: Record<string, unknown>} = {exports: {}};
  const initialExports = moduleObj.exports;
  const URLCtor = (globalThis as {URL?: unknown}).URL;
  const consoleSnapshot = snapshotConsole();

  let instance: unknown;
  try {
    // 与 Musicgo 一致：外层严格模式 + 内层函数注入参数，插件脚本在独立作用域执行
    // eslint-disable-next-line no-new-func
    const factory = new Function(
      `'use strict';
return function(require, __musicfree_require, module, exports, console, env, URL, process) {
${code}
};`,
    )() as (...args: unknown[]) => unknown;
    factory(
      sandboxRequire,
      sandboxRequire,
      moduleObj,
      initialExports,
      sandboxConsole,
      createSandboxEnv(),
      URLCtor,
      sandboxProcess,
    );
    const exported = moduleObj.exports as {default?: unknown} & Record<
      string,
      unknown
    >;
    instance =
      exported && typeof exported === 'object' && exported.default
        ? exported.default
        : exported;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(
      `插件脚本执行失败${filename ? `（${filename}）` : ''}：${msg}`,
    );
  } finally {
    restoreConsole(consoleSnapshot);
  }

  if (!instance || typeof instance !== 'object') {
    throw new Error(
      `插件脚本未导出有效实例${filename ? `（${filename}）` : ''}`,
    );
  }
  const plugin = instance as MusicFreePluginInstance;
  const hasMethod =
    typeof plugin.search === 'function' ||
    typeof plugin.getMediaSource === 'function' ||
    typeof plugin.getLyric === 'function';
  if (!plugin.platform && !hasMethod) {
    throw new Error(
      `插件导出缺少 platform / search / getMediaSource 等字段${filename ? `（${filename}）` : ''}`,
    );
  }
  return plugin;
}
