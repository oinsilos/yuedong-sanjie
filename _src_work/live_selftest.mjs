/**
 * 直播源自测（Node 24）：
 *   1) 拉取远程 live_verified.json（失败回退本地 server/live/live_verified.json）；
 *   2) 用 TypeScript 转译 yuedong-app/src/services/liveApi.ts 为 CJS 并加载
 *      （仅把 './remoteSources' 替换为 stub，其余代码与 App 内完全一致）；
 *   3) 校验 fetchLiveSources（远程/兜底）、parseTxt / parseM3u 边界用例；
 *   4) 对 txt 源与 m3u 源各至少 1 个真实拉取频道列表，打印频道数 / 前 5 个频道 / 分组；
 *   5) 对至少 1 个频道 m3u8 URL 做 HTTP 探测（状态码 + 是否含 #EXTM3U）。
 */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const appDir = path.join(root, 'yuedong-app');
const require = createRequire(import.meta.url);
const ts = require(path.join(appDir, 'node_modules', 'typescript'));

const REMOTE_VERIFIED_URL =
  'https://api.vip8pro.dpdns.org/sources/live/live_verified.json';
const LOCAL_VERIFIED_PATH = path.join(root, 'server', 'live', 'live_verified.json');

/* -------------------- 加载 liveApi.ts（TS 转译 + 仅 stub remoteSources） -------------------- */
function loadLiveApi() {
  const srcPath = path.join(appDir, 'src', 'services', 'liveApi.ts');
  const code = ts.transpileModule(fs.readFileSync(srcPath, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
  const state = {remoteSources: null};
  const moduleObj = {exports: {}};
  const customRequire = id => {
    if (id === './remoteSources') {
      return {loadLiveSources: async () => state.remoteSources};
    }
    return require(id);
  };
  new Function('require', 'module', 'exports', code)(
    customRequire,
    moduleObj,
    moduleObj.exports,
  );
  return {liveApi: moduleObj.exports, state};
}

/* -------------------- 工具 -------------------- */
async function fetchWithTimeout(url, timeoutMs) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: {Accept: 'application/json, text/plain, */*'},
      signal: ac.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

async function probeStream(url, timeoutMs = 8000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, {signal: ac.signal});
    let head = '';
    if (res.body) {
      const reader = res.body.getReader();
      const {value} = await reader.read();
      if (value) head = Buffer.from(value).toString('utf8').slice(0, 320);
      try {
        await reader.cancel();
      } catch {
        // ignore
      }
    } else {
      head = (await res.text()).slice(0, 320);
    }
    return {
      status: res.status,
      ok: res.ok,
      contentType: res.headers.get('content-type') || '',
      head: head.replace(/\r?\n/g, ' | '),
    };
  } finally {
    clearTimeout(timer);
  }
}

function short(url) {
  return url.length > 90 ? `${url.slice(0, 87)}...` : url;
}

function printChannels(label, channels) {
  console.log(`\n[${label}] 频道数=${channels.length}`);
  console.log('  前 5 个频道：');
  channels.slice(0, 5).forEach((c, i) => {
    console.log(
      `   ${i + 1}. ${c.name} | group=${c.group} | logo=${c.logo} | url=${short(c.url)}`,
    );
  });
  const counts = new Map();
  for (const c of channels) counts.set(c.group, (counts.get(c.group) ?? 0) + 1);
  const topGroups = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([g, n]) => `${g}:${n}`)
    .join(', ');
  console.log(`  分组数=${counts.size}；高频分组：${topGroups}`);
}

/* -------------------- 主流程 -------------------- */
async function main() {
  console.log('=== 直播源自测', new Date().toISOString(), '===');

  // 1. 源清单
  let verified = null;
  let manifestOrigin = '';
  try {
    const text = await fetchWithTimeout(REMOTE_VERIFIED_URL, 15000);
    verified = JSON.parse(text);
    manifestOrigin = `远程 ${REMOTE_VERIFIED_URL}`;
  } catch (err) {
    console.log(`远程 live_verified.json 拉取失败（${err.message}），回退本地文件`);
    verified = JSON.parse(fs.readFileSync(LOCAL_VERIFIED_PATH, 'utf8'));
    manifestOrigin = `本地 ${LOCAL_VERIFIED_PATH}`;
  }
  console.log(`源清单来源：${manifestOrigin}；共 ${verified.length} 条`);

  const {liveApi, state} = loadLiveApi();

  // 2. fetchLiveSources：远程 / 兜底
  state.remoteSources = verified;
  const remoteRes = await liveApi.fetchLiveSources();
  console.log(
    `\n[fetchLiveSources 远程] remote=${remoteRes.remote} sources=${remoteRes.sources.length} 首个=${remoteRes.sources[0]?.name}`,
  );
  state.remoteSources = null;
  const fallbackRes = await liveApi.fetchLiveSources();
  console.log(
    `[fetchLiveSources 兜底] remote=${fallbackRes.remote} sources=${fallbackRes.sources.length} 首个=${fallbackRes.sources[0]?.name}`,
  );
  console.log(
    '  远程源排序（前 5）：' +
      remoteRes.sources
        .slice(0, 5)
        .map(s => `${s.name}(${s.probeOk}/${s.probeTotal})`)
        .join(', '),
  );

  // 3. 解析边界用例
  const txtSample = [
    '热门频道,#genre#',
    '',
    'CCTV-1综合,http://a.example/cctv1.m3u8',
    'CCTV-1综合,http://a.example/cctv1.m3u8',
    '多线频道,http://b.example/1.m3u8#http://b.example/2.m3u8',
    '竖线频道|http://c.example/live.m3u8',
    '# 注释行',
    '央视频道,#genre#',
    'CCTV-2,http://d.example/cctv2',
  ].join('\n');
  const txtCh = liveApi.parseTxt(txtSample);
  console.log(
    `\n[parseTxt 用例] 解析=${txtCh.length} 条：` +
      txtCh.map(c => `${c.name}/${c.group}/${short(c.url)}`).join(' ; '),
  );
  const m3uSample = [
    '#EXTM3U',
    '#EXTINF:-1 tvg-logo="http://x/logo.png" group-title="央视频道",CCTV-1',
    'http://e.example/cctv1.m3u8',
    '#EXTINF:-1 tvg-name="无分组台",测试频道',
    'http://f.example/test.m3u8',
    '#EXTGRP:地方频道',
    '#EXTINF:-1,某地方台',
    'http://g.example/local.m3u8',
    '#EXTINF:-1 group-title="央视频道",CCTV-1',
    'http://e.example/cctv1.m3u8',
  ].join('\n');
  const m3uCh = liveApi.parseM3u(m3uSample);
  console.log(
    `[parseM3u 用例] 解析=${m3uCh.length} 条：` +
      m3uCh.map(c => `${c.name}/${c.group}/${short(c.url)}`).join(' ; '),
  );
  console.log(
    `[parsePlaylist 自动识别] txt=${liveApi.parsePlaylist(txtSample, 'http://x/live.txt').length} 条，m3u=${liveApi.parsePlaylist(m3uSample, 'http://x/a.m3u').length} 条`,
  );

  // 4. 真实源拉取：txt 与 m3u
  const txtSource =
    remoteRes.sources.find(
      s => /\.txt(\?|$)/i.test(s.url) && (s.probeOk ?? 0) > 0,
    ) || remoteRes.sources.find(s => /\.txt(\?|$)/i.test(s.url));
  const m3uSource =
    remoteRes.sources.find(
      s => /\.m3u8?(\?|$)/i.test(s.url) && (s.probeOk ?? 0) > 0,
    ) || remoteRes.sources.find(s => /\.m3u8?(\?|$)/i.test(s.url));
  const extraSources = remoteRes.sources
    .filter(s => s !== txtSource && s !== m3uSource)
    .slice(0, 2);

  const parsedAll = [];
  const targets = [
    {label: 'txt 源', source: txtSource},
    {label: 'm3u 源', source: m3uSource},
    ...extraSources.map(s => ({label: '附加源', source: s})),
  ].filter(t => t.source);

  for (const {label, source} of targets) {
    console.log(
      `\n--- 拉取 ${label}：${source.name} (${source.url}) probe=${source.probeOk}/${source.probeTotal} ---`,
    );
    const t0 = Date.now();
    try {
      const channels = await liveApi.loadChannelsForSource(source);
      const ms = Date.now() - t0;
      printChannels(`${source.name} 耗时 ${ms}ms`, channels);
      parsedAll.push({source, channels});
      if (label === 'txt 源' || label === 'm3u 源') {
        const t1 = Date.now();
        const cached = await liveApi.loadChannelsForSource(source);
        console.log(
          `  缓存命中校验：sameRef=${cached === channels}，二次耗时=${Date.now() - t1}ms`,
        );
      }
    } catch (err) {
      console.log(`  拉取失败：${err.message}`);
    }
  }

  // 5. 流探测：优先从已解析频道中挑选 m3u8
  console.log('\n--- 频道流 HTTP 探测 ---');
  const candidates = [];
  for (const {source, channels} of parsedAll) {
    for (const c of channels) {
      if (/\.m3u8(\?|$)/i.test(c.url) && !/127\.0\.0\.1|localhost/i.test(c.url)) {
        candidates.push({source: source.name, channel: c});
      }
    }
  }
  // 优先挑央视/卫视/4K 等更可能稳定的样本
  candidates.sort((a, b) => {
    const score = x =>
      /CCTV|卫视|4K|测试/i.test(x.channel.name) ? 0 : 1;
    return score(a) - score(b);
  });
  const tried = [];
  let success = 0;
  for (const cand of candidates) {
    if (tried.length >= 8 || success >= 2) break;
    if (tried.includes(cand.channel.url)) continue;
    tried.push(cand.channel.url);
    try {
      const res = await probeStream(cand.channel.url);
      const hasExtm3u = /#EXTM3U/i.test(res.head);
      console.log(
        `  [${cand.source}] ${cand.channel.name} -> HTTP ${res.status} contentType=${res.contentType} 含#EXTM3U=${hasExtm3u}`,
      );
      console.log(`    url=${short(cand.channel.url)}`);
      console.log(`    head=${res.head.slice(0, 120)}`);
      if (res.ok && hasExtm3u) success += 1;
    } catch (err) {
      console.log(
        `  [${cand.source}] ${cand.channel.name} 探测失败：${err.message} url=${short(cand.channel.url)}`,
      );
    }
  }
  console.log(`\n流探测成功数（200 且含 #EXTM3U）：${success}`);
  if (success === 0) {
    console.log('警告：未探测到成功流（可能为网络限制），请查看上方各次尝试。');
  }
}

main().catch(err => {
  console.error('SELFTEST_FAILED:', err);
  process.exitCode = 1;
});
