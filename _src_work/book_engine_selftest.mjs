/**
 * Legado 书源引擎 Node 自测（不依赖 RN 模块）：
 *   1) 规则语法单测：class/tag/id/text、索引/排除、&&/||、##、模板、JSONPath、XPath、JS、GBK 关键词编码；
 *   2) 读取本地 server/book/book_sources_hit.json（304 条），按与 bookApi 相同的「可解析性 + 原顺序」排序，
 *      取前 20 条真实请求 searchBook('史上最强炼气期')，统计成功/命中/失败原因；
 *   3) 对至少 2 个成功源继续 getBookInfo → getToc → getContent，打印章节数与正文前 80 字（不输出全文）。
 */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const appDir = path.join(root, 'yuedong-app');
const require = createRequire(path.join(appDir, 'package.json'));
const ts = require('typescript');

/* -------------------- 加载 engine.ts（TS 转译，仅依赖 axios/cheerio/he） -------------------- */
function transpile(relPath) {
  const srcPath = path.join(appDir, 'src', 'services', 'book', relPath);
  return ts.transpileModule(fs.readFileSync(srcPath, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
}

function runModule(code, customRequire) {
  const moduleObj = {exports: {}};
  new Function('require', 'module', 'exports', code)(
    customRequire,
    moduleObj,
    moduleObj.exports,
  );
  return moduleObj.exports;
}

function loadEngine() {
  const gbkTable = runModule(transpile('gbkTable.ts'), id => require(id));
  return runModule(transpile('engine.ts'), id => {
    if (id === './gbkTable') return gbkTable;
    return require(id);
  });
}

const engine = loadEngine();
const KEYWORD = '史上最强炼气期';
const TOP_N = 20;
const CONCURRENCY = 6;
const PER_SOURCE_TIMEOUT_MS = 10000;

/* ============================== 1. 规则语法单测 ============================== */

function assertEqual(actual, expected, label) {
  if (actual !== expected) {
    throw new Error(`[unit] ${label} 期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
  }
}

function runUnitTests() {
  const html = `<!doctype html><html><body>
    <ul class="list">
      <li class="item" data-id="1"><a class="title" href="/b/1.html" onclick="openBook('/b/1.html')">书名一 <span>完结</span></a>
        <span class="author">作者：甲</span></li>
      <li class="item" data-id="2"><a class="title" href="/b/2.html">书名二</a>
        <span class="author">作者：乙</span></li>
      <li class="item" data-id="3"><a class="title" href="/b/3.html">书名三</a>
        <span class="author">作者：丙</span></li>
    </ul>
    <div id="content">第一段<br>第二段&amp;实体<p>第三段</p></div>
    <div class="meta"><span>连载中</span></div>
  </body></html>`;
  const source = {bookSourceName: 'unit', bookSourceUrl: 'https://example.com'};
  const ctx = engine.createEvalContext(html, 'https://example.com/search?q=1', source, {
    key: '测试',
    page: '2',
  });
  const ev = (rule, seed) => engine.evalRuleString(rule, ctx, seed);
  const list = rule => engine.evalRuleList(rule, ctx);

  // 基础选择器 + 属性 + 索引/排除
  const items = list('class.item');
  assertEqual(items.length, 3, 'class.item 数量');
  assertEqual(ev('class.item.0@class.title@href'), '/b/1.html', 'class + 索引 + 属性');
  assertEqual(ev('class.item.-1@class.title@text'), '书名三', '负索引');
  assertEqual(ev('tag.ul@tag.li!0@tag.a.0@text'), '书名二', '排除索引 !0');
  assertEqual(ev('class.item.1:2@class.title@text'), '书名二\n书名三', '范围索引 .1:2');
  assertEqual(ev('id.content@textNodes').includes('第二段&实体'), true, 'textNodes + 实体解码');
  assertEqual(ev('id.content@html').includes('<br>'), true, '@html');
  assertEqual(ev('class.meta@tag.span@text'), '连载中', 'tag 链');
  assertEqual(ev('text.作者.0@text'), '作者：甲', 'text. 文本选择');

  // || 取首个非空；&& 拼接
  assertEqual(ev('class.none@text||class.title@text'), '书名一 完结\n书名二\n书名三', '|| 回退');
  assertEqual(ev('id.content@text&&class.meta@text').includes('连载中'), true, '&& 拼接');

  // ## 正则替换 / 提取
  assertEqual(ev('class.author@text##作者：'), '甲\n乙\n丙', '## 删除匹配');
  assertEqual(ev('class.title@text##(.*?) .*##$1'), '书名一\n书名二\n书名三', '## 分组替换');
  assertEqual(ev('class.item.0@class.title@onclick@js:result.match(/\'([^\']+)\'/)[1]'), '/b/1.html', '@onclick@js');

  // 模板
  assertEqual(ev('/search?q={{key}}&page={{page}}'), '/search?q=测试&page=2', '{{key}}/{{page}}');
  assertEqual(engine.encodeGbkPercent('史上最强炼气期'), '%CA%B7%C9%CF%D7%EE%C7%BF%C1%B6%C6%F8%C6%DA', 'GBK 关键词编码');

  // JS 块
  assertEqual(ev('class.item.0@class.title@href<js>result.replace(".html",".htm")</js>'), '/b/1.htm', '<js> 链式');

  // JSONPath / @json / 模板 JSON
  const jsonCtx = engine.createEvalContext('', 'https://api.example.com/search', source, {});
  jsonCtx.json = {
    data: {
      state: [
        {dataName: 'other', items: [{name: 'x'}]},
        {dataName: 'novel_search_list', items: [{name: '甲书', id: 1}, {name: '乙书', id: 2}]},
      ],
      volumes: [{chapters: [{n: '第一章'}]}],
    },
  };
  const jev = rule => engine.evalRuleString(rule, jsonCtx);
  assertEqual(jev("$.data.state[?(@.dataName == 'novel_search_list')].items[*].name"), '甲书\n乙书', 'JSONPath filter');
  assertEqual(jev('$..chapters[*].n'), '第一章', 'JSONPath 递归');
  assertEqual(jev('@json:$.data.state[0].items[0].name'), 'x', '@json 前缀');
  assertEqual(jev('{$.data.volumes[0].chapters[0].n}'), '第一章', '{$.x} 模板');

  // XPath 子集
  const xctx = engine.createEvalContext(
    `<div id="list"><dl><dt>最新</dt><dd><a href="/1">c1</a></dd><dd><a href="/2">c2</a></dd>
     <dt>正文</dt><dd><a href="/3">第一章</a></dd><dd><a href="/4">第二章</a></dd></dl></div>
     <meta property="og:novel:author" content="作者甲">`,
    'https://example.com/book/1',
    source,
  );
  const xlist = engine.evalRuleList('//*[@id="list"]//dt[2]/following-sibling::dd/a', xctx);
  assertEqual(xlist.length, 2, 'XPath following-sibling 数量');
  assertEqual(engine.evalRuleString('tag.a@href', xctx, {kind: 'elements', elements: [xlist[0]]}), '/3', 'XPath 结果 + 自匹配 tag.a');
  assertEqual(engine.evalRuleString('//meta[@property="og:novel:author"]/@content', xctx), '作者甲', 'XPath 属性');
  assertEqual(engine.evalRuleString('//*[@class="none"]/@href', xctx), '', 'XPath 空结果');

  console.log('[unit] 规则语法单测全部通过');
}

/* ============================== 2. 真实书源测试 ============================== */

function hasUnsupported(rule) {
  const r = String(rule || '');
  if (/@XPath:/i.test(r) || r.trim().startsWith('//')) return 'xpath';
  if (/@js:|<js>/i.test(r)) return 'js';
  return null;
}

function quality(source) {
  const rs = source.ruleSearch || {};
  const rt = source.ruleToc || {};
  const rc = source.ruleContent || {};
  const missing = [];
  if (!source.searchUrl) missing.push('searchUrl');
  if (!rs.bookList) missing.push('bookList');
  if (!rs.name) missing.push('name');
  if (!rs.bookUrl) missing.push('bookUrl');
  if (!rt.chapterList) missing.push('chapterList');
  if (!rt.chapterName) missing.push('chapterName');
  if (!rt.chapterUrl) missing.push('chapterUrl');
  if (!rc.content) missing.push('content');
  const unsupported = [];
  for (const [k, v] of [
    ['searchUrl', source.searchUrl],
    ['bookList', rs.bookList],
    ['bookUrl', rs.bookUrl],
    ['chapterList', rt.chapterList],
    ['chapterUrl', rt.chapterUrl],
    ['content', rc.content],
  ]) {
    const kind = hasUnsupported(v);
    if (kind) unsupported.push(`${k}:${kind}`);
  }
  return {complete: missing.length === 0, missing, unsupported};
}

function rankSources(list) {
  return list
    .map((source, idx) => {
      const q = quality(source);
      const clean = q.complete && q.unsupported.length === 0;
      return {source, idx, q, clean};
    })
    .sort((a, b) => {
      const ta = a.clean ? 0 : a.q.complete ? 1 : 2;
      const tb = b.clean ? 0 : b.q.complete ? 1 : 2;
      if (ta !== tb) return ta - tb;
      return a.idx - b.idx;
    });
}

function errorReason(err) {
  const code = err && err.code ? err.code : 'ERR';
  const msg = err && err.message ? String(err.message) : String(err);
  return `${code}:${msg.slice(0, 60)}`;
}

async function mapPool(items, concurrency, fn) {
  let next = 0;
  const workers = [];
  for (let i = 0; i < Math.min(concurrency, items.length); i++) {
    workers.push(
      (async () => {
        while (true) {
          const idx = next++;
          if (idx >= items.length) return;
          await fn(items[idx], idx);
        }
      })(),
    );
  }
  await Promise.all(workers);
}

async function main() {
  runUnitTests();

  const sourcesPath = path.join(root, 'server', 'book', 'book_sources_hit.json');
  const all = JSON.parse(fs.readFileSync(sourcesPath, 'utf8'));
  const ranked = rankSources(all);
  const cleanCount = ranked.filter(r => r.clean).length;
  const completeCount = ranked.filter(r => r.q.complete).length;
  console.log(
    `\n[data] 共 ${all.length} 条；规则完整 ${completeCount} 条；完整且无必需 JS/XPath ${cleanCount} 条`,
  );
  const picked = ranked.slice(0, TOP_N);
  console.log(`[data] 取排序后前 ${picked.length} 条真实测试 searchBook('${KEYWORD}')：`);

  const rows = new Array(picked.length);
  let okSearch = 0;
  let hitSearch = 0;
  let emptySearch = 0;
  const failureKinds = {};

  await mapPool(picked, CONCURRENCY, async (entry, i) => {
    const s = entry.source;
    const started = Date.now();
    try {
      const list = await engine.searchBook(s, KEYWORD, 1, {timeoutMs: PER_SOURCE_TIMEOUT_MS});
      const ms = Date.now() - started;
      okSearch++;
      if (list.length > 0) hitSearch++;
      else emptySearch++;
      rows[i] = {
        idx: entry.idx,
        name: s.bookSourceName,
        url: s.bookSourceUrl,
        ok: true,
        count: list.length,
        ms,
        first: list[0],
        source: s,
      };
    } catch (err) {
      const reason = errorReason(err);
      const kind = reason.split(':')[0];
      failureKinds[kind] = (failureKinds[kind] || 0) + 1;
      rows[i] = {
        idx: entry.idx,
        name: s.bookSourceName,
        url: s.bookSourceUrl,
        ok: false,
        reason,
        ms: Date.now() - started,
        source: s,
      };
    }
  });

  rows.forEach((r, i) => {
    if (!r) return;
    if (r.ok) {
      console.log(
        `  ${String(i + 1).padStart(2)}. [OK] ${r.name} | ${r.count} 条 | ${r.ms}ms | 首条: ${r.first ? r.first.name : '-'}`,
      );
    } else {
      console.log(`  ${String(i + 1).padStart(2)}. [FAIL] ${r.name} | ${r.reason} | ${r.ms}ms`);
    }
  });

  console.log(
    `\n[search 汇总] 测试 ${picked.length} 源：请求成功 ${okSearch}（命中≥1条 ${hitSearch}，0结果 ${emptySearch}），失败 ${picked.length - okSearch}`,
  );
  console.log('[search 失败分类]', JSON.stringify(failureKinds));

  /* ---------- 对成功源继续验证 详情 → 目录 → 正文（至少 2 个，最多 3 个） ---------- */
  const okRows = rows.filter(r => r && r.ok && r.count > 0);
  const chainTargets = okRows.slice(0, 3);
  let infoOk = 0;
  let tocOk = 0;
  let contentOk = 0;
  console.log('\n[chain] 详情 → 目录 → 正文验证：');
  for (const r of chainTargets) {
    const s = r.source;
    const first = r.first;
    const line = {source: s.bookSourceName, book: first.name};
    try {
      const info = await engine.getBookInfo(s, first.bookUrl, {timeoutMs: 12000});
      infoOk++;
      line.infoName = info.name || '(空)';
      line.tocUrl = info.tocUrl;
      let chapters = [];
      try {
        chapters = await engine.getToc(s, info.tocUrl, first.bookUrl, {timeoutMs: 12000});
        tocOk++;
        line.chapters = chapters.length;
        line.firstChapter = chapters[0] ? chapters[0].name : '';
        if (chapters[0]) {
          try {
            const text = await engine.getContent(s, chapters[0].url, {timeoutMs: 12000});
            contentOk++;
            line.contentLength = text.length;
            line.head80 = text.slice(0, 80).replace(/\s+/g, ' ');
          } catch (err) {
            line.contentError = errorReason(err);
          }
        }
      } catch (err) {
        line.tocError = errorReason(err);
      }
    } catch (err) {
      line.infoError = errorReason(err);
    }
    console.log('  -', JSON.stringify(line));
  }
  console.log(
    `[chain 汇总] 尝试 ${chainTargets.length} 源：详情成功 ${infoOk}，目录成功 ${tocOk}，正文成功 ${contentOk}`,
  );

  /* ---------- 附加：验证 JS 规则源（@onclick@js）也能工作 ---------- */
  const yueyou = all.find(s => s.bookSourceName === '阅友小说');
  if (yueyou) {
    try {
      const list = await engine.searchBook(yueyou, KEYWORD, 1, {timeoutMs: 10000});
      const info = list[0] ? await engine.getBookInfo(yueyou, list[0].bookUrl, {timeoutMs: 10000}) : null;
      const chapters = info ? await engine.getToc(yueyou, info.tocUrl, list[0].bookUrl, {timeoutMs: 12000}) : [];
      const text = chapters[0] ? await engine.getContent(yueyou, chapters[0].url, {timeoutMs: 10000}) : '';
      console.log(
        `\n[附加 JS 源] 阅友小说(@onclick@js): search=${list.length} 条, chapters=${chapters.length}, contentLen=${text.length}, head80=${JSON.stringify(text.slice(0, 80).replace(/\s+/g, ' '))}`,
      );
    } catch (err) {
      console.log('\n[附加 JS 源] 阅友小说失败:', errorReason(err));
    }
  }

  console.log('\n[engine stats]', JSON.stringify(engine.getEngineStats()));
}

main().catch(err => {
  console.error('SELFTEST FAILED:', err);
  process.exit(1);
});
