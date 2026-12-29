/* eslint-disable */
/**
 * 临时自测脚本（不进 App 包）：
 * 用与 src/services/musicHost/pluginEngine.ts 相同的沙箱思路加载 server/plugins-unified/musicfree/* 的 vendor.js，
 * 验证：
 *   1) 17 个 MusicFree 插件能否在宿主白名单下全部加载；
 *   2) 并行搜索「绿色」各插件命中情况；
 *   3) mf-03（云音乐 酷我非VIP）对「绿色 - 陈雪凝」调用 getMediaSource 取真实播放链，
 *      打印 url host 并用 axios Range 0-2047 探测状态码（期望 200/206）。
 */
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..', 'yuedong-app');
const requireFromApp = createRequire(path.join(APP_DIR, 'package.json'));

const axios = requireFromApp('axios');
const CryptoJs = requireFromApp('crypto-js');
const cheerio = requireFromApp('cheerio');
const dayjs = requireFromApp('dayjs');
const he = requireFromApp('he');
const qs = requireFromApp('qs');
const bigInt = requireFromApp('big-integer');

/* ---------------- 与 pluginEngine.ts 一致的沙箱 ---------------- */
const packages = {};
for (const [name, mod] of Object.entries({
  axios,
  'crypto-js': CryptoJs,
  cheerio,
  dayjs,
  he,
  qs,
  'big-integer': bigInt,
})) {
  if (mod && (typeof mod === 'object' || typeof mod === 'function')) {
    try {
      mod.default = mod;
    } catch {
      // ignore
    }
  }
  packages[name] = mod;
}
axios.defaults.timeout = 12000;

const missingRequires = [];
function sandboxRequire(name) {
  const pkg = packages[name];
  if (!pkg) {
    missingRequires.push(name);
    throw new Error(`插件依赖不在宿主白名单中：${name}`);
  }
  return pkg;
}
const sandboxConsole = {
  log: (...args) => console.log('[plugin]', ...args),
  info: (...args) => console.info('[plugin]', ...args),
  warn: (...args) => console.warn('[plugin]', ...args),
  error: (...args) => console.error('[plugin]', ...args),
  debug: (...args) => console.debug('[plugin]', ...args),
};
function createSandboxEnv() {
  const vars = {};
  return {
    getUserVariables: () => vars,
    get userVariables() {
      return vars;
    },
    getAppVersion: () => '0.1.0',
    appVersion: '0.1.0',
    os: 'android',
    lang: 'zh-CN',
  };
}
const sandboxProcess = {
  platform: 'android',
  version: '0.1.0',
  env: {NODE_ENV: 'production'},
};

function snapshotConsole() {
  const snapshot = {};
  for (const name of ['log', 'warn', 'info', 'error', 'debug', 'trace', 'table']) {
    if (typeof console[name] === 'function') snapshot[name] = console[name];
  }
  return snapshot;
}
function restoreConsole(snapshot) {
  for (const name of Object.keys(snapshot)) {
    try {
      console[name] = snapshot[name];
    } catch {
      // ignore
    }
  }
}

function loadPluginFromCode(code, filename) {
  if (typeof code !== 'string' || !code.trim()) {
    throw new Error(`插件脚本为空（${filename}）`);
  }
  const moduleObj = {exports: {}};
  const initialExports = moduleObj.exports;
  const consoleSnapshot = snapshotConsole();
  try {
    const factory = new Function(
      `'use strict';\nreturn function(require, __musicfree_require, module, exports, console, env, URL, process) {\n${code}\n};`,
    )();
    factory(
      sandboxRequire,
      sandboxRequire,
      moduleObj,
      initialExports,
      sandboxConsole,
      createSandboxEnv(),
      globalThis.URL,
      sandboxProcess,
    );
  } catch (err) {
    throw new Error(`插件脚本执行失败（${filename}）：${err?.message ?? err}`);
  } finally {
    // 混淆插件（如 mf-11/jsjiami）会把 global.console 方法替换为空函数，加载后恢复
    restoreConsole(consoleSnapshot);
  }
  const exported = moduleObj.exports;
  const instance =
    exported && typeof exported === 'object' && exported.default
      ? exported.default
      : exported;
  if (!instance || typeof instance !== 'object') {
    throw new Error(`插件脚本未导出有效实例（${filename}）`);
  }
  return instance;
}

function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${label}超时（${Math.round(ms / 1000)}s）`)),
      ms,
    );
    promise.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      err => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

/* ---------------- 1. 加载 17 个 MusicFree 插件 ---------------- */
const serverDir = path.resolve(__dirname, '..', 'server', 'plugins-unified');
const manifest = JSON.parse(
  fs.readFileSync(path.join(serverDir, 'plugins_manifest.json'), 'utf8'),
);
const mfPlugins = manifest.plugins.filter(p => p.origin === 'musicfree');
const instances = new Map();

console.log('=== [1] 插件加载（白名单沙箱） ===');
for (const plugin of mfPlugins) {
  const vendorPath = path.join(serverDir, plugin.dir, 'vendor.js');
  try {
    const code = fs.readFileSync(vendorPath, 'utf8');
    const instance = loadPluginFromCode(code, `${plugin.id}/vendor.js`);
    instances.set(plugin.id, {meta: plugin, instance});
    const methods = Object.keys(instance).filter(
      k => typeof instance[k] === 'function',
    );
    console.log(
      `[OK] ${plugin.id} ${plugin.name} platform=${instance.platform} methods=${methods.length}`,
    );
  } catch (err) {
    console.log(`[FAIL] ${plugin.id} ${plugin.name}: ${err.message}`);
  }
}
console.log(
  `加载成功 ${instances.size}/${mfPlugins.length}` +
    (missingRequires.length
      ? `；未在白名单的 require: ${[...new Set(missingRequires)].join(', ')}`
      : '；无白名单外 require'),
);

/* ---------------- 2. 并行搜索「绿色」 ---------------- */
const keyword = '绿色';
console.log(`\n=== [2] 并行搜索「${keyword}」 ===`);
const searchResults = await Promise.allSettled(
  [...instances.entries()].map(async ([id, {meta, instance}]) => {
    if (typeof instance.search !== 'function') {
      return {id, name: meta.name, songs: [], error: '插件未实现 search'};
    }
    try {
      const result = await withTimeout(
        Promise.resolve().then(() => instance.search(keyword, 1, 'music')),
        15000,
        `${id} 搜索`,
      );
      const songs = Array.isArray(result?.data) ? result.data : [];
      return {id, name: meta.name, songs, error: null};
    } catch (err) {
      return {id, name: meta.name, songs: [], error: err.message};
    }
  }),
);
const flat = [];
for (const item of searchResults) {
  if (item.status === 'rejected') {
    console.log(`[ERR] rejected: ${item.reason?.message ?? item.reason}`);
    continue;
  }
  const v = item.value;
  flat.push(v);
  if (v.error) {
    console.log(`[ERR] ${v.id} ${v.name}: ${v.error}`);
  } else {
    const first = v.songs[0];
    console.log(
      `[OK] ${v.id} ${v.name}: ${v.songs.length} 首${
        first ? `，首条：${first.title} - ${first.artist}` : ''
      }`,
    );
  }
}
console.log(`搜索命中插件 ${flat.filter(v => v.songs.length > 0).length}/${flat.length}`);

/* ---------------- 3. mf-03 取链 + Range 探测 ---------------- */
const targetId = 'mf-03';
const target = instances.get(targetId);
const targetResult = flat.find(v => v.id === targetId);
console.log(`\n=== [3] ${targetId}（${target?.meta.name ?? '未加载'}）取链 ===`);
if (!target || !targetResult || targetResult.songs.length === 0) {
  console.error('mf-03 无搜索结果，无法继续取链');
  process.exit(1);
}
const picked =
  targetResult.songs.find(
    s => String(s.title).includes('绿色') && String(s.artist).includes('陈雪凝'),
  ) ?? targetResult.songs[0];
console.log(
  `选中：${picked.title} - ${picked.artist} | id=${picked.id} | platform=${picked.platform}`,
);
const source = await withTimeout(
  Promise.resolve().then(() => target.instance.getMediaSource(picked, 'standard')),
  15000,
  'mf-03 getMediaSource',
);
const safeUrl = source?.url
  ? source.url.length > 140
    ? `${source.url.slice(0, 140)}…`
    : source.url
  : String(source?.url);
console.log(
  `getMediaSource：url=${safeUrl} headers=${JSON.stringify(source?.headers ?? {})} userAgent=${source?.userAgent ?? '-'}`,
);
if (!source?.url) {
  console.error('mf-03 未返回 url');
  process.exit(1);
}
let host = '(invalid)';
try {
  host = new URL(source.url).host;
} catch {
  // ignore
}
console.log(`url host：${host}`);

const headers = {...(source.headers ?? {})};
if (
  source.userAgent &&
  !Object.keys(headers).some(k => k.toLowerCase() === 'user-agent')
) {
  headers['User-Agent'] = source.userAgent;
}
const probe = await axios.get(source.url, {
  headers: {...headers, Range: 'bytes=0-2047'},
  responseType: 'arraybuffer',
  timeout: 15000,
  validateStatus: () => true,
});
console.log(
  `Range 0-2047 探测：status=${probe.status} content-type=${
    probe.headers['content-type'] ?? '-'
  } content-range=${probe.headers['content-range'] ?? '-'} bytes=${
    probe.data?.byteLength ?? 0
  }`,
);
const ok = probe.status === 200 || probe.status === 206;
console.log(ok ? 'SELFTEST OK' : 'SELFTEST FAIL');
process.exit(ok ? 0 : 1);
