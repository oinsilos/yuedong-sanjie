/**
 * Sheet —— 底部操作表，还原 main.css .sheet / .action-item / .sheet-cancel（AM-10）。
 * 使用 React Native 内置 Animated（useNativeDriver）驱动遮罩淡入与面板上滑，
 * 退出动画结束后卸载 Modal；自动适配底部安全区。
 *
 * 注：原先使用 Reanimated withSpring(duration) 在真机 Android 13 上出现面板停在
 * 屏幕外（仅剩遮罩）的问题，改用内置 Animated 后稳定可靠。
 */
import React, {useEffect, useRef, useState} from 'react';
import {
  Animated,
  Easing,
  Modal,
  View,
  Text,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {colors, radius, fontSize, motion} from '@/theme';
import {Icon} from './Icon';

export type SheetItemTone =
  | 'brand'
  | 'film'
  | 'book'
  | 'live'
  | 'music'
  | 'danger';

export interface SheetItem {
  id: string;
  name: string;
  sub?: string;
  /** 左侧圆点语义色，默认 brand */
  tone?: SheetItemTone;
  /** 禁用项（置灰不可点） */
  disabled?: boolean;
}

export interface SheetProps {
  visible: boolean;
  title?: string;
  sub?: string;
  items: SheetItem[];
  selectedId?: string;
  onPick?: (item: SheetItem) => void;
  onClose: () => void;
  /** 取消按钮文案，默认「取消」 */
  cancelText?: string;
}

const DOT_COLOR: Record<SheetItemTone, string> = {
  brand: colors.brand,
  film: colors.film,
  book: colors.book,
  live: colors.live,
  music: colors.music,
  danger: colors.danger,
};

export function Sheet({
  visible,
  title = '请选择',
  sub,
  items,
  selectedId,
  onPick,
  onClose,
  cancelText = '取消',
}: SheetProps): React.ReactElement | null {
  const insets = useSafeAreaInsets();
  const {height: winH} = useWindowDimensions();
  const [rendered, setRendered] = useState(visible);

  const anim = useRef(new Animated.Value(visible ? 1 : 0)).current;
  const slideDistance = Math.min(520, winH * 0.7);

  useEffect(() => {
    if (visible) {
      setRendered(true);
      anim.setValue(0);
      const raf = requestAnimationFrame(() => {
        Animated.timing(anim, {
          toValue: 1,
          duration: motion.sheet,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }).start();
      });
      return () => cancelAnimationFrame(raf);
    }
    Animated.timing(anim, {
      toValue: 0,
      duration: 220,
      easing: Easing.in(Easing.ease),
      useNativeDriver: true,
    }).start(({finished}) => {
      if (finished) setRendered(false);
    });
    return undefined;
  }, [visible, anim]);

  if (!rendered) return null;

  const handlePick = (item: SheetItem) => {
    if (item.disabled) return;
    onPick?.(item);
  };

  const maskStyle = {
    opacity: anim.interpolate({
      inputRange: [0, 1],
      outputRange: [0, 0.55],
    }),
  };

  const sheetStyle = {
    transform: [
      {
        translateY: anim.interpolate({
          inputRange: [0, 1],
          outputRange: [slideDistance, 0],
        }),
      },
    ],
  };

  return (
    <Modal
      visible={rendered}
      transparent
      animationType="none"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={styles.root}>
        <Animated.View style={[styles.mask, maskStyle]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭弹层"
            style={StyleSheet.absoluteFill}
            onPress={onClose}
          />
        </Animated.View>

        <Animated.View
          style={[
            styles.sheet,
            {maxHeight: Math.round(winH * 0.82)},
            sheetStyle,
            {paddingBottom: Math.max(10, insets.bottom + 4)},
          ]}
        >
          <View style={styles.grab} />
          <View style={styles.head}>
            <Text style={styles.title} numberOfLines={1}>
              {title}
            </Text>
            {sub ? (
              <Text style={styles.sub} numberOfLines={1}>
                {sub}
              </Text>
            ) : null}
          </View>

          <ScrollView
            style={styles.body}
            contentContainerStyle={styles.bodyContent}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          >
            {items.map(item => {
              const selected = item.id === selectedId;
              const dotColor = DOT_COLOR[item.tone ?? 'brand'];
              return (
                <Pressable
                  key={item.id}
                  accessibilityRole="button"
                  accessibilityState={{selected, disabled: item.disabled}}
                  disabled={item.disabled}
                  onPress={() => handlePick(item)}
                  style={({pressed}) => [
                    styles.actionItem,
                    pressed && !item.disabled ? styles.actionPressed : null,
                    item.disabled ? styles.actionDisabled : null,
                  ]}
                >
                  <View style={[styles.dot, {backgroundColor: dotColor}]} />
                  <View style={styles.actionTextWrap}>
                    <Text style={styles.actionName} numberOfLines={1}>
                      {item.name}
                    </Text>
                    {item.sub ? (
                      <Text style={styles.actionSub} numberOfLines={1}>
                        {item.sub}
                      </Text>
                    ) : null}
                  </View>
                  <View style={styles.checkWrap}>
                    {selected ? (
                      <Icon name="check" size={19} color={colors.brand} />
                    ) : null}
                  </View>
                </Pressable>
              );
            })}
          </ScrollView>

          <Pressable
            accessibilityRole="button"
            onPress={onClose}
            style={({pressed}) => [
              styles.cancel,
              pressed ? styles.cancelPressed : null,
            ]}
          >
            <Text style={styles.cancelText}>{cancelText}</Text>
          </Pressable>
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  mask: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#000000',
  },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.l,
    borderTopRightRadius: radius.l,
    borderTopWidth: 1,
    borderColor: colors.line,
    flexShrink: 0,
    overflow: 'hidden',
  },
  grab: {
    width: 40,
    height: 4.5,
    borderRadius: 3,
    backgroundColor: '#D3D9E1',
    alignSelf: 'center',
    marginTop: 10,
    marginBottom: 4,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: 20,
    paddingTop: 8,
    paddingBottom: 12,
  },
  title: {
    fontSize: fontSize.f16,
    fontWeight: '900',
    color: colors.ink,
    flexShrink: 1,
  },
  sub: {
    fontSize: fontSize.f11,
    color: colors.muted,
    fontFamily: 'JetBrains Mono',
    flexShrink: 1,
  },
  body: {
    flexGrow: 0,
    flexShrink: 1,
  },
  bodyContent: {
    paddingHorizontal: 14,
    paddingBottom: 16,
  },
  actionItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 15,
    paddingHorizontal: 12,
    borderRadius: 14,
  },
  actionPressed: {
    backgroundColor: colors.surface2,
  },
  actionDisabled: {
    opacity: 0.4,
  },
  dot: {
    width: 9,
    height: 9,
    borderRadius: 5,
    flex: 0,
  },
  actionTextWrap: {
    flex: 1,
    minWidth: 0,
  },
  actionName: {
    fontSize: fontSize.f14,
    fontWeight: '700',
    color: colors.ink,
  },
  actionSub: {
    marginTop: 2,
    fontSize: fontSize.f11,
    color: colors.muted,
    fontFamily: 'JetBrains Mono',
  },
  checkWrap: {
    marginLeft: 'auto',
    width: 22,
    alignItems: 'flex-end',
  },
  cancel: {
    marginHorizontal: 14,
    marginTop: 8,
    height: 48,
    borderRadius: 15,
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderColor: colors.line,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelPressed: {
    backgroundColor: colors.surface3,
  },
  cancelText: {
    fontSize: 14.5,
    fontWeight: '800',
    color: colors.ink2,
  },
});

export default Sheet;
