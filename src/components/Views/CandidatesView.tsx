import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { FileSearch, Box, Trash2, Edit3, Layers, Copy, Brain, Inbox, Clock, Code2, CheckCircle2, BarChart3, ArrowUpDown, Rocket, Loader2, Globe, RefreshCw, RotateCcw, ClipboardCheck, Filter, FileCode2 } from 'lucide-react';
import { useDrawerWide } from '../../hooks/useDrawerWide';
import { ProjectData, KnowledgeEntry, Recipe } from '../../types';
import api, {
  stagingReviewStatusOf,
  stagingReviewSubjectFromEntry,
  stagingReviewSubjectFromQueueItem,
  stagingReviewVerdictOf,
} from '../../api';
import type { StagingReviewQueueItem, StagingReviewSubject, StagingReviewVerdict } from '../../api';
import StagingReviewPanel, { StagingReviewStatusBadge } from './StagingReviewPanel';
import { notify } from '../../utils/notification';
import { categoryConfigs } from '../../constants';
import CodeBlock from '../Shared/LazyCodeBlock';
import { normalizeCode } from '../../utils/code';

import Pagination from '../Shared/Pagination';
import { ICON_SIZES } from '../../constants/icons';
import PageOverlay from '../Shared/PageOverlay';
import DrawerMeta from '../Shared/DrawerMeta';
import type { BadgeItem, MetaItem } from '../Shared/DrawerMeta';
import DrawerContent from '../Shared/DrawerContent';
import { useI18n } from '../../i18n';
import { getErrorMessage } from '../../utils/error';
import { formatSourceLabel, getSourceLabelInfo } from '../../utils/SourceLabels';
import Select from '../ui/Select';
import { Button } from '../ui/Button';
import { Drawer } from '../Layout/Drawer';

const SILENT_LABEL_KEYS: Record<string, string> = { _watch: 'silentLabels.watch', _draft: 'silentLabels.draft', _cli: 'silentLabels.cli', _pending: 'silentLabels.pending', _recipe: 'silentLabels.recipe' };

/** dimension key → i18n locale key mapping */
const DIM_I18N_KEYS: Record<string, string> = {
  // 新统一维度
  'architecture': 'generate.dimLabels.architecture',
  'coding-standards': 'generate.dimLabels.codingStandards',
  'design-patterns': 'generate.dimLabels.designPatterns',
  'error-resilience': 'generate.dimLabels.errorResilience',
  'concurrency-async': 'generate.dimLabels.concurrencyAsync',
  'data-event-flow': 'generate.dimLabels.dataEventFlow',
  'networking-api': 'generate.dimLabels.networkingApi',
  'ui-interaction': 'generate.dimLabels.uiInteraction',
  'testing-quality': 'generate.dimLabels.testingQuality',
  'security-auth': 'generate.dimLabels.securityAuth',
  'performance-optimization': 'generate.dimLabels.performanceOptimization',
  'observability-logging': 'generate.dimLabels.observabilityLogging',
  'agent-guidelines': 'generate.dimLabels.agentGuidelines',
  'swift-objc-idiom': 'generate.dimLabels.swiftObjcIdiom',
  'ts-js-module': 'generate.dimLabels.tsJsModule',
  'python-structure': 'generate.dimLabels.pythonStructure',
  'jvm-annotation': 'generate.dimLabels.jvmAnnotation',
  'go-module': 'generate.dimLabels.goModule',
  'rust-ownership': 'generate.dimLabels.rustOwnership',
  'csharp-dotnet': 'generate.dimLabels.csharpDotnet',
  'react-patterns': 'generate.dimLabels.reactPatterns',
  'vue-patterns': 'generate.dimLabels.vuePatterns',
  'spring-patterns': 'generate.dimLabels.springPatterns',
  'swiftui-patterns': 'generate.dimLabels.swiftuiPatterns',
  'django-fastapi': 'generate.dimLabels.djangoFastapi',
  'bootstrap': 'generate.dimLabels.bootstrap',
};

const DIMENSION_ALIASES: Record<string, string> = {
  architecture: 'architecture',
  'architecture & design': 'architecture',
  'architecture patterns': 'architecture',
};

function normalizeDimensionKey(raw?: string | null): string {
  if (!raw) return '';
  const normalized = raw.trim().toLowerCase();
  if (!normalized) return '';
  const dimensionKey = DIMENSION_ALIASES[normalized] || normalized;
  return DIM_I18N_KEYS[dimensionKey] ? dimensionKey : '';
}

function dimensionLabel(raw: string | undefined, t: (key: string) => string): string {
  const key = normalizeDimensionKey(raw);
  return key ? t(DIM_I18N_KEYS[key]) : raw || 'general';
}

function candidateDimensionKey(cand: KnowledgeEntry): string {
  return (
    normalizeDimensionKey(cand.dimensionId) ||
    normalizeDimensionKey(cand.topicHint) ||
    normalizeDimensionKey(cand.category)
  );
}

function candidateCategoryLabel(cand: KnowledgeEntry, t: (key: string) => string): string {
  const dimensionKey = candidateDimensionKey(cand);
  return dimensionKey ? dimensionLabel(dimensionKey, t) : cand.category || 'general';
}

interface CandidatesViewProps {
  data: ProjectData | null;
  isShellTarget: (name: string) => boolean;
  isSilentTarget?: (name: string) => boolean;
  isPendingTarget?: (name: string) => boolean;
  handleDeleteCandidate: (targetName: string, candidateId: string) => void | Promise<void>;
  handleDeleteAllInTarget: (targetName: string) => void;
  onAuditCandidate: (cand: KnowledgeEntry, targetName: string) => void;
  onAuditAllInTarget: (items: KnowledgeEntry[], targetName: string) => void;
  onEditRecipe?: (recipe: Recipe) => void;
  onColdStart?: () => void;
  onRescan?: () => void;
  isScanning?: boolean;
  /** bootstrap 任务是否正在进行（隐藏冷启动按钮和空状态） */
  isBootstrapping?: boolean;
  onRefresh?: () => void;
}

/* ── 工具函数 ── */

function sortTargetNames(
  entries: [string, { targetName: string; scanTime: number; items: KnowledgeEntry[] }][],
  isShellTarget: (name: string) => boolean,
  isSilentTarget: (name: string) => boolean,
  isPendingTarget: (name: string) => boolean
): [string, { targetName: string; scanTime: number; items: KnowledgeEntry[] }][] {
  return [...entries].sort(([nameA], [nameB]) => {
    const aPending = isPendingTarget(nameA);
    const bPending = isPendingTarget(nameB);
    if (aPending && !bPending) return 1;
    if (!aPending && bPending) return -1;
    const aSilent = isSilentTarget(nameA);
    const bSilent = isSilentTarget(nameB);
    if (aSilent && !bSilent) return -1;
    if (!aSilent && bSilent) return 1;
    const aShell = isShellTarget(nameA);
    const bShell = isShellTarget(nameB);
    if (aShell && !bShell) return 1;
    if (!aShell && bShell) return -1;
    return nameA.localeCompare(nameB);
  });
}

/** 安全格式化日期 — 避免 1970 问题 */
function formatDate(raw: string | number | undefined, t: (key: string, params?: Record<string, any>) => string): string {
  if (!raw) return '';
  const ts = typeof raw === 'number' ? raw : Number(raw);
  // 如果是秒级时间戳（< 1e12）转为毫秒
  const ms = ts < 1e12 ? ts * 1000 : ts;
  const d = new Date(ms);
  if (isNaN(d.getTime()) || d.getFullYear() < 2000) return '';
  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  if (diffMs < 0) return d.toLocaleDateString();
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return t('candidates.timeJustNow');
  if (diffMin < 60) return t('candidates.timeMinutesAgo', { n: diffMin });
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return t('candidates.timeHoursAgo', { n: diffHour });
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 7) return t('candidates.timeDaysAgo', { n: diffDay });
  return d.toLocaleDateString();
}

/** 代码预览：取前 N 行 */
function codePreview(code: string | undefined, maxLines = 4): string {
  if (!code) return '';
  return normalizeCode(code).split('\n').slice(0, maxLines).join('\n');
}

/** 置信度颜色系统 */
function confidenceColor(c: number | null | undefined): { ring: string; text: string; bg: string; labelKey: string } {
  if (c == null) return { ring: 'stroke-slate-200', text: 'text-[var(--fg-muted)]', bg: 'bg-[var(--bg-subtle)]', labelKey: '' };
  if (c >= 0.8) return { ring: 'stroke-emerald-500', text: 'text-emerald-600 dark:text-emerald-400', bg: 'bg-emerald-500/10', labelKey: 'candidates.confidenceHighLabel' };
  if (c >= 0.6) return { ring: 'stroke-blue-500', text: 'text-blue-600 dark:text-blue-400', bg: 'bg-blue-500/10', labelKey: 'candidates.confidenceMediumLabel' };
  if (c >= 0.4) return { ring: 'stroke-amber-500', text: 'text-amber-600 dark:text-amber-400', bg: 'bg-amber-500/10', labelKey: 'candidates.confidenceMediumLowLabel' };
  return { ring: 'stroke-red-500', text: 'text-red-600 dark:text-red-400', bg: 'bg-red-500/10', labelKey: 'candidates.confidenceLowLabel' };
}

/** 小型 SVG 环形置信度 */
const ConfidenceRing: React.FC<{ value: number | null | undefined; size?: number }> = ({ value, size = 36 }) => {
  const r = (size - 6) / 2;
  const circumference = 2 * Math.PI * r;
  const pct = value != null ? Math.max(0, Math.min(1, value)) : 0;
  const offset = circumference * (1 - pct);
  const { ring, text } = confidenceColor(value);
  return (
    <div className="relative flex items-center justify-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" strokeWidth={3} className="text-[var(--border-default)]" />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={3} strokeLinecap="round"
          className={ring} strokeDasharray={circumference} strokeDashoffset={offset}
          style={{ transition: 'stroke-dashoffset 0.5s ease' }} />
      </svg>
      <span className={`absolute text-[9px] font-bold ${text}`}>
        {value != null ? `${Math.round(value * 100)}` : '—'}
      </span>
    </div>
  );
};

/* ═══════════════════════════════════════════════════════════ */

const CandidatesView: React.FC<CandidatesViewProps> = ({
  data, isShellTarget, isSilentTarget = () => false, isPendingTarget = () => false,
  handleDeleteCandidate, handleDeleteAllInTarget,
  onAuditCandidate, onAuditAllInTarget, onEditRecipe, onColdStart, onRescan, isScanning, isBootstrapping, onRefresh,
}) => {
  const { t } = useI18n();
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const { isWide: drawerWide, toggle: toggleDrawerWide } = useDrawerWide();
  const [targetPages, setTargetPages] = useState<Record<string, { page: number; pageSize: number }>>({});
  const [selectedTarget, setSelectedTarget] = useState<string | null>(null);
  const [filters, setFilters] = useState({
    sort: 'score-desc' as 'score-desc' | 'score-asc' | 'confidence-desc' | 'default',
  });

  /* ── 暂存复核状态 ──
   * - 已记结论的唯一来源是条目自身的 stats.stagingReview；reviewOverrides 只保存本页刚提交成功、
   *   尚未随列表刷新回来的结论，让卡片状态不刷新页面即可更新。列表数据刷新后清空，以服务端为准。
   * - 待复核集合以复核队列接口为准（沿用其最旧优先的顺序）；提交成功后本地把该条目移出队列。
   */
  const [pendingReviewOnly, setPendingReviewOnly] = useState(false);
  const [reviewOverrides, setReviewOverrides] = useState<Record<string, StagingReviewVerdict>>({});
  const [reviewQueue, setReviewQueue] = useState<
    { status: 'loading' } | { status: 'ok'; items: StagingReviewQueueItem[] } | { status: 'error'; message: string }
  >({ status: 'loading' });

  const loadReviewQueue = useCallback(async () => {
    setReviewQueue({ status: 'loading' });
    try {
      const result = await api.getStagingReviewQueue();
      setReviewQueue({ status: 'ok', items: result.queue });
    } catch (err: unknown) {
      console.warn('[stagingReview] review queue load failed', err);
      setReviewQueue({ status: 'error', message: getErrorMessage(err, t('stagingReview.unknownError')) });
    }
  }, [t]);

  useEffect(() => {
    // 候选列表每次刷新（含 409 后的刷新）都重读队列，并丢弃本地覆盖，回到服务端结论。
    setReviewOverrides({});
    void loadReviewQueue();
  }, [data?.candidates, loadReviewQueue]);

  /** 全部候选条目（跨分组）及其所在分组，供“只看待复核”与抽屉查找。 */
  const candidateIndex = useMemo(() => {
    const byId = new Map<string, { entry: KnowledgeEntry; targetName: string }>();
    for (const [targetName, group] of Object.entries(data?.candidates ?? {})) {
      for (const entry of group.items) {
        byId.set(entry.id, { entry, targetName });
      }
    }
    return byId;
  }, [data?.candidates]);

  const stagingCount = useMemo(
    () => [...candidateIndex.values()].filter(({ entry }) => entry.lifecycle === 'staging').length,
    [candidateIndex],
  );

  const reviewVerdictOf = (entry: KnowledgeEntry): StagingReviewVerdict | null =>
    reviewOverrides[entry.id] ?? stagingReviewVerdictOf(entry);

  const reviewSubjectOf = (entry: KnowledgeEntry): StagingReviewSubject => ({
    ...stagingReviewSubjectFromEntry(entry),
    verdict: reviewVerdictOf(entry),
  });

  const handleReviewRecorded = (id: string, verdict: StagingReviewVerdict) => {
    setReviewOverrides(prev => ({ ...prev, [id]: verdict }));
    setReviewQueue(prev => (prev.status === 'ok' ? { status: 'ok', items: prev.items.filter(item => item.id !== id) } : prev));
  };

  const handleReviewNotInStaging = (id: string) => {
    console.warn('[stagingReview] entry left staging before submit; refreshing candidates and queue', { id });
    if (onRefresh) {
      onRefresh();
    } else {
      void loadReviewQueue();
    }
  };

  const candidateEntries = data?.candidates ? Object.entries(data.candidates) : [];
  const sortedEntries = sortTargetNames(candidateEntries, isShellTarget, isSilentTarget, isPendingTarget);
  const targetNames = sortedEntries.map(([name]) => name);
  const hasRecipes = !!(data?.recipes && data.recipes.length > 0);
  const hasCandidates = candidateEntries.length > 0;
  /** 是否已执行过冷启动（有 recipes 或有 candidates 均表示已 bootstrap） */
  const hasBootstrapped = hasRecipes || hasCandidates;
  const effectiveTarget = selectedTarget && targetNames.includes(selectedTarget) ? selectedTarget : (targetNames[0] ?? null);

  useEffect(() => {
    if (targetNames.length > 0 && (!selectedTarget || !targetNames.includes(selectedTarget))) {
      setSelectedTarget(targetNames[0]);
    }
  }, [targetNames.join(','), selectedTarget]);

  // 全局统计（所有候选）
  const globalStats = useMemo(() => {
    if (!data?.candidates) return null;
    let total = 0;
    let confidenceSum = 0;
    let withCode = 0;
    for (const group of Object.values(data.candidates)) {
      for (const c of group.items) {
        total++;
        confidenceSum += c.reasoning?.confidence ?? 0;
        if ((c.content?.pattern && c.content.pattern.trim().length > 0) || (c.coreCode && c.coreCode.trim().length > 0)) {
          withCode++;
        }
      }
    }
    const avgConfidence = total > 0 ? confidenceSum / total : 0;
    return { total, avgConfidence, withCode };
  }, [data?.candidates]);

  // 当前维度统计
  const stats = useMemo(() => {
    if (!effectiveTarget || !data?.candidates?.[effectiveTarget]) return null;
    const items = data.candidates[effectiveTarget].items;
    const total = items.length;
    const avgConfidence = items.reduce((sum, c) => sum + (c.reasoning?.confidence ?? 0), 0) / (total || 1);
    const withCode = items.filter(c => (c.content?.pattern && c.content.pattern.trim().length > 0) || (c.coreCode && c.coreCode.trim().length > 0)).length;
    const sources = new Map<string, number>();
    items.forEach(c => {
      const s = c.source || 'unknown';
      sources.set(s, (sources.get(s) || 0) + 1);
    });
    return { total, avgConfidence, withCode, sources };
  }, [effectiveTarget, data?.candidates]);

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      {/* ── 页面头部 ── */}
      <div className="mb-4 flex flex-wrap justify-between items-center gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-blue-500/10 border border-blue-500/20 flex items-center justify-center shrink-0">
            <Inbox className="text-blue-600" size={20} />
          </div>
          <div className="min-w-0">
            <h2 className="text-lg xl:text-xl font-bold text-[var(--fg-primary)]">AI Scan Candidates</h2>
            <p className="text-xs text-[var(--fg-muted)] mt-0.5 truncate">{t('candidates.title')}</p>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {/* ── 扫描操作 ── */}
          {!isBootstrapping && (
            <>
              {hasBootstrapped ? (
                /* 已 bootstrap：有候选时在 header 显示增量扫描，无候选时增量扫描在空状态区 */
                onRescan && hasCandidates && (
                  <button
                    onClick={onRescan}
                    disabled={isScanning}
                    className={`flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold transition-all ${
                      isScanning
                        ? 'text-[var(--fg-muted)] bg-[var(--bg-subtle)] cursor-not-allowed'
                        : 'text-blue-600 dark:text-blue-400 bg-blue-500/10 border border-blue-500/20 hover:bg-blue-500/20'
                    }`}
                    title={t('candidates.rescanTitle')}
                  >
                    {isScanning ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                    {isScanning ? t('common.loading') : t('candidates.rescanBtn')}
                  </button>
                )
              ) : onColdStart && (
                /* 无 Recipes：显示冷启动 */
                <button
                  onClick={onColdStart}
                  disabled={isScanning}
                  className={`flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold transition-all ${
                    isScanning
                      ? 'text-[var(--fg-muted)] bg-[var(--bg-subtle)] cursor-not-allowed'
                      : 'text-violet-600 dark:text-violet-400 bg-violet-500/10 border border-violet-500/20 hover:bg-violet-500/20'
                  }`}
                  title={t('candidates.coldStartTitle')}
                >
                  {isScanning ? <Loader2 size={14} className="animate-spin" /> : <Rocket size={14} />}
                  {isScanning ? t('common.loading') : t('candidates.sourceBootstrap')}
                </button>
              )}
            </>
          )}
          {/* ── 统计指标 ── */}
          {globalStats && (
            <div className="flex items-center gap-2 text-xs">
              <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-default)]">
                <BarChart3 size={14} className="text-[var(--fg-muted)]" />
                <span className="text-[var(--fg-secondary)]">{t('candidates.totalCount', { count: globalStats.total })}</span>
              </div>
              <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/20">
                <span className="text-emerald-500">{t('candidates.confidence')}</span>
                <strong className="text-emerald-700">{Math.round(globalStats.avgConfidence * 100)}%</strong>
              </div>
            </div>
          )}
          {/* ── 清理重建（最右侧） ── */}
          {!isBootstrapping && onColdStart && hasBootstrapped && (
            <button
              onClick={onColdStart}
              disabled={isScanning}
              className={`ml-auto flex items-center gap-1 px-2.5 py-1.5 rounded-md text-[11px] transition-all ${
                isScanning
                  ? 'text-[var(--fg-muted)] cursor-not-allowed'
                  : 'text-[var(--fg-muted)] hover:text-red-600 hover:bg-red-50'
              }`}
              title={t('candidates.cleanRebuildTitle')}
            >
              {isScanning ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />}
              {t('candidates.cleanRebuildBtn')}
            </button>
          )}
        </div>
      </div>

      {/* ── 暂存复核栏：计数 + 只看待复核 ── */}
      {data && (
        <div className="shrink-0 flex flex-wrap items-center gap-2 bg-[var(--bg-surface)] border border-blue-500/20 rounded-xl px-3 py-2 mb-3 shadow-sm" data-staging-review-bar>
          <ClipboardCheck size={16} className="text-blue-600 dark:text-blue-400" />
          <span className="text-sm font-bold text-[var(--fg-primary)]">{t('stagingReview.barTitle')}</span>
          <span className="text-[11px] text-[var(--fg-muted)]">
            {t('stagingReview.barSummary', {
              staging: stagingCount,
              pending: reviewQueue.status === 'ok' ? reviewQueue.items.length : '…',
            })}
          </span>
          <button
            type="button"
            aria-pressed={pendingReviewOnly}
            onClick={() => { setPendingReviewOnly(prev => !prev); setExpandedId(null); }}
            className={`ml-auto flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors ${
              pendingReviewOnly
                ? 'bg-blue-600 text-white border-blue-600'
                : 'text-blue-600 dark:text-blue-400 bg-blue-500/10 border-blue-500/20 hover:bg-blue-500/20'
            }`}
          >
            <Filter size={12} />
            {pendingReviewOnly ? t('stagingReview.filterShowAll') : t('stagingReview.filterPendingOnly')}
          </button>
        </div>
      )}

      {/* ── Target 切换标签栏 ── */}
      {!pendingReviewOnly && candidateEntries.length > 0 && (
        <div className="shrink-0 bg-[var(--bg-surface)] border border-[var(--border-default)] rounded-xl px-3 py-2 mb-3 shadow-sm">
          <div className="flex items-center gap-1.5 flex-wrap">
            {targetNames.map((targetName) => {
              const isSilent = isSilentTarget(targetName);
              const silentLabel = SILENT_LABEL_KEYS[targetName] ? t(SILENT_LABEL_KEYS[targetName]) : undefined;
              const group = data?.candidates[targetName];
              const count = group?.items?.length ?? 0;
              const isSelected = effectiveTarget === targetName;
              const targetDimension = normalizeDimensionKey(targetName);
              const catCfg = categoryConfigs[targetDimension || targetName] || categoryConfigs['All'];
              return (
                <button
                  key={targetName}
                  onClick={() => setSelectedTarget(targetName)}
                  className={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-bold whitespace-nowrap transition-all border
                    ${isSelected
                      ? `bg-[var(--bg-surface)] ${catCfg?.color || 'text-blue-600'} border-[var(--border-emphasis)] shadow-sm ring-1 ring-inset ring-[var(--border-emphasis)]`
                      : 'bg-[var(--bg-subtle)] text-[var(--fg-secondary)] border-[var(--border-default)] hover:border-[var(--border-emphasis)] hover:bg-[var(--bg-subtle)]'}`}
                >
                  {(() => {
                    const Icon = catCfg?.icon || Box;
                    return <Icon size={ICON_SIZES.sm} className={isSelected ? '' : 'text-[var(--fg-muted)]'} />;
                  })()}
                  <span>{dimensionLabel(targetName, t)}</span>
                  {isSilent && silentLabel && <span className="text-[9px] text-amber-600 dark:text-amber-400 border border-amber-200 dark:border-amber-700 px-1 rounded">{silentLabel}</span>}
                  <span className={`text-[10px] font-normal rounded-full px-1.5 ${isSelected ? 'bg-[var(--bg-subtle)]' : 'bg-[var(--bg-subtle)] text-[var(--fg-muted)]'}`}>{count}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* ── 内容区域 ── */}
      <div className="flex-1 overflow-y-auto pr-1 pb-6">
        {/* ── 只看待复核：集合与顺序完全取自复核队列接口 ── */}
        {pendingReviewOnly && (
          <div className="space-y-2" data-staging-review-pending-list>
            {reviewQueue.status === 'loading' && (
              <div className="flex items-center gap-2 px-4 py-6 text-xs text-[var(--fg-muted)]">
                <Loader2 size={14} className="animate-spin" />
                {t('stagingReview.queueLoading')}
              </div>
            )}
            {reviewQueue.status === 'error' && (
              <div role="alert" className="flex flex-wrap items-center gap-3 px-4 py-4 rounded-xl border border-red-500/30 bg-red-500/5 text-xs text-red-700 dark:text-red-400">
                <span>{t('stagingReview.queueFailed', { message: reviewQueue.message })}</span>
                <button type="button" onClick={() => { void loadReviewQueue(); }} className="px-2.5 py-1 rounded-md border border-red-500/30 font-bold hover:bg-red-500/10">
                  {t('stagingReview.retry')}
                </button>
              </div>
            )}
            {reviewQueue.status === 'ok' && reviewQueue.items.length === 0 && (
              <div className="h-56 flex flex-col items-center justify-center bg-[var(--bg-surface)] rounded-2xl border border-dashed border-[var(--border-default)] text-center px-6" data-staging-review-empty={stagingCount === 0 ? 'no-staging' : 'no-pending'}>
                <ClipboardCheck size={28} className="text-[var(--fg-muted)] mb-3" />
                <p className="text-sm font-medium text-[var(--fg-secondary)]">
                  {stagingCount === 0 ? t('stagingReview.emptyNoStaging') : t('stagingReview.emptyNoPending')}
                </p>
                <p className="mt-2 text-xs max-w-sm leading-relaxed text-[var(--fg-muted)]">
                  {stagingCount === 0 ? t('stagingReview.emptyNoStagingHint') : t('stagingReview.emptyNoPendingHint')}
                </p>
              </div>
            )}
            {reviewQueue.status === 'ok' && reviewQueue.items.map((item) => {
              const known = candidateIndex.get(item.id);
              const deadline = item.stagingDeadline ? new Date(item.stagingDeadline).toLocaleString() : t('stagingReview.noDeadline');
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setExpandedId(item.id)}
                  data-staging-review-queue-item={item.id}
                  className={`w-full text-left bg-[var(--bg-surface)] rounded-xl border px-4 py-3 hover:shadow-md transition-all ${
                    expandedId === item.id ? 'ring-2 ring-blue-300 border-blue-300' : 'border-[var(--border-default)] hover:border-[var(--border-emphasis)]'
                  }`}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <StagingReviewStatusBadge status="pending-review" />
                    {known && <span className="text-[10px] text-[var(--fg-muted)]">{dimensionLabel(known.targetName, t)}</span>}
                    <span className="text-[10px] text-[var(--fg-muted)] flex items-center gap-1"><Clock size={10} />{t('stagingReview.deadline')}：{deadline}</span>
                    <span className="text-[10px] text-[var(--fg-muted)] flex items-center gap-1"><FileCode2 size={10} />{t('stagingReview.sourcesTitle', { count: item.sources.length })}</span>
                  </div>
                  <p className="mt-1 font-bold text-sm text-[var(--fg-primary)] line-clamp-1">{item.title || item.id}</p>
                  {item.whenClause && <p className="text-xs text-[var(--fg-secondary)] line-clamp-1">{item.whenClause}</p>}
                </button>
              );
            })}
          </div>
        )}

        {!pendingReviewOnly && (!data?.candidates || Object.keys(data.candidates).length === 0) && !isBootstrapping && (
          <div className="h-72 flex flex-col items-center justify-center bg-[var(--bg-surface)] rounded-2xl border border-dashed border-[var(--border-default)] text-[var(--fg-muted)]">
            <div className="w-16 h-16 rounded-2xl bg-[var(--bg-subtle)] flex items-center justify-center mb-4">
              <Inbox size={32} className="text-[var(--fg-muted)]" />
            </div>
            <p className="text-sm font-medium text-[var(--fg-secondary)]">{t('candidates.noResults')}</p>
            <p className="mt-2 text-xs max-w-sm text-center leading-relaxed text-[var(--fg-muted)]">
              {t('candidates.emptyHint')}
            </p>
            {hasBootstrapped ? (
              /* 已 bootstrap → 主按钮为增量扫描 */
              <>
                {onRescan && (
                  <button
                    onClick={onRescan}
                    disabled={isScanning}
                    className={`mt-4 flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-bold transition-all ${
                      isScanning
                        ? 'text-[var(--fg-muted)] bg-[var(--bg-subtle)] cursor-not-allowed'
                        : 'text-blue-600 dark:text-blue-400 bg-blue-500/10 border border-blue-500/20 hover:bg-blue-500/20'
                    }`}
                  >
                    {isScanning ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />}
                    {isScanning ? t('common.loading') : t('candidates.rescanBtn')}
                  </button>
                )}
                <p className="mt-3 text-[11px] text-[var(--fg-muted)]">
                  {t('candidates.rescanHint')}
                </p>
              </>
            ) : (
              /* 未 bootstrap → 主按钮为冷启动 */
              <>
                {onColdStart && (
                  <button
                    onClick={onColdStart}
                    disabled={isScanning}
                    className={`mt-4 flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-bold transition-all ${
                      isScanning
                        ? 'text-[var(--fg-muted)] bg-[var(--bg-subtle)] cursor-not-allowed'
                        : 'text-violet-600 dark:text-violet-400 bg-violet-500/10 border border-violet-500/20 hover:bg-violet-500/20'
                    }`}
                  >
                    {isScanning ? <Loader2 size={16} className="animate-spin" /> : <Rocket size={16} />}
                    {isScanning ? t('common.loading') : t('candidates.sourceBootstrap')}
                  </button>
                )}
                <p className="mt-3 text-[11px] text-[var(--fg-muted)]">
                  {t('candidates.emptyHintIde')}
                </p>
              </>
            )}
          </div>
        )}

        {/* Bootstrap 进行中且无候选内容时，显示等待提示 */}
        {!pendingReviewOnly && (!data?.candidates || Object.keys(data.candidates).length === 0) && isBootstrapping && (
          <div className="h-72 flex flex-col items-center justify-center bg-[var(--bg-surface)] rounded-2xl border border-dashed border-violet-500/30 text-[var(--fg-muted)]">
            <div className="w-16 h-16 rounded-2xl bg-violet-500/10 flex items-center justify-center mb-4">
              <Loader2 size={32} className="text-violet-400 animate-spin" />
            </div>
            <p className="text-sm font-medium text-violet-400">{t('common.loading')}</p>
            <p className="mt-2 text-xs text-center leading-relaxed text-[var(--fg-muted)]">
              {t('candidates.scanningHint')}
            </p>
          </div>
        )}

        {!pendingReviewOnly && data && effectiveTarget && sortedEntries
          .filter(([name]) => name === effectiveTarget)
          .map(([targetName, group]) => {
            const isShell = isShellTarget(targetName);
            const isSilent = isSilentTarget(targetName);
            const silentLabel = SILENT_LABEL_KEYS[targetName] ? t(SILENT_LABEL_KEYS[targetName]) : t('candidates.silent');

            const pageState = targetPages[targetName] || { page: 1, pageSize: 12 };
            const currentPage = pageState.page;
            const pageSize = pageState.pageSize;

            const filteredItems = group.items
              .sort((a, b) => {
                if (filters.sort === 'default') return 0;
                if (filters.sort === 'score-desc') return (b.quality?.overall ?? 0) - (a.quality?.overall ?? 0);
                if (filters.sort === 'score-asc') return (a.quality?.overall ?? 0) - (b.quality?.overall ?? 0);
                if (filters.sort === 'confidence-desc') return (b.reasoning?.confidence ?? 0) - (a.reasoning?.confidence ?? 0);
                return 0;
              });

            const totalItems = filteredItems.length;
            const totalPages = Math.ceil(totalItems / pageSize);
            const startIndex = (currentPage - 1) * pageSize;
            const paginatedItems = filteredItems.slice(startIndex, startIndex + pageSize);

            const handlePageChange = (page: number) => {
              setTargetPages(prev => ({ ...prev, [targetName]: { ...pageState, page } }));
            };
            const handlePageSizeChange = (size: number) => {
              setTargetPages(prev => ({ ...prev, [targetName]: { page: 1, pageSize: size } }));
            };

            const targetDimension = normalizeDimensionKey(targetName);
            const catCfg = categoryConfigs[targetDimension || targetName] || categoryConfigs['All'];

            return (
              <div key={targetName} className="space-y-3">
                {/* ── 工具栏 ── */}
                <div className="grid grid-cols-1 gap-2 px-4 py-3 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-default)] shadow-sm lg:flex lg:items-center lg:gap-3 lg:py-2.5">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 lg:flex-1">
                    <div className="flex min-w-0 items-center gap-2">
                      {(() => {
                        const Icon = catCfg?.icon || Box;
                        return <Icon size={18} className={catCfg?.color || 'text-blue-600'} />;
                      })()}
                      <span className="min-w-0 truncate text-base font-bold text-[var(--fg-primary)]">{dimensionLabel(targetName, t)}</span>
                      {isSilent && <span className="shrink-0 text-[10px] font-bold text-amber-600 dark:text-amber-400 border border-amber-500/20 bg-amber-500/10 px-1.5 py-0.5 rounded">{silentLabel}</span>}
                      {isShell && !isSilent && <span className="shrink-0 text-[10px] font-bold text-[var(--fg-muted)] border border-[var(--border-default)] bg-[var(--bg-subtle)] px-1.5 py-0.5 rounded">SHELL</span>}
                    </div>
                    <span className="text-[11px] text-[var(--fg-muted)] flex items-center gap-1">
                      <Clock size={11} />
                      {t('candidates.scannedAt', { time: formatDate(group.scanTime, t) || new Date(group.scanTime).toLocaleString() })}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2 lg:flex-nowrap">
                    {/* 筛选控件 */}
                    <div className="flex flex-wrap items-center gap-2 lg:flex-nowrap">
                      <div className="flex shrink-0 items-center gap-1 px-2 py-1 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-default)]">
                        <ArrowUpDown size={12} className="text-[var(--fg-muted)]" />
                        <Select
                          value={filters.sort}
                          onChange={v => setFilters(prev => ({ ...prev, sort: v as typeof prev.sort }))}
                          options={[
                            { value: 'score-desc', label: `${t('candidates.sortScore')} ↓` },
                            { value: 'score-asc', label: `${t('candidates.sortScore')} ↑` },
                            { value: 'confidence-desc', label: `${t('candidates.sortConfidence')} ↓` },
                            { value: 'default', label: t('candidates.sortDefault') },
                          ]}
                          size="xs"
                          className="border-none bg-transparent"
                        />
                      </div>
                      <div className="hidden h-4 w-px bg-[var(--border-default)] sm:block" />
                      <button
                        onClick={() => onAuditAllInTarget(paginatedItems, targetName)}
                        className="whitespace-nowrap text-[11px] font-bold text-blue-600 dark:text-blue-400 hover:text-blue-700 px-2.5 py-1.5 rounded-lg hover:bg-blue-500/10 transition-colors"
                      >
                        {t('candidates.approveCurrentPage')}
                      </button>
                    </div>

                    <div className="hidden h-5 w-px bg-[var(--border-default)] lg:block" />

                    {/* 统计 */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="whitespace-nowrap text-[11px] text-[var(--fg-muted)] font-medium">{t('candidates.totalCount', { count: totalItems })}</span>
                      {totalItems > 0 && (
                        <span className="whitespace-nowrap text-[11px] text-emerald-600 font-medium sm:ml-1.5 sm:pl-2 sm:border-l sm:border-[var(--border-default)]">
                          {t('candidates.confidence')} {Math.round((group.items.reduce((s, c) => s + (c.reasoning?.confidence ?? 0), 0) / totalItems) * 100)}%
                        </span>
                      )}
                    </div>

                    {/* 全部删除（与清理重建同风格） */}
                    <div className="ml-auto">
                      <button
                        onClick={() => handleDeleteAllInTarget(targetName)}
                        className="flex items-center gap-1 px-2.5 py-1.5 rounded-md text-[11px] transition-all text-[var(--fg-muted)] hover:text-red-600 hover:bg-red-50 whitespace-nowrap"
                        title={t('candidates.deleteAll')}
                      >
                        <Trash2 size={12} />
                        {t('candidates.deleteAll')}
                      </button>
                    </div>
                  </div>
                </div>

                {/* ── 候选卡片网格 ── */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 items-start">
                  {paginatedItems.map((cand) => {
                    const isExpanded = expandedId === cand.id;
                    const confidence = cand.reasoning?.confidence ?? null;
                    const overall = (cand.quality?.overall ?? 0) > 0 ? (cand.quality?.overall ?? null) : null;
                    const srcInfo = getSourceLabelInfo(cand.source);
                    const sourceLabel = formatSourceLabel(cand.source, t);
                    const candDimension = candidateDimensionKey(cand);
                    const candCatCfg = categoryConfigs[candDimension || cand.category || ''] || categoryConfigs['All'] || {};
                    const candCategoryLabel = candidateCategoryLabel(cand, t);
                    const candVerdict = reviewVerdictOf(cand);
                    const candReviewStatus = stagingReviewStatusOf(cand.lifecycle, candVerdict);



                    return (
                      <div
                        key={cand.id}
                        onClick={() => setExpandedId(isExpanded ? null : cand.id)}
                        className={`bg-[var(--bg-surface)] rounded-xl border overflow-hidden hover:shadow-lg transition-all duration-200 flex flex-col group cursor-pointer
                          ${isShell ? 'opacity-75' : ''}
                          ${isExpanded ? 'ring-2 ring-blue-300 border-blue-300 shadow-md' : 'border-[var(--border-default)] hover:border-[var(--border-emphasis)]'}`}
                      >
                        {/* ── 卡片头部：标题 + 置信度 ── */}
                        <div className="px-4 pt-3.5 pb-2">
                          <div className="flex items-start justify-between gap-3">
                            {/* 左：标题 & 标签 */}
                            <div className="flex-1 min-w-0">
                              {/* 第一行：类别 + 来源 + 知识类型 */}
                              <div className="flex flex-wrap items-center gap-1.5 mb-1.5">
                                <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded flex items-center gap-1 border bg-[var(--bg-subtle)] ${candCatCfg?.color || 'text-[var(--fg-muted)]'} border-[var(--border-default)]`}>
                                  {(() => {
                                    const Icon = candCatCfg?.icon || Layers;
                                    return <Icon size={10} />;
                                  })()}
                                  {candCategoryLabel}
                                </span>
                                {candReviewStatus && <StagingReviewStatusBadge status={candReviewStatus} />}
                                {cand.knowledgeType && (
                                  <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20">
                                    {cand.knowledgeType}
                                  </span>
                                )}
                                {cand.source && cand.source !== 'unknown' && (
                                  <span className={`text-[10px] font-medium px-1.5 py-0.5 rounded border ${srcInfo.color}`}>
                                    {sourceLabel}
                                  </span>
                                )}
                                {cand.complexity && (
                                  <span className={`text-[10px] font-medium px-1.5 py-0.5 rounded border
                                    ${cand.complexity === 'advanced' ? 'bg-violet-500/10 text-violet-600 dark:text-violet-400 border-violet-500/20' :
                                      cand.complexity === 'intermediate' ? 'bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-500/20' :
                                        'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20'}`}>
                                    {cand.complexity === 'advanced' ? t('knowledge.complexityAdvanced') : cand.complexity === 'intermediate' ? t('knowledge.complexityIntermediate') : t('knowledge.complexityBeginner')}
                                  </span>
                                )}
                              </div>

                              {/* 标题 */}
                              <h3 className="font-bold text-sm text-[var(--fg-primary)] leading-snug mb-1 line-clamp-1">{cand.title}</h3>

                              {/* 摘要 */}
                              <p className="text-xs text-[var(--fg-secondary)] line-clamp-2 leading-relaxed">{cand.description || ''}</p>

                              {/* 最后一次复核备注（离开暂存期的条目同样回显） */}
                              {candVerdict?.notes && (
                                <p className="mt-1 text-[11px] text-[var(--fg-muted)] line-clamp-1" data-staging-review-card-notes>
                                  {t('stagingReview.notesLabel')}：{candVerdict.notes}
                                </p>
                              )}
                            </div>

                            {/* 右：置信度环 + 操作 */}
                            <div className="flex flex-col items-center gap-1 shrink-0">
                              <ConfidenceRing value={confidence} />
                              <span className="text-[9px] text-[var(--fg-muted)] font-medium">{t('candidates.confidence')}</span>
                            </div>
                          </div>
                        </div>

                        {/* ── AI 推理摘要（始终可见） ── */}
                        {cand.reasoning?.whyStandard && !/^Submitted via /i.test(cand.reasoning.whyStandard) && (
                          <div className="px-4 py-2 bg-gradient-to-r from-indigo-500/10 to-transparent border-t border-indigo-500/10">
                            <div className="flex items-start gap-1.5">
                              <Brain size={12} className="text-indigo-400 mt-0.5 shrink-0" />
                              <p className="text-[11px] text-indigo-600 dark:text-indigo-400 opacity-80 line-clamp-1 leading-relaxed">
                                {cand.reasoning.whyStandard}
                              </p>
                            </div>
                          </div>
                        )}

                        {/* ── 指标行：综合分 ── */}
                        {overall != null && (
                          <div className="flex flex-wrap items-center gap-1.5 px-4 py-2 border-t border-[var(--border-default)]">
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 flex items-center gap-1">
                              <CheckCircle2 size={10} />
                              {t('candidates.overallScore', { score: (overall * 100).toFixed(0) + '%' })}
                            </span>
                          </div>
                        )}

                        {/* ── 代码预览（始终显示前 3 行） ── */}
                        {cand.content?.pattern && (
                          <div className="overflow-hidden border-t border-[var(--border-default)]/60">
                            <div className="flex items-center justify-between px-3 py-1.5" style={{ background: '#282c34' }}>
                              <div className="flex items-center gap-2">
                                <Code2 size={11} className="text-[var(--fg-secondary)]" />
                                <span className="text-[10px] text-[var(--fg-muted)] font-mono uppercase tracking-wide">{cand.language || 'code'}</span>
                              </div>
                              <span className="text-[10px] text-[var(--fg-secondary)] font-mono tabular-nums">{t('candidates.linesCount', { count: cand.content.pattern.split('\n').length })}</span>
                            </div>
                            <div className="relative max-h-[80px] overflow-hidden">
                              <CodeBlock
                                code={codePreview(cand.content.pattern, 3)}
                                language={cand.language === 'objc' ? 'objectivec' : cand.language}
                                className="!rounded-none"
                              />
                              {cand.content.pattern.split('\n').length > 3 && (
                                <div className="absolute bottom-0 left-0 right-0 h-6 bg-gradient-to-t from-[#282c34] to-transparent pointer-events-none" />
                              )}
                            </div>
                          </div>
                        )}

                        {/* ── 卡片底栏：元信息 + 操作 ── */}
                        <div className="flex justify-between items-center px-4 py-2.5 border-t border-[var(--border-default)] bg-[var(--bg-subtle)] mt-auto" onClick={e => e.stopPropagation()}>
                          <div className="flex items-center gap-2 flex-wrap min-w-0">
                            {/* trigger */}
                            {cand.trigger && (
                              <span className="text-[10px] font-mono px-2 py-0.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-default)] text-[var(--fg-secondary)] font-bold">{cand.trigger}</span>
                            )}

                            {/* 语言 */}
                            <span className="text-[10px] uppercase font-bold text-[var(--fg-muted)] bg-[var(--bg-surface)] border border-[var(--border-default)] px-1.5 py-0.5 rounded-md">{cand.language}</span>

                            {/* tags */}
                            {cand.tags && cand.tags.length > 0 && cand.tags.slice(0, 3).map((tag, i) => (
                              <span key={i} className="text-[9px] px-1.5 py-0.5 rounded-md bg-blue-500/10 text-blue-600 dark:text-blue-400 border border-blue-500/20 font-medium">
                                {typeof tag === 'string' ? tag : String(tag)}
                              </span>
                            ))}
                            {cand.tags && cand.tags.length > 3 && (
                              <span className="text-[9px] text-[var(--fg-muted)]">+{cand.tags.length - 3}</span>
                            )}

                            {/* 日期 */}
                            {cand.createdAt && formatDate(cand.createdAt, t) && (
                              <span className="text-[9px] text-[var(--fg-muted)] flex items-center gap-0.5">
                                <Clock size={9} />
                                {formatDate(cand.createdAt, t)}
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {/* 删除 */}
                            <button
                              onClick={() => { handleDeleteCandidate(targetName, cand.id); if (expandedId === cand.id) { setExpandedId(null); } }}
                              title={t('common.delete')}
                              className="p-1.5 text-[var(--fg-muted)] hover:text-red-500 rounded-lg transition-colors opacity-30 hover:opacity-100"
                            >
                              <Trash2 size={14} />
                            </button>
                            <div className="h-4 w-px bg-[var(--border-default)]" />
                            <button
                              onClick={() => onAuditCandidate(cand, targetName)}
                              className="text-[11px] font-bold text-blue-600 dark:text-blue-400 hover:text-blue-700 px-3 py-1.5 rounded-lg bg-blue-500/10 hover:bg-blue-500/20 transition-colors flex items-center gap-1"
                            >
                              <Edit3 size={12} /> {t('candidates.approveAndSave')}
                            </button>
                            {(cand.lifecycle === 'pending' || cand.lifecycle === 'staging') && (
                              <button
                                onClick={async () => {
                                  if (!window.confirm(t('recipeEditor.retrievalPublishConfirm'))) {
                                    return;
                                  }
                                  try {
                                    await api.knowledgePublish(cand.id);
                                    notify(t('candidates.approveSuccess'), { title: t('candidates.approveSuccess') });
                                    onRefresh?.();
                                  } catch (err: unknown) {
                                    notify(getErrorMessage(err, t('common.operationFailed')), { title: t('common.operationFailed'), type: 'error' });
                                  }
                                }}
                                className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400 hover:text-emerald-700 px-3 py-1.5 rounded-lg bg-emerald-500/10 hover:bg-emerald-500/20 transition-colors flex items-center gap-1"
                                title={t('candidates.approve')}
                              >
                                <Rocket size={12} /> {t('candidates.approve')}
                              </button>
                            )}

                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* 分页 */}
                {totalItems > 12 && (
                  <Pagination
                    currentPage={currentPage}
                    totalPages={totalPages}
                    totalItems={totalItems}
                    pageSize={pageSize}
                    onPageChange={handlePageChange}
                    onPageSizeChange={handlePageSizeChange}
                  />
                )}
              </div>
            );
          })
        }
      </div>

      {/* ═══ 详情侧面板（抽屉） ═══ */}
      {expandedId && data && (() => {
        /*
         * 抽屉的导航列表：
         *  - 只看待复核：复核队列（顺序取自接口）；队列条目在本地候选里找不到时，只用队列数据渲染复核面板。
         *  - 全部候选：当前分组的条目（原有行为）。
         * 提交成功后条目会移出队列，此时退回按 id 在全部候选中查找，抽屉保持打开以便看到新状态。
         */
        const navIds: string[] = pendingReviewOnly
          ? (reviewQueue.status === 'ok' ? reviewQueue.items.map(item => item.id) : [])
          : (effectiveTarget && data.candidates?.[effectiveTarget] ? data.candidates[effectiveTarget].items.map(item => item.id) : []);
        const known = candidateIndex.get(expandedId) ?? null;
        const queueItem = reviewQueue.status === 'ok' ? reviewQueue.items.find(item => item.id === expandedId) ?? null : null;
        const cand = known?.entry ?? null;
        const drawerTarget = known?.targetName ?? null;
        // 列表条目的截止时间不可信（列表接口返回 null）：有队列条目时用队列的真实值，否则交给面板读详情。
        const entrySubject = cand ? reviewSubjectOf(cand) : null;
        const reviewSubject: StagingReviewSubject | null = entrySubject
          ? { ...entrySubject, stagingDeadline: entrySubject.stagingDeadline ?? queueItem?.stagingDeadline ?? null }
          : queueItem ? stagingReviewSubjectFromQueueItem(queueItem) : null;
        if (!reviewSubject) return null;
        const showReviewPanel = reviewSubject.lifecycle === 'staging' || reviewSubject.verdict !== null;

        const currentIndex = navIds.indexOf(expandedId);
        const navTotal = currentIndex >= 0 ? navIds.length : 1;
        const navIndex = currentIndex >= 0 ? currentIndex : 0;
        const hasPrev = currentIndex > 0;
        const hasNext = currentIndex >= 0 && currentIndex < navIds.length - 1;
        const goToPrev = () => { if (hasPrev) { setExpandedId(navIds[currentIndex - 1]); } };
        const goToNext = () => { if (hasNext) { setExpandedId(navIds[currentIndex + 1]); } };

        const r = cand?.reasoning;
        const candDimension = cand ? candidateDimensionKey(cand) : '';
        const candCatCfg = categoryConfigs[candDimension || cand?.category || ''] || categoryConfigs['All'] || {};
        const srcInfo = getSourceLabelInfo(cand?.source);
        const sourceLabel = formatSourceLabel(cand?.source, t);

        return (
          <PageOverlay className="z-30 flex justify-end" onClick={() => { setExpandedId(null); }}>
            <PageOverlay.Backdrop className="bg-black/20 dark:bg-black/40 backdrop-blur-sm" />

            <Drawer.Panel size={drawerWide ? 'lg' : 'md'}>
              {/* ── 面板头部 ── */}
              <Drawer.Header
                title={cand?.title ?? reviewSubject.title}
                leading={cand && drawerTarget && (
                  <button
                    onClick={() => { handleDeleteCandidate(drawerTarget, cand.id); setExpandedId(null); }}
                    title={t('common.delete')}
                    className="p-1.5 text-[var(--fg-muted)] hover:text-red-500 rounded-md transition-colors opacity-30 hover:opacity-100 shrink-0"
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              >
                <Drawer.Nav
                  currentIndex={navIndex}
                  total={navTotal}
                  onPrev={goToPrev}
                  onNext={goToNext}
                  hasPrev={hasPrev}
                  hasNext={hasNext}
                />
                <Drawer.HeaderActions>
                  <Drawer.WidthToggle
                    isWide={drawerWide}
                    onToggle={toggleDrawerWide}
                    title={drawerWide ? t('common.collapse') : t('common.expand')}
                  />
                  <Drawer.CloseButton onClose={() => { setExpandedId(null); }} />
                </Drawer.HeaderActions>
              </Drawer.Header>

              {/* ── 面板内容 ── */}
              <Drawer.Body>

                {/* 0. 暂存复核：断言、截止时间与生效说明、引用源码、结论表单 / 只读回显 */}
                {showReviewPanel && (
                  <StagingReviewPanel
                    key={reviewSubject.id}
                    subject={reviewSubject}
                    onRecorded={handleReviewRecorded}
                    onNotInStaging={handleReviewNotInStaging}
                  />
                )}

                {cand && (<>
                {/* 1–2. Badges + Metadata + Tags */}
                <DrawerMeta
                  badges={(() => {
                    const b: BadgeItem[] = [];
                    b.push({ label: candidateCategoryLabel(cand, t), className: `font-bold bg-[var(--bg-subtle)] ${candCatCfg?.color || 'text-[var(--fg-muted)]'} border-[var(--border-default)]` });
                    if (cand.knowledgeType) b.push({ label: cand.knowledgeType, className: 'bg-purple-500/10 text-purple-600 dark:text-purple-400 border-purple-500/20' });
                    if (cand.language) b.push({ label: cand.language, className: 'uppercase font-bold text-[var(--fg-secondary)] bg-[var(--bg-subtle)] border-[var(--border-default)]' });
                    if (cand.complexity) b.push({ label: cand.complexity === 'advanced' ? t('knowledge.complexityAdvanced') : cand.complexity === 'intermediate' ? t('knowledge.complexityIntermediate') : t('knowledge.complexityBeginner'), className: cand.complexity === 'advanced' ? 'bg-violet-500/10 text-violet-600 dark:text-violet-400 border-violet-500/20' : cand.complexity === 'intermediate' ? 'bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-500/20' : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20' });
                    if (cand.trigger) b.push({ label: cand.trigger, className: 'font-mono font-bold bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20' });
                    if (cand.source && cand.source !== 'unknown') b.push({ label: sourceLabel, className: srcInfo.color });
                    if (cand.lifecycle === 'staging') {
                      b.push({ label: 'staging', className: 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20' });
                    } else if (cand.lifecycle && cand.lifecycle !== 'pending') {
                      b.push({ label: cand.lifecycle, className: 'bg-[var(--bg-subtle)] text-[var(--fg-secondary)] border-[var(--border-default)]' });
                    }
                    return b;
                  })()}
                  metadata={(() => {
                    const m: MetaItem[] = [];
                    if (cand.scope) m.push({ icon: Globe, iconClass: 'text-teal-400', label: t('candidates.path'), value: cand.scope === 'universal' ? t('common.all') : cand.scope === 'project-specific' ? t('candidates.category') : cand.scope === 'module-level' ? t('candidates.category') : cand.scope });
                    if (cand.source && cand.source !== 'unknown') m.push({ icon: Globe, iconClass: 'text-violet-400', label: t('candidates.source'), value: sourceLabel });
                    if (cand.createdAt && formatDate(cand.createdAt, t)) m.push({ icon: Clock, iconClass: 'text-[var(--fg-muted)]', label: t('candidates.createdAt'), value: formatDate(cand.createdAt, t) });
                    return m;
                  })()}
                  tags={cand.tags}
                  maxTags={10}
                />

                {/* 3. Description / Summary */}
                <DrawerContent.Description label={t('candidates.description')} text={cand.description} />

                {/* 4. Reasoning — 推理依据 */}
                <DrawerContent.Reasoning
                  reasoning={r}
                  labels={{ section: t('knowledge.reasoning'), source: `${t('candidates.source')}:`, confidence: `${t('candidates.confidence')}:`, alternatives: `${t('candidates.viewDetail')}:` }}
                  formatSource={(source) => formatSourceLabel(source, t)}
                  filterSubmitted
                />

                {/* 5. Quality — 质量评级 */}
                <DrawerContent.Quality
                  quality={cand.quality}
                  labels={{ section: t('candidates.qualityDimensions'), completeness: t('recipes.qualityCompleteness'), adaptation: t('recipes.qualityAdaptation'), documentation: t('recipes.qualityDocumentation') }}
                />

                {/* 8. Code / 标准用法 */}
                <DrawerContent.CodePattern label={t('knowledge.codePattern')} code={cand.content?.pattern} language={cand.language} />

                {/* 9. Markdown 文档 */}
                <DrawerContent.MarkdownSection label={t('knowledge.markdownDoc')} content={cand.content?.markdown} />

                {/* 10. Delivery 字段 */}
                <DrawerContent.Delivery
                  delivery={{ topicHint: cand.topicHint, whenClause: cand.whenClause, doClause: cand.doClause, dontClause: cand.dontClause, coreCode: cand.coreCode }}
                  language={cand.language}
                />

                {/* 11. Rationale + Headers + Steps */}
                <DrawerContent.Rationale label={t('candidates.rationale')} text={cand.content?.rationale} />
                <DrawerContent.Headers label={t('candidates.headers')} headers={cand.headers} />
                <DrawerContent.Steps label={t('recipes.steps')} steps={cand.content?.steps} />
                </>)}
              </Drawer.Body>

              {/* ── 面板底部操作栏 ── */}
              {cand && drawerTarget && (
              <Drawer.Footer className="justify-end">
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => { onAuditCandidate(cand, drawerTarget); setExpandedId(null); }}
                    className="flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-bold text-blue-600 bg-blue-50 hover:bg-blue-100 border border-blue-200 transition-colors"
                  >
                    <Edit3 size={14} /> {t('candidates.approveAndSave')}
                  </button>
                  {(cand.lifecycle === 'pending' || cand.lifecycle === 'staging') && (
                    <button
                      onClick={async () => {
                        if (!window.confirm(t('recipeEditor.retrievalPublishConfirm'))) {
                          return;
                        }
                        try {
                          await api.knowledgePublish(cand.id);
                          notify(t('candidates.approveSuccess'), { title: t('candidates.approveSuccess') });
                          onRefresh?.();
                        } catch (err: unknown) {
                          notify(getErrorMessage(err, t('common.operationFailed')), { title: t('common.operationFailed'), type: 'error' });
                        }
                      }}
                      className="flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 transition-colors"
                    >
                      <Rocket size={14} /> {t('candidates.approve')}
                    </button>
                  )}
                </div>
              </Drawer.Footer>
              )}
            </Drawer.Panel>
          </PageOverlay>
        );
      })()}
    </div>
  );
};

export default CandidatesView;
