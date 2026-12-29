/* 临时验证 bookApi：本地静态服务器 + 内存 AsyncStorage + 真实书源搜索/阅读 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const appDir = path.join(root, 'yuedong-app');
const require = createRequire(path.join(appDir, 'package.json'));
const ts = require('typescript');
const workRequire = createRequire(path.join(__dirname, 'package.json'));
const AsyncStorageStub = workRequire('@react-native-async-storage/async-storage');

function transpile(rel) {
  return ts.transpileModule(
    fs.readFileSync(path.join(appDir, 'src', 'services', rel), 'utf8'),
    {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true}},
  ).outputText;
}
function run(code, req) {
  const m = {exports: {}};
  new Function('require', 'module', 'exports', code)(req, m, m.exports);
  return m.exports;
}

const SERVER_DIR = path.join(root, 'server');
function startServer() {
  const server = http.createServer((req, res) => {
    const urlPath = decodeURIComponent((req.url || '').split('?')[0]);
    const filePath = path.normalize(path.join(SERVER_DIR, urlPath));
    if (!filePath.startsWith(SERVER_DIR)) {
      res.writeHead(403);
      res.end();
      return;
    }
    fs.readFile(filePath, (err, data) => {
      if (err) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      res.writeHead(200, {'Content-Type': urlPath.endsWith('.json') ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8'});
      res.end(data);
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function main() {
  const server = await startServer();
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  try {
    const manifestMod = run(transpile('manifest.ts'), id => require(id));
    const gbk = run(transpile('book/gbkTable.ts'), id => require(id));
    const engine = run(transpile('book/engine.ts'), id => (id === './gbkTable' ? gbk : require(id)));
    let manifestOk = true;
    const manifest = {
      version: 1,
      baseUrl: base,
      entries: {
        book: {recommended: '/book/book_sources_hit.json', extended: '/book/book_sources_verified.json', countRecommended: 304},
      },
    };
    const remoteStub = {
      fetchManifest: async () => (manifestOk ? manifest : null),
      resolveUrl: (m, p) => (/^https?:/i.test(p) ? p : `${(m && m.baseUrl) || base}${p.startsWith('/') ? p : `/${p}`}`),
      getSyncState: () => (manifestOk ? {status: 'ok', counts: {bookRecommended: 304}} : {status: 'error', message: '请先在「我的」页配置服务器地址'}),
    };
    const bookApi = run(transpile('book/bookApi.ts'), id => {
      if (id === './engine') return engine;
      if (id === '../remoteSources') return remoteStub;
      if (id === '../manifest') return manifestMod;
      if (id === '@react-native-async-storage/async-storage') return AsyncStorageStub;
      return require(id);
    });

    // 1) 加载远程书源（本地服务器）
    const t0 = Date.now();
    const loaded = await bookApi.loadBookSourcesRemote();
    console.log('[1] loadBookSourcesRemote:', loaded.ok ? `ok total=${loaded.data.total} parseable=${loaded.data.parseable} sources=${loaded.data.sources.length} fromCache=${loaded.data.fromCache} in ${Date.now() - t0}ms` : `FAIL ${loaded.message}`);
    if (!loaded.ok) throw new Error('load failed');
    const first5 = loaded.data.sources.slice(0, 5).map(s => s.bookSourceName);
    console.log('    top5:', JSON.stringify(first5));

    // 2) 缓存命中（清内存缓存后读 AsyncStorage）
    bookApi.clearBookCaches();
    const cached = await bookApi.loadBookSourcesRemote();
    console.log('[2] cache:', cached.ok ? `fromCache=${cached.data.fromCache} sources=${cached.data.sources.length}` : 'FAIL');
    const cachedRaw = await AsyncStorageStub.getItem('ydsj_book_rules_v1');
    console.log('    AsyncStorage cache bytes:', cachedRaw ? cachedRaw.length : 0);

    // 3) 并行搜索
    const t1 = Date.now();
    const res = await bookApi.searchBooks('史上最强炼气期', {limit: 12, totalTimeoutMs: 15000});
    console.log(
      `[3] searchBooks: totalTried=${res.totalTried} ok=${res.okSources} hit=${res.hitSources} failed=${res.failedSources} results=${res.results.length} elapsed=${res.elapsedMs}ms truncated=${res.truncated}`,
    );
    console.log('    top results:', JSON.stringify(res.results.slice(0, 3).map(r => ({name: r.name, author: r.author, src: r.sourceName}))));
    console.log('    failures:', JSON.stringify(res.failures.slice(0, 5)));
    if (res.results.length === 0) throw new Error('no results');

    // 4) openBook + getChapterContent
    const target = res.results[0];
    const t2 = Date.now();
    const opened = await bookApi.openBook(target);
    console.log(
      `[4] openBook: name=${opened.info.name} author=${opened.info.author} chapters=${opened.chapters.length} tocError=${opened.tocError || '-'} in ${Date.now() - t2}ms`,
    );
    if (opened.chapters.length === 0) throw new Error('no chapters');
    const t3 = Date.now();
    const text = await bookApi.getChapterContent(target.source, opened.chapters[0]);
    console.log(`    content: len=${text.length} in ${Date.now() - t3}ms head80=${JSON.stringify(text.slice(0, 80).replace(/\s+/g, ' '))}`);
    const t4 = Date.now();
    const text2 = await bookApi.getChapterContent(target.source, opened.chapters[0]);
    console.log(`    content cached: len=${text2.length} in ${Date.now() - t4}ms`);

    // 5) 清单失败提示
    manifestOk = false;
    bookApi.clearBookCaches();
    await AsyncStorageStub.clear();
    const failed = await bookApi.loadBookSourcesRemote({force: true});
    console.log('[5] manifest fail:', failed.ok ? 'UNEXPECTED OK' : failed.message);

    // 6) 默认关键词
    console.log('[6] recommended keyword:', bookApi.getRecommendedKeyword());
    console.log('\nBOOK API SELFTEST PASSED');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(err => {
  console.error('BOOK API SELFTEST FAILED:', err);
  process.exit(1);
});
