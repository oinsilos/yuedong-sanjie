/* eslint-disable */
/**
 * 本地模拟验证 remoteSources / vodApi（临时脚本，放在 _src_work，不进工程）
 * 启动本地静态服务器指向 server/ 目录，验证：
 *   - 占位域名不请求 & 状态提示
 *   - resolveUrl 拼接（baseUrl 正常 / 占位推导 / 绝对地址 / 去重复斜杠）
 *   - manifest 解析、缓存、counts
 *   - vod 11 条映射 + hydrate 远程优先 + 失败回退内联
 *   - live 11 条 / book 304（推荐）+ 709（扩展）/ unified 插件 24 个
 *   - 插件包下载 plugin.json + index.js + vendor.js
 *   - HTTP 404 / JSON 解析失败状态
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const SERVER_DIR = path.resolve(__dirname, '..', 'server');
const storage = require('@react-native-async-storage/async-storage');
const rs = require('./out/remoteSources.js');
const vodApi = require('./out/vodApi.js');

let requestCount = 0;

function startServer() {
  const server = http.createServer((req, res) => {
    requestCount += 1;
    const urlPath = decodeURIComponent((req.url || '').split('?')[0]);
    if (urlPath === '/bad_manifest.json') {
      res.writeHead(200, {'Content-Type': 'application/json'});
      res.end('not-json{{{');
      return;
    }
    const filePath = path.normalize(path.join(SERVER_DIR, urlPath));
    if (!filePath.startsWith(SERVER_DIR)) {
      res.writeHead(403);
      res.end('forbidden');
      return;
    }
    fs.readFile(filePath, (err, data) => {
      if (err) {
        res.writeHead(404, {'Content-Type': 'text/plain'});
        res.end('not found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': urlPath.endsWith('.json')
          ? 'application/json; charset=utf-8'
          : 'text/plain; charset=utf-8',
      });
      res.end(data);
    });
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function main() {
  const server = await startServer();
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  try {
    /* ---------- 1. 占位域名不发起真实请求 ---------- */
    assert.strictEqual(
      rs.isPlaceholderManifestUrl(rs.DEFAULT_MANIFEST_URL),
      true,
      '默认地址应为占位',
    );
    const before = requestCount;
    const placeholderManifest = await rs.fetchManifest({force: true});
    assert.strictEqual(placeholderManifest, null);
    assert.strictEqual(requestCount, before, '占位地址不应发起请求');
    let st = rs.getSyncState();
    assert.strictEqual(st.status, 'error');
    assert.strictEqual(st.message, '请先在「我的」页配置服务器地址');
    console.log('[1] 占位域名：未发起请求，状态 =', st.status, '/', st.message);

    /* ---------- 2. normalize / resolveUrl ---------- */
    assert.strictEqual(
      rs.normalizeManifestUrl('https://cdn.example.com/sources/'),
      'https://cdn.example.com/sources/sources_manifest.json',
    );
    assert.strictEqual(
      rs.normalizeManifestUrl('https://cdn.example.com/sources/sources_manifest.json'),
      'https://cdn.example.com/sources/sources_manifest.json',
    );
    assert.strictEqual(rs.normalizeManifestUrl(''), rs.DEFAULT_MANIFEST_URL);
    assert.strictEqual(
      rs.resolveUrl(
        {baseUrl: 'https://cdn.example.com/sources/', entries: {}},
        '/vod/maccms_verified.json',
      ),
      'https://cdn.example.com/sources/vod/maccms_verified.json',
    );
    assert.strictEqual(
      rs.resolveUrl(
        {baseUrl: 'https://cdn.example.com/sources', entries: {}},
        'vod/maccms_verified.json',
      ),
      'https://cdn.example.com/sources/vod/maccms_verified.json',
    );
    assert.strictEqual(
      rs.resolveUrl(
        {baseUrl: 'https://cdn.example.com/sources', entries: {}},
        'https://other.example.com/x.json',
      ),
      'https://other.example.com/x.json',
    );
    // 占位 baseUrl：基于实际 manifestUrl 目录推导
    await rs.setManifestUrl(`${base}/sources_manifest.json`);
    assert.strictEqual(
      rs.resolveUrl(
        {baseUrl: 'https://YOUR-DOMAIN/sources', entries: {}},
        '/vod/maccms_verified.json',
      ),
      `${base}/vod/maccms_verified.json`,
    );
    console.log('[2] normalizeManifestUrl / resolveUrl 拼接正确');

    /* ---------- 3. 清单拉取 + 缓存 + counts ---------- */
    const manifest = await rs.fetchManifest({force: true});
    assert.ok(manifest && manifest.entries, '清单应解析成功');
    st = rs.getSyncState();
    assert.strictEqual(st.status, 'ok');
    assert.strictEqual(typeof st.at, 'number');
    assert.deepStrictEqual(st.counts, {
      vod: 11,
      live: 11,
      bookRecommended: 304,
      bookExtended: 709,
      musicPlugins: 24,
    });
    const cachedRaw = await storage.getItem(rs.MANIFEST_CACHE_STORAGE_KEY);
    assert.ok(cachedRaw, '清单应写入 AsyncStorage 缓存');
    const cached = JSON.parse(cachedRaw);
    assert.ok(cached.fetchedAt && cached.manifest && cached.manifest.entries);
    assert.ok(await storage.getItem(rs.SERVER_CONFIG_STORAGE_KEY));
    assert.strictEqual(
      rs.resolveUrl(manifest, manifest.entries.vod.list),
      `${base}/vod/maccms_verified.json`,
    );
    console.log('[3] 清单同步 ok，counts =', JSON.stringify(st.counts));

    /* ---------- 4. vod 源加载 + hydrate 远程优先 ---------- */
    const vodList = await rs.loadVodSources();
    assert.strictEqual(vodList.length, 11, '影视源应为 11 条');
    assert.strictEqual(vodList[0].name, '光速资源');
    assert.strictEqual(vodList[0].api, 'https://api.guangsuapi.com/api.php/provide/vod');
    assert.strictEqual(vodList[0].verifiedTitle, '明日乐园');
    assert.strictEqual(vodList[0].episodes, 7);
    assert.strictEqual(vodList[0].search, true);
    const hydrated = await vodApi.hydrateVodSources({force: true});
    assert.strictEqual(hydrated.length, 11);
    assert.strictEqual(vodApi.VOD_SOURCES.length, 11);
    assert.strictEqual(vodApi.getVodSourceOrigin(), 'remote');
    assert.strictEqual(vodApi.isUsingRemoteSources(), true);
    assert.strictEqual(vodApi.getDefaultSource().name, '光速资源');
    console.log('[4] 影视源 11 条映射 + hydrate 远程优先 ok');

    /* ---------- 5. live / unified / book ---------- */
    const liveList = await rs.loadLiveSources();
    assert.strictEqual(liveList.length, 11, '直播源应为 11 条');
    assert.ok(liveList[0].url && liveList[0].name);

    const unified = await rs.loadUnifiedPluginManifest();
    assert.strictEqual(unified.plugins.length, 24, '统一插件应为 24 个');
    assert.strictEqual(unified.pluginCount, 24);
    assert.ok(unified.plugins.some(p => p.id === 'mf-01'));
    assert.ok(unified.plugins.some(p => p.id === 'lx-jiexiang'));

    const bookTop = await rs.loadBookSources({limit: 5});
    assert.strictEqual(bookTop.length, 5);
    assert.ok(bookTop[0].name && bookTop[0].url);
    const bookAll = await rs.loadBookSources();
    assert.strictEqual(bookAll.length, 304, '推荐书源应为 304 条');
    const bookExt = await rs.loadBookSources({extended: true, limit: 3});
    assert.strictEqual(bookExt.length, 3);
    assert.ok(bookExt[0].name && bookExt[0].url);
    console.log('[5] live 11 / book 推荐 304 / 扩展 709 / unified 插件 24 ok');

    /* ---------- 6. 插件包下载 ---------- */
    const pkg = await rs.downloadPluginPackage(unified.plugins[0], manifest);
    assert.ok(pkg, '插件包下载应成功');
    assert.ok(pkg.files['plugin.json'].includes('yuedong-music-plugin/1'));
    assert.ok(pkg.files['index.js'].includes('require'));
    assert.ok(pkg.files['vendor.js'] && pkg.files['vendor.js'].length > 0);
    const pluginCached = await storage.getItem(`ydsj_plugin_${unified.plugins[0].id}`);
    assert.ok(pluginCached && JSON.parse(pluginCached).files['index.js']);
    console.log('[6] 插件包下载 mf-01：plugin.json / index.js / vendor.js ok');

    /* ---------- 7. 失败场景：HTTP 404 -> 回退内联 ---------- */
    await rs.setManifestUrl(`${base}/missing_manifest.json`);
    const missing = await rs.fetchManifest({force: true});
    assert.strictEqual(missing, null);
    st = rs.getSyncState();
    assert.strictEqual(st.status, 'error');
    assert.strictEqual(st.message, 'HTTP 404');
    const fallback = await vodApi.hydrateVodSources({force: true});
    assert.strictEqual(fallback.length, 11);
    assert.strictEqual(vodApi.getVodSourceOrigin(), 'embedded');
    assert.strictEqual(vodApi.isUsingRemoteSources(), false);
    assert.strictEqual(
      vodApi.VOD_SOURCES[0].api,
      'https://api.guangsuapi.com/api.php/provide/vod',
    );
    assert.strictEqual(await rs.loadVodSources(), null);
    console.log('[7] HTTP 404：状态 error，hydrate 回退内联 11 条 ok');

    /* ---------- 8. 失败场景：JSON 解析失败 ---------- */
    await rs.setManifestUrl(`${base}/bad_manifest.json`);
    const bad = await rs.fetchManifest({force: true});
    assert.strictEqual(bad, null);
    st = rs.getSyncState();
    assert.strictEqual(st.status, 'error');
    assert.strictEqual(st.message, 'JSON 解析失败');
    console.log('[8] JSON 解析失败：状态 error =', st.message);

    /* ---------- 9. 占位地址重置 ---------- */
    const cfg = await rs.setManifestUrl('');
    assert.strictEqual(cfg.isPlaceholder, true);
    assert.strictEqual(cfg.manifestUrl, rs.DEFAULT_MANIFEST_URL);
    const again = await rs.fetchManifest({force: true});
    assert.strictEqual(again, null);
    assert.strictEqual(rs.getSyncState().message, '请先在「我的」页配置服务器地址');
    console.log('[9] 占位地址重置 ok');

    console.log('\nALL CHECKS PASSED ✅');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(err => {
  console.error('VERIFY FAILED:', err);
  process.exit(1);
});
