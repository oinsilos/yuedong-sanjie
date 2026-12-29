/**
 * Empty —— 空状态（下载中心空列表 / 无搜索结果等），还原 .dl-empty。
 */
import React from 'react';
import {View, Text, StyleSheet} from 'react-native';
import type {StyleProp, ViewStyle} from 'react-native';
import {colors, fontSize} from '@/theme';
import {Icon} from './Icon';
import type {IconName} from './Icon';
import {YButton} from './YButton';

export interface EmptyProps {
  icon?: IconName;
  title?: string;
  description?: string;
  actionText?: string;
  onAction?: () => void;
  style?: StyleProp<ViewStyle>;
}

export function Empty({
  icon = 'download',
  title = '暂无内容',
  description,
  actionText,
  onAction,
  style,
}: EmptyProps): React.ReactElement {
  return (
    <View style={[styles.wrap, style]}>
      <View style={styles.iconWrap}>
        <Icon name={icon} size={46} color={colors.muted2} />
      </View>
      <Text style={styles.title}>{title}</Text>
      {description ? <Text style={styles.desc}>{description}</Text> : null}
      {actionText ? (
        <YButton
          title={actionText}
          size="sm"
          variant="ghost"
          onPress={onAction}
          style={styles.action}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 54,
    paddingHorizontal: 20,
  },
  iconWrap: {
    opacity: 0.55,
    marginBottom: 14,
  },
  title: {
    fontSize: fontSize.f14,
    fontWeight: '700',
    color: colors.muted,
    marginBottom: 6,
    textAlign: 'center',
  },
  desc: {
    fontSize: fontSize.f12,
    lineHeight: 20,
    color: colors.muted2,
    textAlign: 'center',
  },
  action: {
    marginTop: 16,
  },
});

export default Empty;
