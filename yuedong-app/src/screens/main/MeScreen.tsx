/**
 * MeScreen —— 主 Tab「我的」（精简版）
 *
 * 信息架构调整：
 * - 歌单已移至「听音」页；下载中心 / 播放阅读历史已集中到首页；
 * - 源服务器 / 软件更新 / 每日巡检已移至「关于悦动三界」二级页
 *   （软件更新由全局 UpdateHost 在启动后自动检测）；
 * - 本页只保留用户头部 + 一张「通用」卡（下载设置、关于悦动三界）。
 */
import React from 'react';
import {View, Text, ScrollView, Pressable, StyleSheet} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useNavigation} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {colors, radius, fontSize, shadow} from '@/theme';
import type {RootStackParamList} from '@/types';
import {Avatar, Icon} from '@/components';
import type {IconName} from '@/components';
import {APP_VERSION_NAME} from '@/services/update';

type RootNav = NativeStackNavigationProp<RootStackParamList>;

interface MeRowProps {
  icon: IconName;
  iconColor: string;
  iconBg: string;
  title: string;
  sub?: string;
  right?: React.ReactNode;
  onPress?: () => void;
  last?: boolean;
}

/** 通用卡行（图标软底 + 标题 / 副文 + 右侧槽位 + 箭头） */
function MeRow({
  icon,
  iconColor,
  iconBg,
  title,
  sub,
  right,
  onPress,
  last = false,
}: MeRowProps): React.ReactElement {
  const content = (
    <View style={[styles.meRow, last && styles.meRowLast]}>
      <View style={[styles.meRowIcon, {backgroundColor: iconBg}]}>
        <Icon name={icon} size={19} color={iconColor} />
      </View>
      <View style={styles.meRowText}>
        <Text style={styles.meRowTitle} numberOfLines={1}>
          {title}
        </Text>
        {sub ? (
          <Text style={styles.meRowSub} numberOfLines={1}>
            {sub}
          </Text>
        ) : null}
      </View>
      {right ? <View style={styles.meRowRight}>{right}</View> : null}
      <Icon name="chevronRight" size={17} color={colors.muted2} />
    </View>
  );

  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({pressed}) => pressed && styles.rowPressed}
    >
      {content}
    </Pressable>
  );
}

export default function MeScreen(): React.ReactElement {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<RootNav>();

  return (
    <View style={styles.root}>
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[
          styles.content,
          {paddingTop: insets.top + 12},
        ]}
      >
        {/* ---------------- 顶部用户区：头像 + 名称 ---------------- */}
        <View style={styles.profile}>
          <Avatar size={56} char="悦" radius={18} />
          <Text style={styles.profileName}>悦动用户</Text>
        </View>

        {/* ---------------- 通用设置卡 ---------------- */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>通用</Text>

          <MeRow
            icon="sliders"
            iconColor={colors.brand}
            iconBg={colors.brandSoft}
            title="下载设置"
            sub="缓存清晰度、仅 Wi-Fi 下载与命名方式"
            onPress={() => navigation.navigate('Downloads', {tab: 'set'})}
          />
          <MeRow
            icon="spark"
            iconColor={colors.ink2}
            iconBg={colors.surface2}
            title="关于悦动三界"
            right={
              <Text style={styles.versionText} numberOfLines={1}>
                {`v${APP_VERSION_NAME}`}
              </Text>
            }
            onPress={() => navigation.navigate('About')}
            last
          />
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  content: {
    paddingHorizontal: 16,
    paddingBottom: 120,
  },

  /* 顶部用户区 */
  profile: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    marginTop: 4,
    marginBottom: 16,
    paddingHorizontal: 2,
  },
  profileName: {
    flex: 1,
    minWidth: 0,
    fontSize: fontSize.f21,
    fontWeight: '900',
    color: colors.ink,
  },

  /* 统一分组卡片：白底 / 20 圆角 / 16 内边距 / 卡间距 14 */
  card: {
    backgroundColor: colors.surface,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: colors.lineSoft,
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 6,
    marginBottom: 14,
    ...shadow.card,
  },
  cardTitle: {
    marginHorizontal: 2,
    marginBottom: 4,
    fontSize: fontSize.f13,
    fontWeight: '800',
    letterSpacing: 0.5,
    color: colors.muted,
  },

  /* 分组卡内行列表 */
  rowPressed: {
    opacity: 0.7,
    backgroundColor: colors.surface2,
  },
  meRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: colors.lineSoft,
  },
  meRowLast: {
    borderBottomWidth: 0,
  },
  meRowIcon: {
    width: 40,
    height: 40,
    borderRadius: radius.s + 2,
    alignItems: 'center',
    justifyContent: 'center',
    flex: 0,
  },
  meRowText: {
    flex: 1,
    minWidth: 0,
  },
  meRowTitle: {
    fontSize: fontSize.f15,
    fontWeight: '800',
    color: colors.ink,
  },
  meRowSub: {
    marginTop: 3,
    fontSize: fontSize.f11,
    color: colors.muted,
  },
  meRowRight: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 8,
    flexShrink: 1,
  },
  versionText: {
    flexShrink: 1,
    fontSize: fontSize.f12,
    fontWeight: '700',
    color: colors.muted,
  },
});
