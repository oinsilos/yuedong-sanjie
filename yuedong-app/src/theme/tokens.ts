/**
 * 悦动三界 · 设计令牌
 * 完整移植自 app-ui/styles/main.css 的 :root 与浅色补丁层（约 937-1104 行）。
 * RN 端使用方式：import { theme } from '@/theme';
 */
import type {ViewStyle} from 'react-native';

export const colors = {
  /** App 页面底：冷雾白 */
  bg: '#F3F5F8',
  /** 凹陷/统计块底 */
  bgDeep: '#E9EDF2',
  /** 卡片白 */
  surface: '#FFFFFF',
  /** 次级浅底 */
  surface2: '#F6F8FA',
  /** 按压/轨道浅灰 */
  surface3: '#ECEFF4',
  /** 主文字：墨黑 */
  ink: '#161A21',
  /** 次标题 */
  ink2: '#3C434E',
  /** 次要正文 */
  muted: '#666F7C',
  /** 弱化/装饰文字（不用于关键信息） */
  muted2: '#97A0AD',
  /** 卡片描边 */
  line: '#E2E6EC',
  /** 分隔线 */
  lineSoft: '#EEF1F5',

  /** 朱红：统一主交互 */
  brand: '#C93A22',
  brandDeep: '#A82E1A',
  brandInk: '#FFFFFF',
  /** 朱红淡底 */
  brandSoft: '#FBE9E4',

  /** 音乐分类：深翡翠 */
  music: '#0A7250',
  musicInk: '#FFFFFF',
  musicSoft: '#E2F4EC',
  /** 影视分类：深琥珀 */
  film: '#C2660A',
  filmInk: '#1D0E02',
  filmSoft: '#FBEED9',
  /** 书斋分类：深紫 */
  book: '#8F3AAE',
  bookInk: '#FFFFFF',
  bookSoft: '#F6E8FB',
  /** 直播分类：深青 */
  live: '#0C7490',
  liveInk: '#FFFFFF',
  liveSoft: '#E0F4F8',

  danger: '#DC3B30',
  ok: '#0A7250',
  warn: '#B07409',

  /** 深色媒体面（Hero / 播放器 / 封面兜底） */
  mediaScrim: 'rgba(5, 7, 6, 0.55)',
  white: '#FFFFFF',
  black: '#000000',
  transparent: 'transparent',
} as const;

export type AppColor = keyof typeof colors;

/**
 * 语义令牌（v2）：分类色与文字层级。
 * 规则：朱红 brand 只承担全局主 CTA 与关键强调；四板块用各自的分类色做识别。
 * 所有新组件必须引用这里，禁止硬编码色值。
 */
export const category = {
  film: {base: colors.film, soft: colors.filmSoft, ink: colors.filmInk, on: '#FFFFFF'},
  music: {base: colors.music, soft: colors.musicSoft, ink: colors.musicInk, on: '#FFFFFF'},
  book: {base: colors.book, soft: colors.bookSoft, ink: colors.bookInk, on: '#FFFFFF'},
  live: {base: colors.live, soft: colors.liveSoft, ink: colors.liveInk, on: '#FFFFFF'},
} as const;

export type CategoryKey = keyof typeof category;

/** 文字三层灰度：主文字 / 次要 / 辅助（辅助不用于关键信息） */
export const text = {
  primary: colors.ink,
  secondary: colors.muted,
  tertiary: colors.muted2,
  body: colors.ink2,
} as const;

/** 媒体面（播放器 / 详情 Hero / 遮罩）专用色，集中管理 */
export const media = {
  scrim: colors.mediaScrim,
  heroFadeFrom: 'rgba(5,7,6,0.42)',
  heroFadeMid: 'rgba(5,7,6,0.05)',
  heroFadeTo: 'rgba(5,7,6,0.82)',
  paper: '#F6F1E6',
  paperInk: '#2A2418',
  nightBg: '#121417',
  nightInk: '#C9CDD3',
} as const;

export const radius = {
  /** 10 */
  s: 10,
  /** 16 */
  m: 16,
  /** 22 */
  l: 22,
  /** 28 */
  xl: 28,
  /** 全胶囊 */
  pill: 999,
} as const;

/** 圆角层级（v2 语义）：标签/角标 < 图片/输入 < 卡片 < 弹层 */
export const radiusRole = {
  tag: 8,
  control: 12,
  card: 20,
  sheet: 28,
} as const;

/** 间距基线 4pt：spacing.xs=4 ... */
export const spacing = {
  base: 4,
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 18,
  xxl: 24,
  xxxl: 32,
} as const;

/** 字体阶（与 Web 端 px 对齐，RN 默认 vp≈px） */
export const fontSize = {
  f10: 10,
  f11: 11,
  f12: 12,
  f13: 13,
  f14: 14,
  f15: 15,
  f16: 16,
  f17: 17,
  f18: 18,
  f19: 19,
  f21: 21,
  f25: 25,
  f27: 27,
  f30: 30,
} as const;

/**
 * 字体族。
 * Android/iOS 默认不打包 Syne / Noto Sans SC，故 display 仅作首选字体名，
 * 未命中时由系统回退（iOS PingFang SC / Android 系统中文）。
 * fontFamily 单值无法传 fallback 数组，需要显式字体栈的组件可用 fontFamilyDisplayStack。
 */
export const fontFamily = {
  /** 展示标题首选（未打包时回退系统中文） */
  display: 'Syne',
  /** 正文：undefined 即系统默认 */
  body: undefined as string | undefined,
  mono: 'JetBrains Mono',
};

export const fontFamilyDisplayStack = [
  'Syne',
  'Noto Sans SC',
  'PingFang SC',
  'Microsoft YaHei',
] as const;

/** 动效时长（ms）与错峰步进 */
export const motion = {
  /** Tab 指示条 260ms spring */
  tab: 260,
  /** 底部操作表上滑 340ms */
  sheet: 340,
  /** 通用淡入 220ms */
  fade: 220,
  /** 视图进入 280ms */
  viewIn: 280,
  /** stagger 每项延迟步进 40ms（Web 原型为 ~50ms） */
  staggerStep: 40,
  /** Toast 驻留 2200ms */
  toastDuration: 2200,
  /** 按压反馈 130ms */
  press: 130,
} as const;

/** 缓动曲线（供 Reanimated Easing.bezier 使用） */
export const easing = {
  spring: [0.34, 1.32, 0.46, 1] as const,
  out: [0.22, 0.9, 0.3, 1] as const,
  inOut: [0.65, 0, 0.35, 1] as const,
};

function iosShadow(
  opacity: number,
  radiusValue: number,
  offset: number,
  height: number,
): Pick<
  ViewStyle,
  | 'shadowColor'
  | 'shadowOpacity'
  | 'shadowRadius'
  | 'shadowOffset'
  | 'elevation'
> {
  return {
    shadowColor: '#172033',
    shadowOpacity: opacity,
    shadowRadius: radiusValue,
    shadowOffset: {width: offset, height},
    elevation: Math.round(radiusValue / 2),
  };
}

/** 两套阴影：卡片（0 8 24 / .08）与悬浮（0 18 48 / .16） */
export const shadow = {
  card: iosShadow(0.08, 12, 0, 8),
  float: iosShadow(0.16, 24, 0, 18),
  /** 品牌色投影：主按钮 */
  brand: {
    shadowColor: colors.brand,
    shadowOpacity: 0.3,
    shadowRadius: 12,
    shadowOffset: {width: 0, height: 8},
    elevation: 6,
  } as ViewStyle,
  /** 歌单悬浮播放钮 */
  brandSm: {
    shadowColor: colors.brand,
    shadowOpacity: 0.4,
    shadowRadius: 10,
    shadowOffset: {width: 0, height: 8},
    elevation: 5,
  } as ViewStyle,
} as const;

/** 布局常量 */
export const layout = {
  /** Web 原型手机画框宽度，横轨卡片宽度按此基准 */
  designWidth: 390,
  screenPaddingH: 18,
  tabBarHeight: 62,
  miniPlayerHeight: 58,
  touchMin: 44,
} as const;

export const theme = {
  colors,
  category,
  text,
  media,
  radius,
  radiusRole,
  spacing,
  fontSize,
  fontFamily,
  fontFamilyDisplayStack,
  motion,
  easing,
  shadow,
  layout,
} as const;

export type Theme = typeof theme;

export default theme;
