/**
 * Cover —— RN 版离线排版封面，1:1 移植 app-ui/scripts/app.js 的
 * ART_PALETTES / hashStr / paletteFor / wrapCJK / artURI。
 *
 * 实现说明：整块封面用 react-native-svg 按 600×(600|340|800) 的原始坐标系绘制，
 * preserveAspectRatio="xMidYMid slice" 自动裁切缩放，因此任意宽高都能保持原型构图。
 * 尺寸默认由父容器决定：不传 width/height 时通过 style 或父级约束撑满。
 */
import React, {useEffect, useId, useMemo, useRef, useState} from 'react';
import {View, StyleSheet, Image, Animated} from 'react-native';
import type {StyleProp, ViewStyle} from 'react-native';
import {
  Svg,
  Defs,
  LinearGradient,
  RadialGradient,
  Stop,
  Rect,
  Circle,
  Line,
  Text as SvgText,
} from 'react-native-svg';
import {radius as radiusTokens} from '@/theme';

export type CoverKind =
  | 'FILM'
  | 'MUSIC'
  | 'BOOK'
  | 'LIVE'
  | 'DISC'
  | 'BACKDROP'
  | 'HERO';

export interface CoverProps {
  title: string;
  /** 种子；默认 `${seed}|${title}` 参与哈希，通常传条目 id 或不传 */
  seed?: string;
  kind?: CoverKind;
  width?: number | '100%';
  height?: number | '100%';
  /** 默认 16（radius.m）；书封原型用 12，可显式传 */
  radius?: number;
  style?: StyleProp<ViewStyle>;
  /**
   * 真实封面地址（http/https/data/file）。
   * 合法时叠在 SVG 排版封面之上渲染真实图片：加载中先显示 SVG 打底，
   * 加载成功淡入，onError 后回退仅显示 SVG 封面。
   */
  uri?: string | null;
}

/** 是否为可交给 RN Image 渲染的封面地址（trim 后非空且协议受支持） */
function normalizeCoverUri(uri?: string | null): string {
  if (typeof uri !== 'string') return '';
  const trimmed = uri.trim();
  if (!trimmed) return '';
  return /^(https?:\/\/|data:|file:)/i.test(trimmed) ? trimmed : '';
}

/** 已预热/正在预热的远程封面（避免同一列表重复触发） */
const prefetchedCoverUris = new Set<string>();

/**
 * 预热一组远程封面（仅 http/https），并发上限默认 4 的有界队列。
 *
 * 说明：RN 内置 Image 在 Android 上由 Fresco/OkHttp 的原生线程池并发加载，
 * 并自带内存/磁盘缓存；这里只是把列表前若干张提前放入队列预热，避免一次性
 * 把大量图片请求瞬间打满连接，失败静默、不阻塞界面。
 */
export function prefetchCovers(
  uris: Array<string | null | undefined>,
  concurrency: number = 4,
): void {
  const queue: string[] = [];
  const seen = new Set<string>();
  for (const raw of uris || []) {
    if (typeof raw !== 'string') continue;
    const url = raw.trim();
    if (!/^https?:\/\//i.test(url)) continue;
    if (seen.has(url) || prefetchedCoverUris.has(url)) continue;
    seen.add(url);
    queue.push(url);
  }
  if (queue.length === 0) return;
  const limit = Math.max(
    1,
    Math.floor(Number.isFinite(concurrency) ? concurrency : 4),
  );
  let cursor = 0;
  let active = 0;

  const pump = (): void => {
    while (active < limit && cursor < queue.length) {
      const url = queue[cursor++];
      active++;
      prefetchedCoverUris.add(url);
      let task: Promise<unknown>;
      try {
        task =
          typeof Image.prefetch === 'function'
            ? Promise.resolve(Image.prefetch(url))
            : Promise.resolve(false);
      } catch {
        task = Promise.resolve(false);
      }
      task
        .then(
          ok => {
            if (ok === false) prefetchedCoverUris.delete(url);
          },
          () => {
            // 失败静默，并允许后续再次尝试预热
            prefetchedCoverUris.delete(url);
          },
        )
        .then(() => {
          active--;
          pump();
        });
    }
  };
  pump();
}

interface Palette {
  bg1: string;
  bg2: string;
  ac: string;
  ac2: string;
}

/** 与 app.js ART_PALETTES 完全一致的 6 套调色板 */
const ART_PALETTES: Palette[] = [
  {bg1: '#241206', bg2: '#0d0804', ac: '#e0913f', ac2: '#f6d3ac'}, // 0 琥珀（影视）
  {bg1: '#1c0c08', bg2: '#0c0504', ac: '#dd5a3c', ac2: '#f4c6b8'}, // 1 朱红（品牌/焦点）
  {bg1: '#07150f', bg2: '#040b08', ac: '#2fbf85', ac2: '#bdeed8'}, // 2 翡翠（音乐）
  {bg1: '#170a1d', bg2: '#0a050e', ac: '#b063d2', ac2: '#e7cbf3'}, // 3 紫（书斋）
  {bg1: '#061418', bg2: '#030b0e', ac: '#34b8d0', ac2: '#c4eef5'}, // 4 青（直播）
  {bg1: '#101526', bg2: '#070a14', ac: '#7e93e8', ac2: '#d6def8'}, // 5 靛（节奏点缀）
];

function hashStr(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (h * 31 + s.charCodeAt(i)) >>> 0;
  }
  return h;
}

function paletteFor(kind: CoverKind, seed: string, title: string): Palette {
  const h = hashStr(`${seed}|${title}`);
  if (kind === 'BOOK') return ART_PALETTES[3];
  if (kind === 'LIVE') return ART_PALETTES[4];
  if (kind === 'MUSIC') return ART_PALETTES[2];
  if (kind === 'DISC') return ART_PALETTES[h % 2 ? 2 : 4];
  if (kind === 'HERO') return ART_PALETTES[1];
  if (kind === 'BACKDROP') return ART_PALETTES[h % 2 ? 0 : 1];
  // FILM：暖色系为主，少量靛
  return ART_PALETTES[h % 7 === 0 ? 5 : h % 2];
}

/** 与 app.js wrapCJK 一致：去书名号/间隔号，按 n 字切行，最多 4 行 */
function wrapCJK(t: string, n: number): string[] {
  const text = String(t || '悦动三界').replace(/[《》·]/g, '');
  const lines: string[] = [];
  for (let i = 0; i < text.length; i += n) {
    lines.push(text.slice(i, i + n));
  }
  return lines.slice(0, 4);
}

const FONT_FAMILY_CJK = "'Noto Sans SC','PingFang SC','Microsoft YaHei',sans-serif";

function CoverImpl({
  title,
  seed,
  kind = 'FILM',
  width,
  height,
  radius = radiusTokens.m,
  style,
  uri,
}: CoverProps): React.ReactElement {
  const reactId = useId();
  const uid = useMemo(() => reactId.replace(/[^a-zA-Z0-9]/g, ''), [reactId]);
  const bgId = `cv-bg-${uid}`;
  const glowId = `cv-glow-${uid}`;

  const coverUri = normalizeCoverUri(uri);
  const [failedUri, setFailedUri] = useState<string | null>(null);
  // 已成功 onLoad 的 uri：成功后卸载重型 SVG，降低列表滑动时的原生节点数
  const [loadedUri, setLoadedUri] = useState<string | null>(null);
  const opacity = useRef(new Animated.Value(0)).current;
  const showImage = !!coverUri && failedUri !== coverUri;
  // 无合法 uri / 失败 / 图片尚未加载完成时保留 SVG（加载占位）；加载成功后卸载
  const showSvg = !showImage || loadedUri !== coverUri;

  useEffect(() => {
    // uri 变化：重置加载状态与淡入透明度（failedUri 保留原有失败记忆逻辑）
    setLoadedUri(null);
    opacity.setValue(0);
  }, [coverUri, opacity]);

  const t = title || '悦动三界';
  const p = paletteFor(kind, seed ?? '', t);

  const square = kind === 'MUSIC' || kind === 'DISC';
  const wide = kind === 'BACKDROP' || kind === 'LIVE';
  const W = 600;
  const H = square ? 600 : wide ? 340 : 800;

  const lines = wide || kind === 'DISC' ? [] : wrapCJK(t, square ? 4 : 6);
  const fs = square ? 86 : 58;
  const lh = Math.round(fs * 1.28);
  const blockH = lines.length * lh;
  const y0 = square
    ? H / 2 - blockH / 2 + fs * 0.35
    : H - 150 - blockH + fs;

  const gridCount = square ? 7 : wide ? 5 : 10;
  const gridStep = wide ? 64 : 80;

  const dimensionStyle: ViewStyle = {};
  if (width !== undefined) dimensionStyle.width = width;
  if (height !== undefined) dimensionStyle.height = height;

  return (
    <View
      style={[
        styles.root,
        dimensionStyle,
        radius !== undefined ? {borderRadius: radius} : null,
        style,
      ]}
    >
      {showSvg ? (
        <Svg
          width="100%"
          height="100%"
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="xMidYMid slice"
        >
          <Defs>
          <LinearGradient id={bgId} x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0" stopColor={p.bg1} />
            <Stop offset="1" stopColor={p.bg2} />
          </LinearGradient>
          <RadialGradient id={glowId} cx="0.82" cy="0.12" r="0.9">
            <Stop offset="0" stopColor={p.ac} stopOpacity={0.3} />
            <Stop offset="0.55" stopColor={p.ac} stopOpacity={0.05} />
            <Stop offset="1" stopColor={p.ac} stopOpacity={0} />
          </RadialGradient>
        </Defs>

        {/* 深底 + 径向氛围光 */}
        <Rect width={W} height={H} fill={`url(#${bgId})`} />
        <Rect width={W} height={H} fill={`url(#${glowId})`} />

        {/* 网格线 */}
        {Array.from({length: gridCount}, (_, i) => (
          <Line
            key={`g-${i}`}
            x1="0"
            y1={i * gridStep + 40}
            x2={W}
            y2={i * gridStep + 40}
            stroke={p.ac2}
            strokeOpacity={0.07}
            strokeWidth={1}
          />
        ))}

        {/* 类型纹样 */}
        {kind === 'DISC' ? (
          <>
            {[70, 118, 168, 220, 268].map(r => (
              <Circle
                key={`dc-${r}`}
                cx="300"
                cy="300"
                r={r}
                fill="none"
                stroke={p.ac}
                strokeOpacity={0.28}
                strokeWidth={r === 268 ? 2 : 1}
              />
            ))}
            {[0, 1, 2, 3, 4, 5, 6].map(i => (
              <Rect
                key={`db-${i}`}
                x={188 + i * 34}
                y={196 + ((i * 41) % 90)}
                width={15}
                rx={7.5}
                height={110 + ((i * 47) % 120)}
                fill={p.ac}
                opacity={0.3 + (i % 3) * 0.2}
              />
            ))}
          </>
        ) : kind === 'MUSIC' ? (
          [0, 1, 2, 3, 4].map(i => (
            <Rect
              key={`mb-${i}`}
              x={430 + i * 26}
              y={120 + ((i * 37) % 70)}
              width={13}
              rx={6.5}
              height={90 + ((i * 53) % 90)}
              fill={p.ac}
              opacity={0.25 + (i % 3) * 0.22}
            />
          ))
        ) : kind === 'BOOK' ? (
          <>
            <Rect
              x="452"
              y="60"
              width="98"
              height="98"
              rx={16}
              fill={p.ac}
              opacity={0.16}
              stroke={p.ac}
              strokeOpacity={0.5}
            />
            <SvgText
              x="501"
              y="128"
              textAnchor="middle"
              fontFamily={FONT_FAMILY_CJK}
              fontWeight="900"
              fontSize={52}
              fill={p.ac}
            >
              悦
            </SvgText>
          </>
        ) : wide ? (
          <>
            {[60, 105, 150].map(r => (
              <Circle
                key={`wc-${r}`}
                cx="505"
                cy="96"
                r={r}
                fill="none"
                stroke={p.ac}
                strokeOpacity={0.3}
                strokeWidth={2}
              />
            ))}
            <Circle cx="505" cy="96" r={24} fill={p.ac} fillOpacity={0.9} />
            {Array.from({length: 6}, (_, i) => (
              <Line
                key={`wl-${i}`}
                x1="0"
                y1={i * 64 + 20}
                x2="600"
                y2={i * 64 + 20}
                stroke={p.ac2}
                strokeOpacity={0.1}
                strokeWidth={1}
              />
            ))}
            <Rect x="44" y="250" width="54" height="5" rx={2.5} fill={p.ac} />
          </>
        ) : (
          <>
            {[0, 1, 2].map(i => (
              <Circle
                key={`fc-${i}`}
                cx="508"
                cy="150"
                r={70 + i * 42}
                fill="none"
                stroke={p.ac}
                strokeOpacity={0.35}
                strokeWidth={2}
              />
            ))}
            <Circle cx="508" cy="150" r={26} fill={p.ac} fillOpacity={0.85} />
          </>
        )}

        {/* 标题前强调短条 + 中文标题（DISC/横版无大标题） */}
        {!wide && kind !== 'DISC' ? (
          <>
            <Rect
              x="46"
              y={Math.max(40, y0 - fs - 34)}
              width="56"
              height="6"
              rx={3}
              fill={p.ac}
            />
            {lines.map((ln, i) => (
              <SvgText
                key={`t-${i}`}
                x="46"
                y={y0 + i * lh}
                fontFamily={FONT_FAMILY_CJK}
                fontWeight="900"
                fontSize={fs}
                letterSpacing={2}
                fill="#f4f6f1"
              >
                {ln}
              </SvgText>
            ))}
          </>
        ) : null}
        </Svg>
      ) : (
        // 真图已成功加载：用与 SVG 底色一致的极轻量 View 占位，不再挂载 SVG 树
        <View style={[StyleSheet.absoluteFill, {backgroundColor: p.bg1}]} />
      )}
      {showImage ? (
        <Animated.Image
          source={{uri: coverUri}}
          resizeMode="cover"
          onLoad={() => {
            setLoadedUri(coverUri);
            Animated.timing(opacity, {
              toValue: 1,
              duration: 180,
              useNativeDriver: true,
            }).start();
          }}
          onError={() => {
            setFailedUri(coverUri);
          }}
          style={[
            StyleSheet.absoluteFill,
            radius !== undefined ? {borderRadius: radius} : null,
            {opacity},
          ]}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    overflow: 'hidden',
    backgroundColor: '#0D0804',
  },
});

/** 列表场景下 props 多为原始值/稳定回调，memo 可避免父级重渲染连带刷新封面 */
export const Cover = React.memo(CoverImpl);
Cover.displayName = 'Cover';

export default Cover;
