/**
 * TrackRow —— 单曲行，还原 main.css .track-row（26 序号 / 48 封面 / 1fr 主信息 / 右侧操作）。
 * 播放中：行底 brandSoft 渐变、序号位置换成三段均衡器、右侧播放钮变为暂停并染 brand。
 * onAdd / onDownload 可选，传入后在时长与播放钮之间显示对应圆形小按钮。
 */
import React, {useEffect} from 'react';
import {View, Text, Pressable, StyleSheet} from 'react-native';
import type {StyleProp, ViewStyle} from 'react-native';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withRepeat,
  withTiming,
  withDelay,
} from 'react-native-reanimated';
import {colors, radius, fontSize} from '@/theme';
import type {UnifiedSong} from '@/types';
import {Cover} from './Cover';
import {Icon} from './Icon';

export interface TrackRowProps {
  song: UnifiedSong;
  /** 从 0 开始；展示时自动 +1 补零。不传则不显示序号列宽度仍保留 */
  index?: number;
  /** 当前行是否为播放曲目（含暂停态） */
  playing?: boolean;
  /** 当前是否真在发声（控制均衡器动画与 play/pause 图标）；默认跟随 playing */
  isAudible?: boolean;
  onPress?: (song: UnifiedSong, index?: number) => void;
  onAdd?: (song: UnifiedSong, index?: number) => void;
  onDownload?: (song: UnifiedSong, index?: number) => void;
  style?: StyleProp<ViewStyle>;
}

/** 单条均衡器竖条 */
function EqBar({delay, active}: {delay: number; active: boolean}): React.ReactElement {
  const height = useSharedValue(5);
  useEffect(() => {
    height.value = active
      ? withDelay(delay, withRepeat(withTiming(14, {duration: 450}), -1, true))
      : withTiming(5, {duration: 200});
  }, [active, delay, height]);
  const barStyle = useAnimatedStyle(() => ({height: height.value}));
  return (
    <Animated.View
      style={[eqStyles.bar, barStyle, {backgroundColor: colors.brand}]}
    />
  );
}

/** 播放中的三段均衡器（还原 .eq i 动画） */
function EqBars({active = true}: {active?: boolean}): React.ReactElement {
  return (
    <View style={eqStyles.wrap}>
      <EqBar delay={0} active={active} />
      <EqBar delay={180} active={active} />
      <EqBar delay={360} active={active} />
    </View>
  );
}

const eqStyles = StyleSheet.create({
  wrap: {
    height: 14,
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 2,
    justifyContent: 'center',
  },
  bar: {
    width: 3,
    borderRadius: 2,
  },
});

export function TrackRow({
  song,
  index,
  playing = false,
  isAudible,
  onPress,
  onAdd,
  onDownload,
  style,
}: TrackRowProps): React.ReactElement {
  const audible = isAudible ?? playing;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => onPress?.(song, index)}
      style={({pressed}) => [
        styles.row,
        playing ? styles.rowPlaying : null,
        pressed ? styles.rowPressed : null,
        style,
      ]}
    >
      <View style={styles.indexCol}>
        {playing ? (
          <EqBars active={audible} />
        ) : index != null ? (
          <Text style={styles.indexText}>
            {String(index + 1).padStart(2, '0')}
          </Text>
        ) : null}
      </View>

      <View style={styles.cover}>
        <Cover
          title={song.title}
          seed={song.id}
          kind="MUSIC"
          width="100%"
          height="100%"
          radius={12}
        />
      </View>

      <View style={styles.main}>
        <Text style={styles.title} numberOfLines={1}>
          {song.title}
        </Text>
        <Text style={styles.sub} numberOfLines={1}>
          {`${song.artist}${song.badge ? ` · ${song.badge}` : ''}`}
        </Text>
      </View>

      <View style={styles.side}>
        {song.durationText ? (
          <Text style={styles.dur}>{song.durationText}</Text>
        ) : null}
        {onAdd ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="添加到歌单"
            hitSlop={6}
            onPress={() => onAdd(song, index)}
            style={({pressed}) => [styles.iconBtn, pressed && styles.iconBtnPressed]}
          >
            <Icon name="list" size={17} color={colors.muted2} />
          </Pressable>
        ) : null}
        {onDownload ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="下载"
            hitSlop={6}
            onPress={() => onDownload(song, index)}
            style={({pressed}) => [styles.iconBtn, pressed && styles.iconBtnPressed]}
          >
            <Icon name="download" size={17} color={colors.muted2} />
          </Pressable>
        ) : null}
        <View
          style={[styles.playBtn, playing ? styles.playBtnActive : null]}
          pointerEvents="none"
        >
          <Icon
            name={playing && audible ? 'pause' : 'play'}
            size={17}
            color={playing ? colors.brand : colors.muted}
          />
        </View>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 9,
    paddingHorizontal: 8,
    borderRadius: radius.m,
  },
  rowPlaying: {
    backgroundColor: colors.brandSoft,
  },
  rowPressed: {
    backgroundColor: colors.surface2,
  },
  indexCol: {
    width: 26,
    alignItems: 'center',
    justifyContent: 'center',
    flex: 0,
  },
  indexText: {
    fontFamily: 'JetBrains Mono',
    fontSize: fontSize.f12,
    color: colors.muted2,
    textAlign: 'center',
  },
  cover: {
    width: 48,
    height: 48,
    borderRadius: 12,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface2,
    flex: 0,
  },
  main: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    fontSize: fontSize.f14,
    fontWeight: '700',
    color: colors.ink,
  },
  sub: {
    marginTop: 3,
    fontSize: 11.5,
    color: colors.muted,
  },
  side: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 0,
  },
  dur: {
    fontFamily: 'JetBrains Mono',
    fontSize: 10.5,
    color: colors.muted2,
    marginRight: 2,
  },
  iconBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconBtnPressed: {
    transform: [{scale: 0.86}],
    backgroundColor: colors.brandSoft,
  },
  playBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'transparent',
  },
  playBtnActive: {
    borderColor: 'rgba(201,58,34,0.32)',
    backgroundColor: 'rgba(201,58,34,0.08)',
  },
});

export default TrackRow;
