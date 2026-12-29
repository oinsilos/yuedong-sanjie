/**
 * 悦动三界 · 直播源加载与解析（纯 TS + fetch + AsyncStorage 收藏持久化）
 *
 * 直播源清单由服务器下发（remoteSources.loadLiveSources -> server/live/live_verified.json），
 * 本模块负责：
 *   1) 拉取源清单；服务器不可用时回退内置的 11 条源地址（仅源元信息，不内置频道列表）；
 *   2) 拉取单个源的播放列表文本（15s 超时 + 10 分钟内存缓存）并解析为统一 LiveChannel；
 *   3) 兼容两种常见格式：
 *      - TVBox txt：`频道名,url`、`分组名,#genre#`、`url1#url2` 多地址；
 *      - M3U / M3U8：`#EXTINF:-1 tvg-logo="..." group-title="...",频道名` + 下一行 URL；
 *   4) 同频道多条候选线路合并进 `urls`（去重、首项与 `url` 一致），供播放器线路切换；
 *   5) 直播频道收藏（AsyncStorage 键 ydsj_live_favs_v1，按 name + 首 url 去重）。
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import {loadLiveSources} from './remoteSources';

export interface LiveSource {
  name: string;
  url: string;
  channels?: number;
  probeOk?: number;
  probeTotal?: number;
}

export interface LiveChannel {
  id: string;
  name: string;
  group: string;
  /** 首选播放地址（与 urls[0] 一致） */
  url: string;
  /** 该频道全部候选线路（去重，首项与 url 一致；单线路时为 [url]） */
  urls: string[];
  /** 台标字（由频道名推导，如 CCTV-1 -> "1"、湖南卫视 -> "湖"） */
  logo?: string;
}

/** 单源最多返回频道数 */
export const MAX_CHANNELS = 3000;
/** 播放列表默认请求超时（ms） */
export const LIVE_SOURCE_TIMEOUT_MS = 15000;
/** 频道列表内存缓存时长（ms） */
export const LIVE_CHANNELS_CACHE_TTL = 10 * 60 * 1000;

/** 内置兜底源（仅源名称 + 地址元信息；频道列表仍实时从源拉取） */
const FALLBACK_LIVE_SOURCES: LiveSource[] = [
  {name: '8.138.7.223/live.txt', url: 'http://8.138.7.223/live.txt'},
  {name: 'sub.ottiptv-huyayqk', url: 'https://sub.ottiptv.cc/huyayqk.m3u'},
  {name: 'sub.ottiptv-douyuyqk', url: 'https://sub.ottiptv.cc/douyuyqk.m3u'},
  {name: 'sub.ottiptv-yylunbo', url: 'https://sub.ottiptv.cc/yylunbo.m3u'},
  {
    name: 'vbskycn-iptv4.txt',
    url: 'https://raw.githubusercontent.com/vbskycn/iptv/master/tv/iptv4.txt',
  },
  {
    name: 'iptv-org-zho.m3u',
    url: 'https://iptv-org.github.io/iptv/languages/zho.m3u',
  },
  {
    name: '193.123.86.190-iptv.php',
    url: 'http://193.123.86.190:14888/TV/iptv.php',
  },
  {
    name: 'aptv-iptv.m3u',
    url: 'https://raw.githubusercontent.com/Kimentanm/aptv/master/m3u/iptv.m3u',
  },
  {
    name: 'Guovin-result.m3u',
    url: 'https://raw.githubusercontent.com/Guovin/iptv-api/gd/output/result.m3u',
  },
  {
    name: 'iptv-org-cn.m3u',
    url: 'https://iptv-org.github.io/iptv/countries/cn.m3u',
  },
  {
    name: 'fanmingming-ipv6.m3u',
    url: 'https://raw.githubusercontent.com/fanmingming/live/main/tv/m3u/ipv6.m3u',
  },
];

/* ============================== 源清单 ============================== */

function probeRatio(source: LiveSource): number {
  if (!source.probeTotal || source.probeTotal <= 0) return -1;
  return (source.probeOk ?? 0) / source.probeTotal;
}

/** 按抽样探测通过率降序稳定排序（同率保持服务器原始顺序） */
function sortSources(sources: LiveSource[]): LiveSource[] {
  return sources
    .map((source, index) => ({source, index}))
    .sort(
      (a, b) =>
        probeRatio(b.source) - probeRatio(a.source) || a.index - b.index,
    )
    .map(item => item.source);
}

/**
 * 拉取直播源清单：优先服务器下发（loadLiveSources），失败回退内置 11 条源元信息。
 * remote=false 表示本次使用内置兜底源。
 */
export async function fetchLiveSources(): Promise<{
  sources: LiveSource[];
  remote: boolean;
}> {
  try {
    const list = await loadLiveSources();
    if (list && list.length > 0) {
      const sources: LiveSource[] = list.map(item => ({
        name: item.name,
        url: item.url,
        channels: item.channels,
        probeOk: item.probeOk,
        probeTotal: item.probeTotal,
      }));
      return {sources: sortSources(sources), remote: true};
    }
  } catch {
    // 远程清单不可用：回退内置源地址
  }
  return {
    sources: sortSources(FALLBACK_LIVE_SOURCES.map(item => ({...item}))),
    remote: false,
  };
}

/* ============================== 解析工具 ============================== */

const URL_SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i;

function normalizeName(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

/** 由频道名推导台标字（CCTV-1 -> "1"，CGTN -> "CG"，其余取首字） */
export function deriveLogo(name: string): string {
  const text = normalizeName(name);
  const cctv = text.match(/CCTV[\s-]*(\d+\+?|4K|8K)/i);
  if (cctv) return cctv[1].toUpperCase();
  if (/CGTN/i.test(text)) return 'CG';
  const first = text.replace(/^[\s【\[(（]+/, '').charAt(0);
  return first ? first.toUpperCase() : 'TV';
}

interface ParsedEntry {
  name: string;
  group: string;
  urls: string[];
}

/** 线路列表清洗：去空白、去重并保持原顺序 */
function normalizeUrlList(raw: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw ?? []) {
    const url = typeof item === 'string' ? item.trim() : '';
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push(url);
  }
  return out;
}

/**
 * 按频道名合并全部候选线路（同名多行 / 多 EXTINF 合并为一条频道，
 * urls 去重且首项与 url 一致）+ 生成 id/台标 + 频道数量上限。
 */
function finalizeChannels(entries: ParsedEntry[]): LiveChannel[] {
  const byName = new Map<string, {channel: LiveChannel; seenUrls: Set<string>}>();
  const out: LiveChannel[] = [];
  for (const entry of entries) {
    const name = normalizeName(entry.name);
    if (!name) continue;
    const urls = normalizeUrlList(entry.urls);
    if (urls.length === 0) continue;
    const existing = byName.get(name);
    if (existing) {
      for (const url of urls) {
        if (existing.seenUrls.has(url)) continue;
        existing.seenUrls.add(url);
        existing.channel.urls.push(url);
      }
      continue;
    }
    if (out.length >= MAX_CHANNELS) continue;
    const group = normalizeName(entry.group) || '未分组';
    const channel: LiveChannel = {
      id: `ch-${out.length}`,
      name,
      group,
      url: urls[0],
      urls,
      logo: deriveLogo(name),
    };
    byName.set(name, {channel, seenUrls: new Set(urls)});
    out.push(channel);
  }
  return out;
}

/** TVBox 多地址：`url1#url2`；若 # 后不像 URL 则视为 URL fragment 整体保留 */
function splitUrls(raw: string): string[] {
  const whole = raw.trim();
  const parts = whole
    .split('#')
    .map(part => part.trim())
    .filter(Boolean);
  if (parts.length <= 1) return parts;
  const urlLike = parts.filter(part => URL_SCHEME_RE.test(part));
  if (urlLike.length >= 2) return urlLike;
  return [whole];
}

/* ============================== TVBox txt ============================== */

/**
 * 解析 TVBox txt 直播列表：
 *   `分组名,#genre#` 分组头（后续频道归入该分组）；
 *   `频道名,url` 或 `频道名,url1#url2`；兼容 `频道名|url`。
 * 忽略空行、`#` 开头注释行与非法行。
 */
export function parseTxt(text: string): LiveChannel[] {
  const raw = (text ?? '').replace(/^\uFEFF/, '');
  if (!raw.trim()) return [];
  const entries: ParsedEntry[] = [];
  let currentGroup = '未分组';

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#') || line.startsWith('//')) continue;

    // 分组头：`名称,#genre#`（兼容 | 分隔与额外空格）
    const genre = line.match(/^(.+?)\s*[,|]\s*#genre#\s*$/i);
    if (genre) {
      currentGroup = normalizeName(genre[1]) || '未分组';
      continue;
    }
    if (/^#genre#$/i.test(line)) continue;

    const commaIdx = line.indexOf(',');
    const pipeIdx = line.indexOf('|');
    let sepIdx = -1;
    if (commaIdx >= 0 && pipeIdx >= 0) sepIdx = Math.min(commaIdx, pipeIdx);
    else sepIdx = commaIdx >= 0 ? commaIdx : pipeIdx;
    if (sepIdx <= 0) continue;

    const name = normalizeName(line.slice(0, sepIdx));
    const rest = line.slice(sepIdx + 1).trim();
    if (!name || !rest) continue;
    if (/^#genre#$/i.test(rest)) continue;

    const urls = splitUrls(rest).filter(u => URL_SCHEME_RE.test(u));
    if (urls.length === 0) continue;
    entries.push({name, group: currentGroup, urls});
  }
  return finalizeChannels(entries);
}

/* ============================== M3U ============================== */

function parseExtinf(line: string): {name: string; group: string} {
  const body = line.replace(/^#EXTINF:/i, '');
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z0-9_-]+)="([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(body)) !== null) {
    attrs[match[1].toLowerCase()] = match[2];
  }
  // 显示名 = 引号外最后一个逗号之后的内容
  let inQuotes = false;
  let commaIdx = -1;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === ',' && !inQuotes) commaIdx = i;
  }
  let name = commaIdx >= 0 ? normalizeName(body.slice(commaIdx + 1)) : '';
  if (!name) name = normalizeName(attrs['tvg-name'] ?? '');
  const group = normalizeName(attrs['group-title'] ?? '') || '未分组';
  return {name, group};
}

/**
 * 解析 M3U / M3U8 播放列表：
 *   `#EXTINF:-1 tvg-logo="..." group-title="...",频道名` + 下一行 URL；
 * 兼容 `#EXTGRP:分组`；缺少 group-title 归为「未分组」。
 */
export function parseM3u(text: string): LiveChannel[] {
  const raw = (text ?? '').replace(/^\uFEFF/, '');
  if (!raw.trim()) return [];
  const entries: ParsedEntry[] = [];
  let pending: {name: string; group: string} | null = null;
  let extGrp = '';

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^#EXTINF/i.test(line)) {
      pending = parseExtinf(line);
      if (extGrp && pending.group === '未分组') pending.group = extGrp;
      continue;
    }
    if (/^#EXTGRP:/i.test(line)) {
      const grp = normalizeName(line.replace(/^#EXTGRP:/i, ''));
      if (grp) {
        extGrp = grp;
        if (pending && pending.group === '未分组') pending.group = grp;
      }
      continue;
    }
    if (line.startsWith('#')) continue;

    if (!pending) continue;
    if (!URL_SCHEME_RE.test(line)) {
      pending = null;
      continue;
    }
    entries.push({name: pending.name, group: pending.group, urls: [line]});
    pending = null;
  }
  return finalizeChannels(entries);
}

/* ============================== 统一入口 / 加载 ============================== */

/**
 * 解析播放列表文本：内容含 `#EXTM3U` / `#EXTINF` 走 M3U，否则按 TVBox txt；
 * txt 解析为空且源地址为 .m3u/.m3u8 时再尝试 M3U。
 */
export function parsePlaylist(text: string, sourceUrl: string): LiveChannel[] {
  const raw = (text ?? '').replace(/^\uFEFF/, '');
  if (!raw.trim()) return [];
  if (/#EXTM3U|#EXTINF/i.test(raw)) return parseM3u(raw);
  const txt = parseTxt(raw);
  if (txt.length > 0) return txt;
  return /\.m3u8?(\?|#|$)/i.test(sourceUrl ?? '') ? parseM3u(raw) : txt;
}

interface ChannelCacheEntry {
  channels: LiveChannel[];
  at: number;
}

const channelCache = new Map<string, ChannelCacheEntry>();

/** 清空频道列表内存缓存（测试 / 手动刷新用） */
export function clearLiveChannelsCache(): void {
  channelCache.clear();
}

/**
 * 拉取指定源的频道列表：
 * - 15s 超时（AbortController）；HTTP 非 2xx / 网络错误 / 解析为空均抛出含源名的错误；
 * - 同 url 内存缓存 10 分钟；opts.force=true 跳过缓存。
 */
export async function loadChannelsForSource(
  source: LiveSource,
  opts?: {timeoutMs?: number; force?: boolean},
): Promise<LiveChannel[]> {
  const name = source.name || source.url;
  const url = (source.url ?? '').trim();
  if (!url) {
    throw new Error(`直播源「${name}」地址为空`);
  }
  if (!opts?.force) {
    const cached = channelCache.get(url);
    if (cached && Date.now() - cached.at < LIVE_CHANNELS_CACHE_TTL) {
      return cached.channels;
    }
  }
  const timeoutMs = opts?.timeoutMs ?? LIVE_SOURCE_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let text: string;
  try {
    let res: Response;
    try {
      res = await fetch(url, {
        method: 'GET',
        signal: controller.signal,
        headers: {
          Accept:
            'application/x-mpegurl, application/vnd.apple.mpegurl, text/plain, */*',
        },
      });
    } catch (err) {
      if (controller.signal.aborted) {
        throw new Error(
          `直播源「${name}」请求超时（${Math.round(timeoutMs / 1000)}s）`,
        );
      }
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`直播源「${name}」网络错误：${msg}`);
    }
    if (!res.ok) {
      throw new Error(`直播源「${name}」返回 HTTP ${res.status}`);
    }
    try {
      text = await res.text();
    } catch (err) {
      if (controller.signal.aborted) {
        throw new Error(
          `直播源「${name}」读取超时（${Math.round(timeoutMs / 1000)}s）`,
        );
      }
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`直播源「${name}」读取失败：${msg}`);
    }
  } finally {
    clearTimeout(timer);
  }

  const channels = parsePlaylist(text, url);
  if (channels.length === 0) {
    throw new Error(`直播源「${name}」未解析到频道`);
  }
  channelCache.set(url, {channels, at: Date.now()});
  return channels;
}

/* ============================== 频道收藏 ============================== */

/** 直播频道收藏持久化键：LiveFavorite[] */
export const LIVE_FAVS_STORAGE_KEY = 'ydsj_live_favs_v1';
/** 收藏数量上限（避免异常数据无限增长） */
export const LIVE_FAVS_MAX = 200;

/** 收藏频道（保存点播所需全部候选线路；按 name + 首 url 去重） */
export interface LiveFavorite {
  name: string;
  urls: string[];
  cover?: string;
  group?: string;
}

/** 收藏唯一键：频道名 + 首条线路（首项缺失时用空串） */
export function favoriteKey(name: string, urls: string[]): string {
  const first = (urls ?? []).find(u => typeof u === 'string' && u.trim()) ?? '';
  return `${(name ?? '').trim()}\u0000${first.trim()}`;
}

/** 清洗单条收藏（兼容旧结构 {name, url}；无有效名或线路返回 null） */
export function normalizeFavorite(raw: unknown): LiveFavorite | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const name =
    typeof item.name === 'string' ? normalizeName(item.name) : '';
  const rawUrls: unknown[] = Array.isArray(item.urls)
    ? item.urls
    : typeof item.url === 'string'
      ? [item.url]
      : [];
  const urls = Array.from(
    new Set(
      rawUrls
        .filter((u): u is string => typeof u === 'string')
        .map(u => u.trim())
        .filter(Boolean),
    ),
  );
  if (!name || urls.length === 0) return null;
  const fav: LiveFavorite = {name, urls};
  if (typeof item.cover === 'string' && item.cover.trim()) {
    fav.cover = item.cover.trim();
  }
  if (typeof item.group === 'string' && item.group.trim()) {
    fav.group = normalizeName(item.group);
  }
  return fav;
}

/** 收藏去重（按 name + 首 url，保留首次出现） */
export function dedupeFavorites(list: LiveFavorite[]): LiveFavorite[] {
  const seen = new Set<string>();
  const out: LiveFavorite[] = [];
  for (const fav of list) {
    const key = favoriteKey(fav.name, fav.urls);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(fav);
  }
  return out;
}

/** 解析本地收藏 JSON（兼容数组或 {favs: []}；非法内容回退空数组） */
export function parseFavorites(raw: string | null | undefined): LiveFavorite[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    let list: unknown[] | null = null;
    if (Array.isArray(parsed)) {
      list = parsed;
    } else if (
      parsed &&
      typeof parsed === 'object' &&
      Array.isArray((parsed as {favs?: unknown}).favs)
    ) {
      list = (parsed as {favs: unknown[]}).favs;
    }
    if (!list) return [];
    const normalized = list
      .map(normalizeFavorite)
      .filter((fav): fav is LiveFavorite => fav !== null);
    return dedupeFavorites(normalized).slice(0, LIVE_FAVS_MAX);
  } catch {
    return [];
  }
}

/** 读取已收藏频道（失败返回空数组） */
export async function loadLiveFavorites(): Promise<LiveFavorite[]> {
  try {
    const raw = await AsyncStorage.getItem(LIVE_FAVS_STORAGE_KEY);
    return parseFavorites(raw);
  } catch {
    return [];
  }
}

/** 写入收藏频道（自动去重） */
export async function saveLiveFavorites(favs: LiveFavorite[]): Promise<void> {
  try {
    await AsyncStorage.setItem(
      LIVE_FAVS_STORAGE_KEY,
      JSON.stringify(dedupeFavorites(favs).slice(0, LIVE_FAVS_MAX)),
    );
  } catch {
    // 持久化失败不影响本次会话内存状态
  }
}

/**
 * 切换收藏：已存在（name + 首 url 相同）则移除，否则加入；返回最新列表与是否新增。
 */
export async function toggleLiveFavorite(
  fav: LiveFavorite,
): Promise<{favs: LiveFavorite[]; added: boolean}> {
  const current = await loadLiveFavorites();
  const normalized = normalizeFavorite(fav);
  if (!normalized) return {favs: current, added: false};
  const key = favoriteKey(normalized.name, normalized.urls);
  const exists = current.some(
    item => favoriteKey(item.name, item.urls) === key,
  );
  const favs = exists
    ? current.filter(item => favoriteKey(item.name, item.urls) !== key)
    : dedupeFavorites([...current, normalized]).slice(0, LIVE_FAVS_MAX);
  await saveLiveFavorites(favs);
  return {favs, added: !exists};
}
