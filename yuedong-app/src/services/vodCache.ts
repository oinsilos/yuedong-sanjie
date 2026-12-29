/**
 * 悦动三界 · 影视内存缓存（搜索结果 -> 详情页 -> 播放器 共享真实数据）
 *
 * 导航参数只传 vodId + sourceApi（避免把整个 MaccmsItem 塞进路由参数），
 * 详情页优先从本缓存同步渲染，再后台 fetchVodDetail 刷新。
 */
import type {MaccmsItem, VodLine, VodSourceApi} from './vodApi';

export interface VodCacheEntry {
  item: MaccmsItem;
  source: VodSourceApi;
  lines: VodLine[];
}

const MAX_ENTRIES = 60;
const cache = new Map<string, VodCacheEntry>();

function makeKey(vodId: string | number, sourceApi?: string): string {
  return `${sourceApi ?? ''}::${String(vodId)}`;
}

export function cacheVod(entry: VodCacheEntry): void {
  const key = makeKey(entry.item.vod_id, entry.source.api);
  if (cache.has(key)) cache.delete(key);
  cache.set(key, entry);
  if (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}

export function getCachedVod(
  vodId: string | number,
  sourceApi?: string,
): VodCacheEntry | undefined {
  return cache.get(makeKey(vodId, sourceApi));
}

export function findCachedVodByTitle(title: string): VodCacheEntry | undefined {
  const key = title.trim();
  if (!key) return undefined;
  for (const entry of cache.values()) {
    if (String(entry.item.vod_name ?? '').trim() === key) return entry;
  }
  return undefined;
}

export function clearVodCache(): void {
  cache.clear();
}
