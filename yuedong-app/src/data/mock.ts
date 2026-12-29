/**
 * 悦动三界 · Mock 数据层（由 scripts-tmp-gen-mock.py 从 app-ui/scripts/data.js 生成，
 * 并移植 app-ui/scripts/features.js 的歌单/下载/历史模型）。
 * 真实源统计与 server/ 下已验证清单一致；原型自带的远程生成图占位 URL 已全部移除，
 * coverRemote 仅保留真实远程封面（当前为空），组件层默认使用 <Cover> 本地排版封面。
 * 请勿手改 rawData 区块；调整数据请改 app-ui 原型后重新生成。
 */
import type {
  BookItem,
  ContinueWatching,
  DownloadSettings,
  DownloadTask,
  HistoryItem,
  LiveChannel,
  MockData,
  Playlist,
  UnifiedSong,
  VodItem,
  VodSource,
  LiveSource,
} from '@/types';

const rawData = {
  "generatedAt": "2026-12-28",
  "counts": {
    "date": "2026-12-28",
    "tests": {
      "vod": "明日乐园",
      "book": "史上最强炼气期",
      "music": "绿色"
    },
    "vod_verified": 11,
    "live_verified": 11,
    "book_verified": 709,
    "book_hit": 304,
    "book_by_set": {
      "XIU2-Yuedu": {
        "total": 22,
        "verified": 6,
        "hitKeyword": 1
      },
      "legado内置": {
        "total": 1,
        "verified": 0,
        "hitKeyword": 0
      },
      "破冰书源": {
        "total": 128,
        "verified": 33,
        "hitKeyword": 10
      },
      "关耳女频": {
        "total": 86,
        "verified": 19,
        "hitKeyword": 6
      },
      "yiove-2026最新": {
        "total": 8,
        "verified": 3,
        "hitKeyword": 2
      },
      "酷安三舞313": {
        "total": 1554,
        "verified": 441,
        "hitKeyword": 188
      },
      "酷安开源阅读": {
        "total": 2117,
        "verified": 207,
        "hitKeyword": 97
      }
    },
    "lx_verified": 7,
    "musicfree_verified": 17,
    "music_delivery": "server",
    "delivery": "server_all",
    "server_manifest": "server/sources_manifest.json",
    "failed_vod": 45,
    "failed_live": 18,
    "failed_lx": 12,
    "failed_musicfree": 59,
    "unified_music_plugins": {
      "dir": "server/plugins-unified",
      "contract": "yuedong-music-plugin/1",
      "total": 24,
      "passedLatest": 23,
      "note": "1 个为上游429限流，适配器本身正常"
    }
  },
  "vodSources": [
    {
      "name": "光速资源",
      "api": "https://api.guangsuapi.com/api.php/provide/vod",
      "total": 122070
    },
    {
      "name": "红牛资源",
      "api": "https://www.hongniuzy2.com/api.php/provide/vod",
      "total": 121520
    },
    {
      "name": "华为吧",
      "api": "https://hhzyapi.com/api.php/provide/vod",
      "total": 121202
    },
    {
      "name": "虎牙资源",
      "api": "https://www.huyaapi.com/api.php/provide/vod",
      "total": 121007
    },
    {
      "name": "虎牙(from/hym3u8)",
      "api": "https://www.huyaapi.com/api.php/provide/vod/from/hym3u8",
      "total": 121007
    },
    {
      "name": "极速资源",
      "api": "https://jisuzy.com/api.php/provide/vod",
      "total": 120446
    },
    {
      "name": "非凡资源",
      "api": "https://ffzy.tv/api.php/provide/vod",
      "total": 99903
    },
    {
      "name": "魔都资源",
      "api": "https://www.mdzyapi.com/api.php/provide/vod",
      "total": 93949
    },
    {
      "name": "天涯资源",
      "api": "https://tyyszy.com/api.php/provide/vod",
      "total": 78759
    },
    {
      "name": "360资源",
      "api": "https://360zy.com/api.php/provide/vod",
      "total": 78021
    },
    {
      "name": "百度资源",
      "api": "https://api.apibdzy.com/api.php/provide/vod",
      "total": 50281
    }
  ],
  "liveSources": [
    {
      "name": "8.138.7.223/live.txt",
      "channels": 1370,
      "url": "http://8.138.7.223/live.txt"
    },
    {
      "name": "sub.ottiptv-huyayqk",
      "channels": 985,
      "url": "https://sub.ottiptv.cc/huyayqk.m3u"
    },
    {
      "name": "sub.ottiptv-douyuyqk",
      "channels": 912,
      "url": "https://sub.ottiptv.cc/douyuyqk.m3u"
    },
    {
      "name": "sub.ottiptv-yylunbo",
      "channels": 542,
      "url": "https://sub.ottiptv.cc/yylunbo.m3u"
    },
    {
      "name": "vbskycn-iptv4.txt",
      "channels": 397,
      "url": "https://raw.githubusercontent.com/vbskycn/iptv/master/tv/iptv4.txt"
    },
    {
      "name": "iptv-org-zho.m3u",
      "channels": 251,
      "url": "https://iptv-org.github.io/iptv/languages/zho.m3u"
    },
    {
      "name": "193.123.86.190-iptv.php",
      "channels": 188,
      "url": "http://193.123.86.190:14888/TV/iptv.php"
    },
    {
      "name": "aptv-iptv.m3u",
      "channels": 122,
      "url": "https://raw.githubusercontent.com/Kimentanm/aptv/master/m3u/iptv.m3u"
    },
    {
      "name": "Guovin-result.m3u",
      "channels": 1619,
      "url": "https://raw.githubusercontent.com/Guovin/iptv-api/gd/output/result.m3u"
    },
    {
      "name": "iptv-org-cn.m3u",
      "channels": 165,
      "url": "https://iptv-org.github.io/iptv/countries/cn.m3u"
    },
    {
      "name": "fanmingming-ipv6.m3u",
      "channels": 82,
      "url": "https://raw.githubusercontent.com/fanmingming/live/main/tv/m3u/ipv6.m3u"
    }
  ],
  "musicPlugins": {
    "musicfree": [
      {
        "name": "5sing",
        "platform": "5sing",
        "sample": "绿色 - 奡雪"
      },
      {
        "name": "bilibili",
        "platform": "bilibili",
        "sample": "【𝐇𝐢-𝐑𝐞𝐬无损音质】｜《绿色》- 陈雪凝 -‘从此你在我心里  只剩绿色’ - VV音乐局"
      },
      {
        "name": "云音乐 （酷我非VIP）",
        "platform": "云音乐",
        "sample": "绿色 - 陈雪凝"
      },
      {
        "name": "元力KW",
        "platform": "元力KW",
        "sample": "绿色 - 陈雪凝"
      },
      {
        "name": "千千",
        "platform": "千千",
        "sample": "绿色气氛 - Bobby Cole"
      },
      {
        "name": "哔哩哔哩",
        "platform": "哔哩哔哩",
        "sample": "【𝐇𝐢-𝐑𝐞𝐬无损音质】｜《绿色》- 陈雪凝 -‘从此你在我心里  只剩绿色’ - VV音乐局"
      },
      {
        "name": "哔哩哔哩_Cookie",
        "platform": "哔哩哔哩_Cookie",
        "sample": "【𝐇𝐢-𝐑𝐞𝐬无损音质】｜《绿色》- 陈雪凝 -‘从此你在我心里  只剩绿色’ - VV音乐局"
      },
      {
        "name": "好听轻音乐",
        "platform": "好听轻音乐",
        "sample": "绿色花园\n                                (In The Enchanted Garden) - Kevin Kern"
      },
      {
        "name": "开心汽水",
        "platform": "开心汽水",
        "sample": "绿色 【VIP】 - 陈雪凝"
      },
      {
        "name": "猫耳FM",
        "platform": "猫耳FM",
        "sample": "绿色 - 萌比Yfh"
      },
      {
        "name": "碳酸氢钠",
        "platform": "碳酸氢钠",
        "sample": "绿色 - 小小的隐隐"
      },
      {
        "name": "网易_猫",
        "platform": "网易",
        "sample": "绿色 - 墨轩"
      },
      {
        "name": "网易云音乐 （非VIP）",
        "platform": "网易云音乐",
        "sample": "绿色 - 墨轩"
      },
      {
        "name": "网易音乐",
        "platform": "网易音乐",
        "sample": "绿色 - 陈雪凝"
      },
      {
        "name": "酷我JHMS",
        "platform": "酷我JHMS",
        "sample": "绿色 - 陈雪凝"
      },
      {
        "name": "酷我_念心",
        "platform": "酷我(念心音源)",
        "sample": "绿色 - 陈雪凝"
      },
      {
        "name": "酷我_猫",
        "platform": "酷我",
        "sample": "绿色 (懒羊羊) - 咖啡慢热"
      }
    ],
    "lx": [
      {
        "name": "仓库音源整合",
        "platforms": [
          "wy",
          "tx",
          "kw",
          "kg"
        ]
      },
      {
        "name": "fish_music",
        "platforms": [
          "kw",
          "wy",
          "kg",
          "tx"
        ]
      },
      {
        "name": "豆包定制[聚合音源]",
        "platforms": [
          "wy",
          "kw"
        ]
      },
      {
        "name": "HYWmusic_公益版",
        "platforms": [
          "kw",
          "wy"
        ]
      },
      {
        "name": "全豆要[聚合音源]",
        "platforms": [
          "kw"
        ]
      },
      {
        "name": "轻量音源（四平台多源并行）",
        "platforms": [
          "wy"
        ]
      },
      {
        "name": "杰翔聚合音源",
        "platforms": [
          "tx"
        ]
      }
    ],
    "unified": [
      {
        "id": "mf-01",
        "name": "5sing",
        "origin": "musicfree",
        "platforms": [
          "5sing"
        ],
        "verified": true
      },
      {
        "id": "mf-02",
        "name": "bilibili",
        "origin": "musicfree",
        "platforms": [
          "bilibili"
        ],
        "verified": true
      },
      {
        "id": "mf-03",
        "name": "云音乐 （酷我非VIP）",
        "origin": "musicfree",
        "platforms": [
          "云音乐"
        ],
        "verified": true
      },
      {
        "id": "mf-04",
        "name": "元力KW",
        "origin": "musicfree",
        "platforms": [
          "元力KW"
        ],
        "verified": true
      },
      {
        "id": "mf-05",
        "name": "千千",
        "origin": "musicfree",
        "platforms": [
          "千千"
        ],
        "verified": true
      },
      {
        "id": "mf-06",
        "name": "哔哩哔哩",
        "origin": "musicfree",
        "platforms": [
          "哔哩哔哩"
        ],
        "verified": true
      },
      {
        "id": "mf-07",
        "name": "哔哩哔哩_Cookie",
        "origin": "musicfree",
        "platforms": [
          "哔哩哔哩_Cookie"
        ],
        "verified": true
      },
      {
        "id": "mf-08",
        "name": "好听轻音乐",
        "origin": "musicfree",
        "platforms": [
          "好听轻音乐"
        ],
        "verified": true
      },
      {
        "id": "mf-09",
        "name": "开心汽水",
        "origin": "musicfree",
        "platforms": [
          "开心汽水"
        ],
        "verified": true
      },
      {
        "id": "mf-10",
        "name": "猫耳FM",
        "origin": "musicfree",
        "platforms": [
          "猫耳FM"
        ],
        "verified": true
      },
      {
        "id": "mf-11",
        "name": "碳酸氢钠",
        "origin": "musicfree",
        "platforms": [
          "碳酸氢钠"
        ],
        "verified": true
      },
      {
        "id": "mf-12",
        "name": "网易_猫",
        "origin": "musicfree",
        "platforms": [
          "网易"
        ],
        "verified": true
      },
      {
        "id": "mf-13",
        "name": "网易云音乐 （非VIP）",
        "origin": "musicfree",
        "platforms": [
          "网易云音乐"
        ],
        "verified": true
      },
      {
        "id": "mf-14",
        "name": "网易音乐",
        "origin": "musicfree",
        "platforms": [
          "网易音乐"
        ],
        "verified": true
      },
      {
        "id": "mf-15",
        "name": "酷我JHMS",
        "origin": "musicfree",
        "platforms": [
          "酷我JHMS"
        ],
        "verified": false
      },
      {
        "id": "mf-16",
        "name": "酷我_念心",
        "origin": "musicfree",
        "platforms": [
          "酷我(念心音源)"
        ],
        "verified": true
      },
      {
        "id": "mf-17",
        "name": "酷我_猫",
        "origin": "musicfree",
        "platforms": [
          "酷我"
        ],
        "verified": true
      },
      {
        "id": "lx-doubao",
        "name": "豆包定制[聚合音源]",
        "origin": "lx",
        "platforms": [],
        "verified": true
      },
      {
        "id": "lx-allinone",
        "name": "仓库音源整合",
        "origin": "lx",
        "platforms": [],
        "verified": true
      },
      {
        "id": "lx-fish",
        "name": "fish_music",
        "origin": "lx",
        "platforms": [],
        "verified": true
      },
      {
        "id": "lx-hyw",
        "name": "HYWmusic_公益版",
        "origin": "lx",
        "platforms": [],
        "verified": true
      },
      {
        "id": "lx-qdy",
        "name": "全豆要[聚合音源]",
        "origin": "lx",
        "platforms": [],
        "verified": true
      },
      {
        "id": "lx-qingliang",
        "name": "轻量音源（四平台多源并行）",
        "origin": "lx",
        "platforms": [],
        "verified": true
      },
      {
        "id": "lx-jiexiang",
        "name": "杰翔聚合音源",
        "origin": "lx",
        "platforms": [],
        "verified": true
      }
    ]
  },
  "failed": {
    "vod": 45,
    "live": 18,
    "musicfree": 59,
    "lx": 12
  },
  "bookTop": [
    "阅友小说",
    "笔趣阁③",
    "天域小说网",
    "蚂蚁阅读",
    "鬼吹灯",
    "笔趣网",
    "零零小说",
    "必去书库",
    "无极小说",
    "无限小说",
    "飞卢小说💰",
    "🌸宝书网"
  ],
  "hero": {
    "title": "明日乐园",
    "meta": "2026 · 剧情/科幻 · 全16集",
    "episodes": 8,
    "source": "光速资源",
    "badge": "11 个影视源可播",
    "backdrop": ""
  },
  "continueWatching": [
    {
      "title": "明日乐园",
      "ep": "第03集 夜航",
      "progress": 62,
      "cover": ""
    },
    {
      "title": "无上神帝",
      "ep": "第12集 破境",
      "progress": 34,
      "cover": ""
    },
    {
      "title": "盘龙斗罗",
      "ep": "第28集 魂环",
      "progress": 81,
      "cover": ""
    },
    {
      "title": "我家的熊孩子",
      "ep": "E412",
      "progress": 12,
      "cover": ""
    }
  ],
  "films": [
    {
      "title": "明日乐园",
      "sub": "剧情 · 2026",
      "tag": "热播",
      "cover": ""
    },
    {
      "title": "灿烂的遗产",
      "sub": "都市 · 2026",
      "tag": "新剧",
      "cover": ""
    },
    {
      "title": "逆天至尊",
      "sub": "动漫 · 热血",
      "tag": "更新",
      "cover": ""
    },
    {
      "title": "紫色大丽花",
      "sub": "悬疑 · 2026",
      "tag": "独播",
      "cover": ""
    },
    {
      "title": "八尾",
      "sub": "奇幻 · 古装",
      "tag": "高分",
      "cover": ""
    },
    {
      "title": "宫阙结同心",
      "sub": "古装 · 言情",
      "tag": "甜宠",
      "cover": ""
    },
    {
      "title": "此生唯愿岁岁海棠",
      "sub": "古装 · 虐恋",
      "tag": "新剧",
      "cover": ""
    },
    {
      "title": "爱意散尽余生自渡",
      "sub": "都市 · 情感",
      "tag": "热播",
      "cover": ""
    },
    {
      "title": "无上神帝",
      "sub": "动漫 · 修仙",
      "tag": "热血",
      "cover": ""
    },
    {
      "title": "我家的熊孩子",
      "sub": "综艺 · 真人秀",
      "tag": "周更",
      "cover": ""
    },
    {
      "title": "盘龙斗罗",
      "sub": "动漫 · 奇幻",
      "tag": "更新",
      "cover": ""
    },
    {
      "title": "年度歌谣大战",
      "sub": "音乐 · 舞台",
      "tag": "live",
      "cover": ""
    }
  ],
  "tracks": [
    {
      "title": "绿色",
      "artist": "陈雪凝",
      "badge": "网易/酷我",
      "dur": "04:29",
      "cover": ""
    },
    {
      "title": "绿色 (Live)",
      "artist": "刘雨昕/姚晓棠",
      "badge": "Live",
      "dur": "04:12",
      "cover": ""
    },
    {
      "title": "晴天",
      "artist": "周杰伦",
      "badge": "酷我",
      "dur": "04:29",
      "cover": ""
    },
    {
      "title": "海阔天空",
      "artist": "Beyond",
      "badge": "网易",
      "dur": "05:24",
      "cover": ""
    },
    {
      "title": "无名之辈",
      "artist": "陈雪燃",
      "badge": "影视OST",
      "dur": "03:58",
      "cover": ""
    },
    {
      "title": "夏天的风",
      "artist": "温岚",
      "badge": "酷我",
      "dur": "04:03",
      "cover": ""
    },
    {
      "title": "起风了",
      "artist": "买辣椒也用券",
      "badge": "网易",
      "dur": "05:25",
      "cover": ""
    },
    {
      "title": "晴天 (Hi-Res)",
      "artist": "陈雪凝 cover",
      "badge": "B站",
      "dur": "04:31",
      "cover": ""
    }
  ],
  "books": [
    {
      "title": "史上最强炼气期",
      "author": "李道然",
      "cat": "玄幻 · 炼气",
      "progress": 42,
      "chapter": "第1284章 一念沧海",
      "hit": true,
      "cover": ""
    },
    {
      "title": "炼气十万年",
      "author": "勺子",
      "cat": "玄幻 · 无敌流",
      "progress": 18,
      "chapter": "第312章 老祖出山",
      "cover": ""
    },
    {
      "title": "夜的命名术",
      "author": "会说话的肘子",
      "cat": "都市 · 异能",
      "progress": 67,
      "chapter": "第208章 时间囚徒",
      "cover": ""
    },
    {
      "title": "深海余烬",
      "author": "远瞳",
      "cat": "科幻 · 克苏鲁",
      "progress": 5,
      "chapter": "第46章 失乡号",
      "cover": ""
    },
    {
      "title": "苍穹榜·圣灵纪",
      "author": "天蚕土豆",
      "cat": "玄幻 · 少年",
      "progress": 88,
      "chapter": "第996章 圣灵出世",
      "cover": ""
    },
    {
      "title": "我在精神病院学斩神",
      "author": "三九音域",
      "cat": "都市 · 神明",
      "progress": 53,
      "chapter": "第620章 守夜人",
      "cover": ""
    },
    {
      "title": "长安的荔枝",
      "author": "马伯庸",
      "cat": "历史 · 古风",
      "progress": 100,
      "chapter": "全文读完",
      "cover": ""
    },
    {
      "title": "王国血脉",
      "author": "无主之剑",
      "cat": "奇幻 · 权谋",
      "progress": 30,
      "chapter": "第177章 棋局",
      "cover": ""
    }
  ],
  "liveChannels": [
    {
      "name": "CCTV-1 综合",
      "group": "央视",
      "logo": "1"
    },
    {
      "name": "CCTV-5 体育",
      "group": "央视",
      "logo": "5"
    },
    {
      "name": "CCTV-6 电影",
      "group": "央视",
      "logo": "6"
    },
    {
      "name": "CCTV-8 剧集",
      "group": "央视",
      "logo": "8"
    },
    {
      "name": "湖南卫视",
      "group": "卫视",
      "logo": "湘"
    },
    {
      "name": "浙江卫视",
      "group": "卫视",
      "logo": "浙"
    },
    {
      "name": "东方卫视",
      "group": "卫视",
      "logo": "东"
    },
    {
      "name": "虎牙一起看",
      "group": "轮播",
      "logo": "虎"
    },
    {
      "name": "斗鱼一起看",
      "group": "轮播",
      "logo": "斗"
    },
    {
      "name": "YY 轮播",
      "group": "轮播",
      "logo": "YY"
    }
  ]
};

/* ------------------------------------------------------------------ */
/* 类型化映射：原型原始 cover 字段（原远程生成图 URL，已清空）转移到 coverRemote，
/* cover 字段保留给本地 <Cover seed> 生成器（默认用标题做种子）。        */
/* ------------------------------------------------------------------ */

interface RawTrack {
  title: string;
  artist: string;
  badge?: string;
  dur?: string;
  cover?: string;
}

/** "04:29" -> 269 秒；无法解析时返回 0 */
export function parseDuration(text?: string): number {
  if (!text) return 0;
  const parts = text.split(':').map(p => Number(p));
  if (parts.some(n => Number.isNaN(n))) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}



export const mockHero = rawData.hero;

export const mockContinueWatching: ContinueWatching[] =
  rawData.continueWatching.map(w => ({
    title: w.title,
    ep: w.ep,
    progress: w.progress,
    cover: w.title,
    coverRemote: w.cover,
  }));

export const mockFilms: VodItem[] = rawData.films.map((f, i) => ({
  idx: i,
  title: f.title,
  sub: f.sub,
  tag: f.tag,
  cover: f.title,
  coverRemote: f.cover,
}));

export const mockTracks: UnifiedSong[] = (rawData.tracks as RawTrack[]).map(
  (t, i) => ({
    id: `song-${i}`,
    platform: t.badge,
    title: t.title,
    artist: t.artist,
    duration: parseDuration(t.dur),
    durationText: t.dur,
    cover: t.title,
    coverRemote: t.cover,
    badge: t.badge,
  }),
);

export const mockBooks: BookItem[] = rawData.books.map(b => ({
  title: b.title,
  author: b.author,
  cat: b.cat,
  progress: b.progress,
  chapter: b.chapter,
  hit: b.hit,
  cover: b.title,
  coverRemote: b.cover,
}));

export const mockLiveChannels: LiveChannel[] = rawData.liveChannels;
export const mockVodSources: VodSource[] = rawData.vodSources;
export const mockLiveSources: LiveSource[] = rawData.liveSources;
export const mockMusicPlugins = rawData.musicPlugins;
export const mockBookTop: string[] = rawData.bookTop;

/** 完整类型化聚合数据（对应 window.YDSJ_DATA） */
export const mockData: MockData = {
  generatedAt: rawData.generatedAt,
  counts: rawData.counts as MockData['counts'],
  vodSources: mockVodSources,
  liveSources: mockLiveSources,
  musicPlugins: mockMusicPlugins as MockData['musicPlugins'],
  failed: rawData.failed,
  bookTop: mockBookTop,
  hero: rawData.hero,
  continueWatching: mockContinueWatching,
  films: mockFilms,
  tracks: mockTracks,
  books: mockBooks,
  liveChannels: mockLiveChannels,
};

/* ================================================================== */
/* features.js 移植：额外曲目 / 歌单 / 下载 / 历史                      */
/* ================================================================== */

/** features.js EXTRA_TRACKS（6 首，id 接在 mockTracks 之后） */
export const EXTRA_TRACKS: UnifiedSong[] = [
  {title: '稻香', artist: '周杰伦', badge: '酷我', durationText: '03:43'},
  {title: '七里香', artist: '周杰伦', badge: '网易', durationText: '04:59'},
  {title: '富士山下', artist: '陈奕迅', badge: '酷我', durationText: '04:20'},
  {title: '光年之外', artist: '邓紫棋', badge: '网易', durationText: '03:55'},
  {title: '后来', artist: '刘若英', badge: '酷我', durationText: '05:40'},
  {title: '平凡之路', artist: '朴树', badge: '网易', durationText: '05:01'},
].map((t, i) => ({
  id: `song-${mockTracks.length + i}`,
  platform: t.badge,
  cover: t.title,
  duration: parseDuration(t.durationText),
  ...t,
}));

/** features.js ALL_SONGS = tracks.concat(extraTracks)，共 14 首 */
export const ALL_SONGS: UnifiedSong[] = mockTracks.concat(EXTRA_TRACKS);

/** features.js PLAYLISTS（12 个官方/用户歌单） */
export const PLAYLISTS: Playlist[] = [
  {id: 'pl-like', name: '我喜欢的音乐', owner: '悦动用户', count: 128, kind: 'MUSIC', tone: 2, desc: '收藏的单曲'},
  {id: 'pl-night', name: '深夜单曲循环', owner: '悦动用户', count: 36, kind: 'MUSIC', tone: 4, desc: '凌晨两点的情绪出口'},
  {id: 'pl-commute', name: '通勤华语精选', owner: '悦动用户', count: 52, kind: 'MUSIC', tone: 0, desc: '地铁公交上的熟悉旋律'},
  {id: 'pl-focus', name: '专注纯音乐', owner: '悦动用户', count: 24, kind: 'DISC', tone: 2, desc: '工作学习 BGM'},
  {id: 'pl-hot', name: '华语热歌榜 TOP100', owner: '悦动榜单', count: 100, kind: 'MUSIC', tone: 1, desc: '每日更新'},
  {id: 'pl-green', name: '《绿色》治愈合集', owner: '悦动编辑', count: 18, kind: 'MUSIC', tone: 2, desc: '若不是你突然闯进我生活'},
  {id: 'pl-drive', name: '车载 DJ 节奏', owner: '悦动编辑', count: 44, kind: 'DISC', tone: 1, desc: '跑山高速提神节拍'},
  {id: 'pl-emo', name: '深夜 Emo 情歌', owner: '悦动编辑', count: 63, kind: 'MUSIC', tone: 3, desc: '别在深夜听这些歌'},
  {id: 'pl-ost', name: '影视 OST 精选', owner: '悦动编辑', count: 29, kind: 'MUSIC', tone: 0, desc: '明日乐园 / 无名之辈 / 晴天'},
  {id: 'pl-lofi', name: '咖啡 Lo-Fi 白噪音', owner: '悦动编辑', count: 31, kind: 'DISC', tone: 4, desc: '看书与写代码伴侣'},
  {id: 'pl-canto', name: '粤语经典', owner: '悦动编辑', count: 47, kind: 'MUSIC', tone: 5, desc: '富士山下 · 海阔天空'},
  {id: 'pl-rap', name: '说唱新声代', owner: '悦动编辑', count: 38, kind: 'MUSIC', tone: 5, desc: '中文说唱新鲜血液'},
];

/** features.js MINE_IDS：默认出现在「我的歌单」的 4 个 */
export const MINE_IDS: string[] = ['pl-like', 'pl-night', 'pl-commute', 'pl-focus'];

/** features.js 初始下载任务（4 条） */
export const INITIAL_DOWNLOAD_TASKS: DownloadTask[] = [
  {id: 'd1', kind: 'vod', title: '明日乐园 · 第03集 夜航', sub: '光速资源 · 720P MP4', progress: 72, speed: '1.8 MB/s', status: 'ing', size: '128 MB'},
  {id: 'd2', kind: 'music', title: '绿色 · 陈雪凝', sub: 'FLAC 无损 · 含歌词', progress: 46, speed: '820 KB/s', status: 'ing', size: '28 MB'},
  {id: 'd3', kind: 'book', title: '史上最强炼气期 · 第1284章', sub: 'TXT · 3.2 MB', progress: 100, speed: '', status: 'done', size: '3.2 MB'},
  {id: 'd4', kind: 'music', title: '晴天 · 周杰伦', sub: '320K MP3 · 10.4 MB', progress: 100, speed: '', status: 'done', size: '10.4 MB'},
];

/** features.js dlSettings 默认值（v:1） */
export const DEFAULT_DOWNLOAD_SETTINGS: DownloadSettings = {
  quality: '标准',
  wifiOnly: true,
  lyrics: true,
  concurrent: 2,
  naming: 'title-artist',
};

/** features.js fileName 纯函数：歌曲 + 命名策略 -> 文件名（不含扩展名） */
export function fileName(
  song: Pick<UnifiedSong, 'title' | 'artist'>,
  s: DownloadSettings,
): string {
  const safe = (v: string | undefined, fallback: string) =>
    (v || fallback).replace(/[\\/:*?"<>|]/g, '_');
  const t = safe(song.title, '未知歌曲');
  const a = safe(song.artist, '未知艺术家');
  if (s.naming === 'artist-title') return `${a} - ${t}`;
  if (s.naming === 'title') return t;
  return `${t} - ${a}`;
}

/** features.js openHistory 的初始分组（由 mock 派生） */
export const INITIAL_HISTORY: HistoryItem[] = [
  ...mockContinueWatching.map<HistoryItem>((w, i) => ({
    id: `hist-vod-${i}`,
    type: 'vod',
    idx: i,
    title: w.title,
    sub: `${w.ep} · 看到 ${w.progress}%`,
    time: i === 0 ? '刚刚' : '昨天',
    progress: w.progress,
    cover: w.title,
  })),
  ...mockTracks.slice(0, 5).map<HistoryItem>((s, i) => ({
    id: `hist-music-${i}`,
    type: 'music',
    idx: i,
    title: s.title,
    sub: `${s.artist} · ${s.badge ?? '统一音源'}`,
    time: i === 0 ? '17:10' : `周${'一二三四五'[i % 5]}`,
    progress: i === 0 ? 82 : undefined,
    cover: s.title,
  })),
  ...mockBooks.slice(0, 4).map<HistoryItem>((b, i) => ({
    id: `hist-book-${i}`,
    type: 'book',
    idx: i,
    title: b.title,
    sub: `${b.chapter ?? ''} · 读至 ${b.progress ?? 0}%`,
    time: i === 0 ? '今天' : '本周',
    progress: b.progress,
    cover: b.title,
  })),
];
