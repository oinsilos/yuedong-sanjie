/**
 * Icon —— 由 app-ui/index.html 的 26 个 <symbol id="i-*"> 1:1 重绘为 react-native-svg。
 * 描边型使用 stroke="currentColor"（由 Svg 的 color 属性驱动），填充型 fill="currentColor"。
 */
import React, {Children, Fragment, isValidElement, cloneElement} from 'react';
import type {ReactElement, ReactNode} from 'react';
import {Svg, Path, Rect, Circle} from 'react-native-svg';
import {colors} from '@/theme';

export type IconName =
  | 'home'
  | 'film'
  | 'note'
  | 'book'
  | 'user'
  | 'search'
  | 'play'
  | 'pause'
  | 'prev'
  | 'next'
  | 'close'
  | 'back'
  | 'chevronRight'
  | 'chevronDown'
  | 'tv'
  | 'shuffle'
  | 'repeat'
  | 'heart'
  | 'list'
  | 'server'
  | 'check'
  | 'clock'
  | 'download'
  | 'sliders'
  | 'bookmark'
  | 'spark';

export interface IconProps {
  name: IconName;
  size?: number;
  color?: string;
  /** 覆盖描边宽度（源 symbol 各自带 1.7~2.1 的默认宽度） */
  strokeWidth?: number;
}

/** 递归给带 stroke 的元素注入统一 strokeWidth（含 Fragment 子节点） */
function injectStrokeWidth(node: ReactNode, sw: number): ReactNode {
  return Children.map(node, child => {
    if (!isValidElement(child)) {
      return child;
    }
    const el = child as ReactElement<{
      stroke?: string;
      strokeWidth?: number;
      children?: ReactNode;
    }>;
    if (el.type === Fragment) {
      return injectStrokeWidth(el.props.children, sw);
    }
    if (el.props.stroke !== undefined) {
      return cloneElement(el, {strokeWidth: sw});
    }
    return child;
  });
}

const ICONS: Record<IconName, ReactNode> = {
  home: (
    <>
      <Path
        d="M4 10.5 12 4l8 6.5"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Path
        d="M6 9.5V20h12V9.5"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Path
        d="M10 20v-5h4v5"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  film: (
    <>
      <Rect
        x="3.5"
        y="4.5"
        width="17"
        height="15"
        rx="2.5"
        stroke="currentColor"
        strokeWidth={1.8}
      />
      <Path
        d="M8 4.5v15M16 4.5v15M3.5 9h4.5M3.5 15h4.5M16 9h4.5M16 15h4.5"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
      />
    </>
  ),
  note: (
    <>
      <Path
        d="M9 18V6l10-2v12"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Circle
        cx="6.5"
        cy="18"
        r="2.5"
        stroke="currentColor"
        strokeWidth={1.8}
      />
      <Circle
        cx="16.5"
        cy="16"
        r="2.5"
        stroke="currentColor"
        strokeWidth={1.8}
      />
    </>
  ),
  book: (
    <>
      <Path
        d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinejoin="round"
      />
      <Path
        d="M4 20.5A2.5 2.5 0 0 1 6.5 18H20v3H6.5A2.5 2.5 0 0 1 4 18.5z"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinejoin="round"
      />
    </>
  ),
  user: (
    <>
      <Circle
        cx="12"
        cy="8"
        r="4"
        stroke="currentColor"
        strokeWidth={1.8}
      />
      <Path
        d="M4.5 20.5c1.2-3.6 4-5 7.5-5s6.3 1.4 7.5 5"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
      />
    </>
  ),
  search: (
    <>
      <Circle
        cx="11"
        cy="11"
        r="6.5"
        stroke="currentColor"
        strokeWidth={1.8}
      />
      <Path
        d="m16 16 4.5 4.5"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
      />
    </>
  ),
  play: <Path d="M8 5.5v13l11-6.5z" fill="currentColor" />,
  pause: (
    <>
      <Rect x="7" y="5" width="3.4" height="14" rx="1.2" fill="currentColor" />
      <Rect
        x="13.6"
        y="5"
        width="3.4"
        height="14"
        rx="1.2"
        fill="currentColor"
      />
    </>
  ),
  prev: (
    <>
      <Path
        d="M7 6v12"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
      />
      <Path d="M17 6.5v11L8.5 12z" fill="currentColor" />
    </>
  ),
  next: (
    <>
      <Path
        d="M17 6v12"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
      />
      <Path d="M7 6.5v11L15.5 12z" fill="currentColor" />
    </>
  ),
  close: (
    <Path
      d="m6 6 12 12M18 6 6 18"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
    />
  ),
  back: (
    <Path
      d="M14.5 5.5 8 12l6.5 6.5"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  chevronRight: (
    <Path
      d="m9 5.5 6.5 6.5L9 18.5"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  chevronDown: (
    <Path
      d="m5.5 9 6.5 6.5L18.5 9"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  tv: (
    <>
      <Rect
        x="3"
        y="6"
        width="18"
        height="12.5"
        rx="2.5"
        stroke="currentColor"
        strokeWidth={1.8}
      />
      <Path
        d="m9 21 3-2.5L15 21"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  shuffle: (
    <Path
      d="M4 7h4l10 10h2M16 7h4m0 0V3.5M20 7l-3.5 3.5M4 17h4l2.5-2.5M14 10l6-3"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  repeat: (
    <Path
      d="M17 3.5 20.5 7 17 10.5M20.5 7H8a4 4 0 0 0-4 4v1M7 20.5 3.5 17 7 13.5M3.5 17H16a4 4 0 0 0 4-4v-1"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  heart: (
    <Path
      d="M12 20s-7.5-4.6-9.2-9A4.8 4.8 0 0 1 12 6.2 4.8 4.8 0 0 1 21.2 11c-1.7 4.4-9.2 9-9.2 9z"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinejoin="round"
    />
  ),
  list: (
    <>
      <Path
        d="M8 6h12M8 12h12M8 18h12"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
      />
      <Circle cx="4.2" cy="6" r="1.3" fill="currentColor" />
      <Circle cx="4.2" cy="12" r="1.3" fill="currentColor" />
      <Circle cx="4.2" cy="18" r="1.3" fill="currentColor" />
    </>
  ),
  server: (
    <>
      <Rect
        x="3.5"
        y="4"
        width="17"
        height="7"
        rx="2"
        stroke="currentColor"
        strokeWidth={1.8}
      />
      <Rect
        x="3.5"
        y="13"
        width="17"
        height="7"
        rx="2"
        stroke="currentColor"
        strokeWidth={1.8}
      />
      <Path
        d="M7 7.5h.01M7 16.5h.01"
        stroke="currentColor"
        strokeWidth={2.4}
        strokeLinecap="round"
      />
    </>
  ),
  check: (
    <Path
      d="m5 12.5 4.5 4.5L19 7"
      stroke="currentColor"
      strokeWidth={2.1}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  clock: (
    <>
      <Circle
        cx="12"
        cy="12"
        r="8.5"
        stroke="currentColor"
        strokeWidth={1.8}
      />
      <Path
        d="M12 7.5V12l3 2"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
      />
    </>
  ),
  download: (
    <Path
      d="M12 4v11m0 0 4-4m-4 4-4-4M5 19.5h14"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  sliders: (
    <>
      <Path
        d="M4 7h10M18 7h2M4 17h2M10 17h10"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
      />
      <Circle
        cx="16"
        cy="7"
        r="2.2"
        stroke="currentColor"
        strokeWidth={1.8}
      />
      <Circle
        cx="8"
        cy="17"
        r="2.2"
        stroke="currentColor"
        strokeWidth={1.8}
      />
    </>
  ),
  bookmark: (
    <Path
      d="M6 4.5h12V21l-6-4-6 4z"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinejoin="round"
    />
  ),
  spark: (
    <Path
      d="M12 3c.8 4.6 2.4 6.2 7 7-4.6.8-6.2 2.4-7 7-.8-4.6-2.4-6.2-7-7 4.6-.8 6.2-2.4 7-7z"
      fill="currentColor"
    />
  ),
};

export function Icon({
  name,
  size = 24,
  color = colors.ink2,
  strokeWidth,
}: IconProps): React.ReactElement {
  const content = ICONS[name] ?? null;
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      color={color}
      accessible={false}
    >
      {strokeWidth == null ? content : injectStrokeWidth(content, strokeWidth)}
    </Svg>
  );
}

export default Icon;
