/**
 * AboutScreen —— 关于悦动三界（路由 About）
 *
 * 信息架构（我的页精简后，低频管理能力收拢到本页）：
 * 1. 品牌区：图标 / 名称 / 真实版本号；
 * 2. 卡一「源服务器」：清单地址编辑、拉取 / 同步、同步状态
 *    （逻辑迁移自原 MeScreen，错误只展示友好中文，原始错误进日志）；
 * 3. 卡二「软件更新」：手动检查入口，实际 Sheet 由全局 UpdateHost 承载，
 *    启动时 UpdateHost 会自动静默检测一次；
 * 4. 卡三「每日巡检」：立即巡检 + 上次结论 + 结果 Sheet（技术明细可折叠）。
 */
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  View,
  Text,
  TextInput,
  ScrollView,
  Pressable,
  StyleSheet,
} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useNavigation} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {colors, radius, fontSize, fontFamily, shadow} from '@/theme';
import type {RootStackParamList} from '@/types';
import {Icon, Sheet, showToast} from '@/components';
import type {IconName, SheetItem} from '@/components';
import {CircleButton} from './widgets';
import {
  DEFAULT_MANIFEST_URL,
  fetchManifest,
  getServerConfig,
  getSyncState,
  isPlaceholderManifestUrl,
  normalizeManifestUrl,
  setManifestUrl,
  subscribeSyncState,
} from '@/services/remoteSources';
import type {SyncState} from '@/services/remoteSources';
import {hydrateVodSources, resetVodSourcesToEmbedded} from '@/services/vodApi';
import {
  formatInspectionTime,
  loadLastInspection,
  runInspection,
} from '@/services/inspection';
import type {InspectionReport} from '@/services/inspection';
import {APP_VERSION_CODE, APP_VERSION_NAME} from '@/services/update';
import {requestManualUpdateCheck} from '@/components/UpdateHost';

type RootNav = NativeStackNavigationProp<RootStackParamList>;

/** 时间格式化为 HH:MM（同步 / 巡检状态展示） */
function formatClock(at?: number): string {
  const d = new Date(at ?? Date.now());
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

/** 品牌三色圆点 Logo（与首页 BrandMark 同源视觉） */
function BrandMark(): React.ReactElement {
  return (
    <View style={styles.brandMark}>
      <View style={[styles.brandDot, styles.brandDotOrange]} />
      <View style={[styles.brandDot, styles.brandDotGreen]} />
      <View style={[styles.brandDot, styles.brandDotPurple]} />
    </View>
  );
}

interface AboutRowProps {
  icon: IconName;
  iconColor: string;
  iconBg: string;
  title: string;
  sub?: string;
  right?: React.ReactNode;
  onPress?: () => void;
  last?: boolean;
}

/** 卡内功能行（图标软底 + 标题 / 副文 + 右侧槽位 / 箭头） */
function AboutRow({
  icon,
  iconColor,
  iconBg,
  title,
  sub,
  right,
  onPress,
  last = false,
}: AboutRowProps): React.ReactElement {
  const content = (
    <View style={[styles.row, last && styles.rowLast]}>
      <View style={[styles.rowIcon, {backgroundColor: iconBg}]}>
        <Icon name={icon} size={19} color={iconColor} />
      </View>
      <View style={styles.rowText}>
        <Text style={styles.rowTitle} numberOfLines={1}>
          {title}
        </Text>
        {sub ? (
          <Text style={styles.rowSub} numberOfLines={2}>
            {sub}
          </Text>
        ) : null}
      </View>
      {right ? <View style={styles.rowRight}>{right}</View> : null}
      {onPress ? (
        <Icon name="chevronRight" size={17} color={colors.muted2} />
      ) : null}
    </View>
  );
  if (!onPress) return content;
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

export default function AboutScreen(): React.ReactElement {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<RootNav>();

  /* ---------------- 源服务器状态 ---------------- */
  const [urlInput, setUrlInput] = useState<string>(DEFAULT_MANIFEST_URL);
  const [syncState, setSyncState] = useState<SyncState>(() => getSyncState());
  const [syncing, setSyncing] = useState(false);
  /** 本次停留期间手动同步是否失败（只展示友好文案，原始错误进日志） */
  const [syncError, setSyncError] = useState(false);
  const urlTouchedRef = useRef(false);

  /* ---------------- 每日巡检状态 ---------------- */
  const [inspection, setInspection] = useState<InspectionReport | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [inspectSheetVisible, setInspectSheetVisible] = useState(false);
  const [inspectDetailOpen, setInspectDetailOpen] = useState(false);

  // 进入页面读取上次巡检结果（AsyncStorage）
  useEffect(() => {
    let alive = true;
    loadLastInspection()
      .then(report => {
        if (alive) setInspection(report);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  // 读取已保存的服务器地址 + 订阅远程同步状态
  useEffect(() => {
    let alive = true;
    const unsubscribe = subscribeSyncState(next => {
      if (alive) setSyncState(next);
    });
    getServerConfig()
      .then(config => {
        if (!alive) return;
        if (!urlTouchedRef.current) setUrlInput(config.manifestUrl);
        setSyncState(getSyncState());
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);

  /* ---------------- 源服务器：拉取 / 同步清单（迁移自 MeScreen） ---------------- */
  const handleSync = useCallback(async (): Promise<void> => {
    if (syncing) return;
    const raw = urlInput.trim();
    if (!raw) {
      showToast('请输入服务器清单地址', 'danger');
      return;
    }
    if (!/^https?:\/\//i.test(raw)) {
      showToast('服务器地址需以 http(s):// 开头', 'danger');
      return;
    }
    setSyncing(true);
    setSyncError(false);
    try {
      const prev = await getServerConfig();
      const next = normalizeManifestUrl(raw);
      const urlChanged = next !== prev.manifestUrl;
      if (urlChanged) {
        await setManifestUrl(next);
        setUrlInput(next);
      }
      const manifest = await fetchManifest({force: true});
      if (manifest) {
        const counts = getSyncState().counts;
        await hydrateVodSources({force: true});
        if (counts) {
          showToast(
            `清单已同步：影视 ${counts.vod} · 直播 ${counts.live} · 书源 ${
              counts.bookExtended || counts.bookRecommended
            } · 插件 ${counts.musicPlugins}`,
          );
        } else {
          showToast('清单已同步');
        }
      } else {
        const st = getSyncState();
        if (urlChanged) resetVodSourcesToEmbedded();
        setSyncError(true);
        console.warn('清单同步失败：', st.message);
      }
      setSyncState(getSyncState());
    } catch (err) {
      setSyncError(true);
      console.warn('清单同步异常：', err);
      showToast('同步失败，请检查网络或地址', 'danger');
    } finally {
      setSyncing(false);
    }
  }, [syncing, urlInput]);

  /* ---------------- 每日巡检（迁移自 MeScreen） ---------------- */
  const handleInspect = useCallback(async () => {
    if (inspecting || syncing) return;
    setInspecting(true);
    try {
      const report = await runInspection();
      setInspection(report);
      setInspectDetailOpen(false);
      setInspectSheetVisible(true);
      const failed = report.items.filter(item => !item.ok).length;
      showToast(
        report.ok ? '巡检完成，全部通过' : `巡检完成，${failed} 项异常`,
        report.ok ? 'live' : 'danger',
      );
    } catch (err) {
      console.warn('每日巡检失败：', err);
      showToast('巡检失败，请稍后重试', 'danger');
    } finally {
      setInspecting(false);
    }
  }, [inspecting, syncing]);

  /** 巡检行：已有报告先查看结论，从未巡检时直接执行 */
  const handleInspectRowPress = useCallback(() => {
    if (inspecting) return;
    if (inspection) {
      setInspectDetailOpen(false);
      setInspectSheetVisible(true);
    } else {
      handleInspect();
    }
  }, [inspecting, inspection, handleInspect]);

  const handleInspectSheetPick = useCallback(
    (item: SheetItem) => {
      if (item.id === 'inspect-detail-toggle') {
        setInspectDetailOpen(v => !v);
        return;
      }
      setInspectSheetVisible(false);
      if (item.id === 'inspect-rerun') handleInspect();
    },
    [handleInspect],
  );

  /* ---------------- 展示态文案 ---------------- */
  const inputPlaceholder = isPlaceholderManifestUrl(urlInput);

  let serverStateText = '未同步';
  let serverStateColor: string = colors.muted2;
  if (syncing) {
    serverStateText = '正在同步清单…';
    serverStateColor = colors.warn;
  } else if (syncError || syncState.status === 'error') {
    // 原始 message（HTTP 状态码 / Network request failed 等）不直接上屏
    serverStateText = '同步失败，请检查网络或地址';
    serverStateColor = colors.danger;
  } else if (syncState.status === 'ok') {
    serverStateText = `已更新 ${formatClock(syncState.at)}`;
    serverStateColor = colors.muted;
  } else if (inputPlaceholder) {
    serverStateText = '尚未配置服务器地址';
    serverStateColor = colors.muted2;
  }

  const inspectFailedCount = inspection
    ? inspection.items.filter(item => !item.ok).length
    : 0;
  let inspectRightText = '未巡检';
  let inspectRightColor: string = colors.muted2;
  if (inspecting) {
    inspectRightText = '巡检中…';
    inspectRightColor = colors.warn;
  } else if (inspection) {
    inspectRightText = inspection.ok
      ? `上次通过 ${formatClock(inspection.at)}`
      : `上次异常 ${formatClock(inspection.at)}`;
    inspectRightColor = inspection.ok ? colors.muted : colors.danger;
  }

  const inspectItems: SheetItem[] = inspection
    ? inspection.items.map(item => ({
        id: item.key,
        name: item.label,
        sub: `${item.detail} · ${item.elapsedMs}ms`,
        tone: item.ok ? ('live' as const) : ('danger' as const),
      }))
    : [];
  const inspectSheetItems: SheetItem[] = [];
  if (inspection) {
    inspectSheetItems.push({
      id: 'inspect-conclusion',
      name: inspection.ok
        ? '本次巡检全部通过'
        : `本次巡检有 ${inspectFailedCount} 项异常`,
      sub: formatInspectionTime(inspection.at),
      tone: inspection.ok ? 'live' : 'danger',
    });
    inspectSheetItems.push({
      id: 'inspect-detail-toggle',
      name: inspectDetailOpen ? '收起技术详情' : '查看技术详情',
      tone: 'music',
    });
    if (inspectDetailOpen) inspectSheetItems.push(...inspectItems);
    inspectSheetItems.push({
      id: 'inspect-rerun',
      name: '重新巡检',
      tone: 'brand',
    });
  }

  return (
    <View style={styles.root}>
      {/* 顶部导航栏：返回 + 标题 */}
      <View style={[styles.header, {paddingTop: insets.top + 6}]}>
        <CircleButton
          icon="back"
          accessibilityLabel="返回"
          onPress={() => navigation.goBack()}
        />
        <Text style={styles.headerTitle}>关于悦动三界</Text>
        <View style={styles.headerRightPlaceholder} />
      </View>

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[
          styles.content,
          {paddingBottom: 28 + insets.bottom},
        ]}
      >
        {/* ---------------- 品牌区 ---------------- */}
        <View style={styles.brandCard}>
          <BrandMark />
          <View style={styles.brandText}>
            <Text style={styles.brandName}>悦动三界</Text>
            <Text style={styles.brandVersion} numberOfLines={1}>
              {`版本 v${APP_VERSION_NAME}（${APP_VERSION_CODE}）`}
            </Text>
          </View>
        </View>

        {/* ---------------- 卡一：源服务器 ---------------- */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>源服务器</Text>
          <Text style={styles.cardHint}>
            配置影视、直播、书斋与音源插件的统一清单地址，拉取后立即同步。
          </Text>
          <View style={styles.urlBox}>
            <Icon name="server" size={16} color={colors.muted2} />
            <TextInput
              value={urlInput}
              onChangeText={text => {
                urlTouchedRef.current = true;
                setUrlInput(text);
              }}
              onFocus={() => {
                urlTouchedRef.current = true;
              }}
              placeholder={DEFAULT_MANIFEST_URL}
              placeholderTextColor={colors.muted2}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              returnKeyType="go"
              editable={!syncing}
              onSubmitEditing={() => {
                handleSync();
              }}
              style={styles.urlInput}
            />
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="拉取并同步服务器清单"
            disabled={syncing}
            onPress={() => {
              handleSync();
            }}
            style={({pressed}) => [
              styles.syncButton,
              syncing && styles.syncButtonDisabled,
              pressed && !syncing && styles.syncButtonPressed,
            ]}
          >
            <Icon
              name={syncing ? 'clock' : 'check'}
              size={16}
              color={syncing ? colors.muted : colors.white}
            />
            <Text
              style={[
                styles.syncButtonText,
                syncing && styles.syncButtonTextDisabled,
              ]}
            >
              {syncing ? '正在同步…' : '拉取 / 同步清单'}
            </Text>
          </Pressable>
          <View style={styles.statusRow}>
            <View
              style={[styles.statusDot, {backgroundColor: serverStateColor}]}
            />
            <Text
              style={[styles.statusText, {color: serverStateColor}]}
              numberOfLines={2}
            >
              {serverStateText}
            </Text>
          </View>
        </View>

        {/* ---------------- 卡二：软件更新 ---------------- */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>软件更新</Text>
          <AboutRow
            icon="download"
            iconColor={colors.brand}
            iconBg={colors.brandSoft}
            title="检查更新"
            sub="启动时会自动检测一次新版本，有新版本才会提醒。"
            right={
              <Text style={styles.rowVersion} numberOfLines={1}>
                {`v${APP_VERSION_NAME}`}
              </Text>
            }
            onPress={() => requestManualUpdateCheck()}
            last
          />
        </View>

        {/* ---------------- 卡三：每日巡检 ---------------- */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>每日巡检</Text>
          <AboutRow
            icon="check"
            iconColor={colors.music}
            iconBg={colors.musicSoft}
            title="立即巡检"
            sub="检测源清单、影视、直播、书源与音源插件的可用状态。"
            right={
              <Text
                style={[styles.rowStateText, {color: inspectRightColor}]}
                numberOfLines={1}
              >
                {inspectRightText}
              </Text>
            }
            onPress={handleInspectRowPress}
            last
          />
        </View>

        {/* ---------------- 底部安静简介 ---------------- */}
        <Text style={styles.footerText}>
          影视 · 音乐 · 书斋 · 直播 聚合播放器
        </Text>
      </ScrollView>

      {/* ---------------- 巡检结果 Sheet（结论优先，明细折叠） ---------------- */}
      <Sheet
        visible={inspectSheetVisible}
        title={
          inspection
            ? inspection.ok
              ? '巡检通过'
              : '巡检发现异常'
            : '每日巡检'
        }
        items={inspectSheetItems}
        onClose={() => setInspectSheetVisible(false)}
        onPick={handleInspectSheetPick}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.bg,
  },

  /* 顶部导航栏 */
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingBottom: 10,
  },
  headerTitle: {
    flex: 1,
    fontSize: fontSize.f21,
    fontWeight: '900',
    color: colors.ink,
  },
  headerRightPlaceholder: {
    width: 40,
    height: 40,
    flex: 0,
  },

  content: {
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 40,
  },

  /* 品牌区白卡 */
  brandCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    backgroundColor: colors.surface,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: colors.lineSoft,
    padding: 18,
    marginBottom: 14,
    ...shadow.card,
  },
  brandMark: {
    width: 58,
    height: 58,
    borderRadius: 18,
    backgroundColor: colors.ink,
    flex: 0,
  },
  brandDot: {
    position: 'absolute',
    borderRadius: 999,
  },
  brandDotOrange: {
    width: 14,
    height: 14,
    top: 13,
    left: 13,
    backgroundColor: colors.film,
  },
  brandDotGreen: {
    width: 19,
    height: 19,
    top: 10,
    right: 10,
    backgroundColor: colors.music,
  },
  brandDotPurple: {
    width: 10,
    height: 10,
    bottom: 10,
    left: 24,
    backgroundColor: colors.book,
  },
  brandText: {
    flex: 1,
    minWidth: 0,
    gap: 5,
  },
  brandName: {
    fontSize: fontSize.f21,
    fontWeight: '900',
    color: colors.ink,
    letterSpacing: 0.5,
  },
  brandVersion: {
    fontSize: fontSize.f12,
    fontWeight: '700',
    color: colors.muted,
  },

  /* 统一分组卡片 */
  card: {
    backgroundColor: colors.surface,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: colors.lineSoft,
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 8,
    marginBottom: 14,
    ...shadow.card,
  },
  cardTitle: {
    marginHorizontal: 2,
    marginBottom: 6,
    fontSize: fontSize.f13,
    fontWeight: '800',
    letterSpacing: 0.5,
    color: colors.muted,
  },
  cardHint: {
    marginHorizontal: 2,
    marginBottom: 10,
    fontSize: fontSize.f12,
    lineHeight: 18,
    color: colors.muted2,
  },

  /* 源地址输入 */
  urlBox: {
    minHeight: 46,
    borderRadius: radius.s + 2,
    backgroundColor: colors.surface2,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
  },
  urlInput: {
    flex: 1,
    minWidth: 0,
    fontSize: fontSize.f12,
    color: colors.ink2,
    fontFamily: fontFamily.mono,
    paddingVertical: 0,
  },
  syncButton: {
    marginTop: 12,
    height: 46,
    borderRadius: radius.s + 2,
    backgroundColor: colors.brand,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  syncButtonPressed: {
    opacity: 0.88,
  },
  syncButtonDisabled: {
    backgroundColor: colors.surface3,
  },
  syncButtonText: {
    fontSize: fontSize.f14,
    fontWeight: '900',
    color: colors.white,
  },
  syncButtonTextDisabled: {
    color: colors.muted,
    fontWeight: '800',
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 2,
    paddingTop: 10,
    paddingBottom: 4,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    flex: 0,
  },
  statusText: {
    flex: 1,
    minWidth: 0,
    fontSize: fontSize.f12,
    fontWeight: '700',
  },

  /* 卡内行列表 */
  rowPressed: {
    opacity: 0.7,
    backgroundColor: colors.surface2,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: colors.lineSoft,
  },
  rowLast: {
    borderBottomWidth: 0,
  },
  rowIcon: {
    width: 40,
    height: 40,
    borderRadius: radius.s + 2,
    alignItems: 'center',
    justifyContent: 'center',
    flex: 0,
  },
  rowText: {
    flex: 1,
    minWidth: 0,
  },
  rowTitle: {
    fontSize: fontSize.f15,
    fontWeight: '800',
    color: colors.ink,
  },
  rowSub: {
    marginTop: 3,
    fontSize: fontSize.f11,
    lineHeight: 16,
    color: colors.muted,
  },
  rowRight: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 8,
    flexShrink: 1,
  },
  rowStateText: {
    flexShrink: 1,
    fontSize: fontSize.f12,
    fontWeight: '700',
    color: colors.muted,
    textAlign: 'right',
  },
  rowVersion: {
    flexShrink: 1,
    fontSize: fontSize.f12,
    fontWeight: '800',
    color: colors.muted,
  },

  /* 底部简介 */
  footerText: {
    marginTop: 10,
    textAlign: 'center',
    fontSize: fontSize.f11,
    color: colors.muted2,
    letterSpacing: 0.4,
  },
});
