/* eslint-disable */
/**
 * 临时自测脚本（不进 App 包）：
 * 1) 用 TypeScript API 把 yuedong-app/src/services/musicHost/lxRuntime.ts transpile 成 CJS 后在 Node 中 require；
 * 2) 校验运行时自带 md5 / AES / buffer 编解码与 Node crypto 一致；
 * 3) 加载 server/plugins-unified/lx/lx-* 全部 7 个 vendor.js，waitLxInited，打印各源 sources/平台；
 * 4) 用《绿色》样本 musicInfo 调用 resolveWithLx，打印每个源取到的 url host，并用 axios Range 0-2047 探测状态。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Module = require('node:module');

const WORK_DIR = __dirname;
const ROOT_DIR = path.resolve(WORK_DIR, '..');
const APP_DIR = path.join(ROOT_DIR, 'yuedong-app');
const LX_SRC_DIR = path.join(ROOT_DIR, 'server', 'plugins-unified', 'lx');

function resolveModule(name) {
  const searchPaths = [
    path.join(WORK_DIR, 'node_modules'),
    path.join(APP_DIR, 'node_modules'),
  ];
  for (const base of searchPaths) {
    try {
      return require(require.resolve(name, {paths: [base]}));
    } catch {
      // try next
    }
  }
  return require(name);
}

const axios = resolveModule('axios');
axios.defaults.timeout = 15000;

/* ---------------- 1. transpile lxRuntime.ts ---------------- */
const ts = resolveModule('typescript');
const runtimePath = path.join(APP_DIR, 'src', 'services', 'musicHost', 'lxRuntime.ts');
const source = fs.readFileSync(runtimePath, 'utf8');
const output = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2019,
    esModuleInterop: true,
  },
  fileName: runtimePath,
}).outputText;

const runtimeModule = new Module(runtimePath);
runtimeModule.filename = runtimePath;
runtimeModule.paths = [
  path.join(WORK_DIR, 'node_modules'),
  path.join(APP_DIR, 'node_modules'),
];
runtimeModule._compile(output, runtimePath);
const {loadLxScript, waitLxInited, resolveWithLx} = runtimeModule.exports;

process.on('unhandledRejection', () => {});

/* ---------------- 2. 运行时基础能力自检 ---------------- */
async function checkRuntimePrimitives() {
  const probeCode = `
    lx.on(lx.EVENT_NAMES.request, function () {
      var md5 = lx.utils.crypto.md5('abc');
      var enc = lx.utils.crypto.aesEncrypt('hello world', 'aes-128-ecb', '1234567890123456', '');
      var hex = lx.utils.buffer.bufToString(enc, 'hex');
      var b64 = lx.utils.buffer.bufToString(enc, 'base64');
      var dec = lx.utils.buffer.bufToString(
        lx.utils.crypto.aesDecrypt(enc, 'aes-128-ecb', '1234567890123456', ''),
        'utf8'
      );
      var fromB64 = lx.utils.buffer.bufToString(lx.utils.buffer.from(b64, 'base64'), 'hex');
      return {url: 'https://example.com/check/' + md5 + '/' + hex + '/' + b64 + '/' + dec + '/' + fromB64};
    });
    lx.send(lx.EVENT_NAMES.inited, {sources: {kw: {type: 'music', actions: ['musicUrl'], qualitys: ['128k']}}});
  `;
  const state = loadLxScript(probeCode, 'runtime-probe');
  const inited = await waitLxInited(state, 1000);
  const res = await resolveWithLx(state, 'kw', {}, '128k', 3000);
  const parts = res.url.split('/');
  const [md5Val, hexVal, b64Val, decVal, fromB64Val] = parts.slice(4);
  const expectedMd5 = crypto.createHash('md5').update('abc').digest('hex');
  const cipher = crypto.createCipheriv('aes-128-ecb', Buffer.from('1234567890123456'), null);
  const expectedHex = Buffer.concat([cipher.update('hello world', 'utf8'), cipher.final()]).toString('hex');
  const ok =
    inited &&
    md5Val === expectedMd5 &&
    hexVal === expectedHex &&
    decVal === 'hello world' &&
    fromB64Val === expectedHex &&
    b64Val === Buffer.from(expectedHex, 'hex').toString('base64');
  console.log(
    `[PRIMITIVES] inited=${inited} md5=${md5Val === expectedMd5} aesHex=${hexVal === expectedHex} b64=${b64Val === Buffer.from(expectedHex, 'hex').toString('base64')} decrypt=${decVal === 'hello world'} => ${ok ? 'OK' : 'FAIL'}`,
  );
  if (!ok) {
    console.log('  detail:', {md5Val, expectedMd5, hexVal, expectedHex, b64Val, decVal, fromB64Val});
  }
}

/* ---------------- 3. 加载 7 个 LX vendor.js ---------------- */
async function loadAllSources() {
  const dirs = fs
    .readdirSync(LX_SRC_DIR)
    .filter(name => name.startsWith('lx-'))
    .sort();
  const loaded = [];
  for (const id of dirs) {
    const vendorPath = path.join(LX_SRC_DIR, id, 'vendor.js');
    if (!fs.existsSync(vendorPath)) continue;
    const code = fs.readFileSync(vendorPath, 'utf8');
    const startedAt = Date.now();
    const state = loadLxScript(code, id);
    const inited = await waitLxInited(state, 3000);
    const sources = (state.inited && state.inited.sources) || {};
    const platforms = Object.keys(sources);
    console.log(
      `[LOAD] ${id} inited=${inited} cost=${Date.now() - startedAt}ms platforms=[${platforms.join(',')}] errors=${JSON.stringify(state.errors)}`,
    );
    for (const p of platforms) {
      console.log(`       ${p}: qualitys=${JSON.stringify((sources[p] && sources[p].qualitys) || [])}`);
    }
    if (inited) loaded.push({id, state, platforms});
  }
  return loaded;
}

/* ---------------- 4. 取链 + Range 探测 ---------------- */
const SAMPLES = {
  wy: {songmid: '1345848098', copyrightId: '0', name: '绿色', singer: '陈雪凝'},
  kw: {songmid: '391875038', name: '绿色', singer: '陈雪凝'},
  tx: {songmid: '0021rBlZ1gQiLy', strMediaMid: '0021rBlZ1gQiLy', name: '绿色', singer: '陈雪凝'},
  kg: {
    songmid: '39080698852e5cc51f0571ef438db175',
    hash: '39080698852e5cc51f0571ef438db175',
    name: '绿色',
    singer: '陈雪凝',
  },
};

async function probeUrl(url, headers) {
  try {
    const res = await axios.get(url, {
      headers: {...(headers || {}), Range: 'bytes=0-2047'},
      responseType: 'arraybuffer',
      timeout: 12000,
      validateStatus: () => true,
    });
    return {
      status: res.status,
      contentType: res.headers['content-type'] || '-',
      bytes: res.data ? res.data.byteLength || res.data.length || 0 : 0,
    };
  } catch (err) {
    return {status: `ERR:${err && err.message ? err.message : err}`, contentType: '-', bytes: 0};
  }
}

async function runConcurrency(items, limit, worker) {
  let next = 0;
  const runners = [];
  for (let i = 0; i < Math.min(limit, items.length); i++) {
    runners.push(
      (async () => {
        while (true) {
          const idx = next++;
          if (idx >= items.length) return;
          await worker(items[idx], idx);
        }
      })(),
    );
  }
  await Promise.all(runners);
}

async function main() {
  console.log('=== [1] 运行时基础能力 ===');
  await checkRuntimePrimitives();

  console.log('\n=== [2] 加载 7 个 LX vendor.js ===');
  const loaded = await loadAllSources();
  console.log(`加载完成：${loaded.length} 个 LX 源初始化成功`);

  console.log('\n=== [3] resolveWithLx 取链（《绿色》样本） ===');
  const tasks = [];
  for (const src of loaded) {
    for (const platform of Object.keys(SAMPLES)) {
      if (!src.platforms.includes(platform)) continue;
      tasks.push({src, platform});
    }
  }
  const results = [];
  await runConcurrency(tasks, 4, async ({src, platform}) => {
    const startedAt = Date.now();
    const label = `${src.id} ${platform}`;
    try {
      const resolved = await resolveWithLx(
        src.state,
        platform,
        SAMPLES[platform],
        '128k',
        12000,
      );
      let host = '(invalid)';
      try {
        host = new URL(resolved.url).host;
      } catch {
        // ignore
      }
      const probe = await probeUrl(resolved.url, resolved.headers);
      const ok = probe.status === 200 || probe.status === 206;
      results.push({label, ok, host, probe, cost: Date.now() - startedAt});
      console.log(
        `[${ok ? 'OK' : 'PROBE_FAIL'}] ${label} host=${host} probe=${probe.status} ct=${probe.contentType} bytes=${probe.bytes} cost=${Date.now() - startedAt}ms`,
      );
    } catch (err) {
      const message = err && err.message ? err.message : String(err);
      results.push({label, ok: false, error: message, cost: Date.now() - startedAt});
      console.log(`[FAIL] ${label} cost=${Date.now() - startedAt}ms err=${message.slice(0, 220)}`);
    }
  });

  const okList = results.filter(r => r.ok);
  console.log(
    `\n汇总：成功取链并探测通过 ${okList.length}/${tasks.length}；成功组合：${okList.map(r => r.label).join(', ') || '无'}`,
  );
  const anyOk = okList.length > 0;
  console.log(anyOk ? 'SELFTEST OK' : 'SELFTEST FAIL');
  process.exit(anyOk ? 0 : 1);
}

main().catch(err => {
  console.error('SELFTEST ERROR:', err);
  process.exit(1);
});
