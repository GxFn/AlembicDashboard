import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, ClipboardCheck, FileCode2, Hourglass, Loader2, Lock, XCircle } from 'lucide-react';
import api, {
  STAGING_REVIEW_NOTES_MAX,
  canEditStagingReview,
  canSubmitStagingReview,
  isStagingReviewNotesWithinLimit,
  parseSourceRef,
  stagingDeadlineFromDetail,
  stagingReviewNotesLength,
  stagingReviewStatusOf,
  stagingReviewVerdictOf,
} from '../../api';
import type {
  SourceFileReadResult,
  SourceRefLocation,
  StagingReviewOutcome,
  StagingReviewStatus,
  StagingReviewSubject,
  StagingReviewVerdict,
} from '../../api';
import { useI18n } from '../../i18n';
import { notify } from '../../utils/notification';
import CodeBlock from '../Shared/LazyCodeBlock';

type Translate = (key: string, vars?: Record<string, string | number>) => string;

/* ── 复核状态标识（候选卡片与面板共用，带可读文字，便于页面观察） ── */

const STATUS_STYLE: Record<StagingReviewStatus, { labelKey: string; className: string }> = {
  'pending-review': {
    labelKey: 'stagingReview.statusPendingReview',
    className: 'bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30',
  },
  pass: {
    labelKey: 'stagingReview.statusPass',
    className: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/30',
  },
  fail: {
    labelKey: 'stagingReview.statusFail',
    className: 'bg-red-500/10 text-red-700 dark:text-red-400 border-red-500/30',
  },
};

export const StagingReviewStatusBadge: React.FC<{ status: StagingReviewStatus; withLabel?: boolean }> = ({ status, withLabel = true }) => {
  const { t } = useI18n();
  const style = STATUS_STYLE[status];
  const Icon = status === 'pass' ? CheckCircle2 : status === 'fail' ? XCircle : Hourglass;
  return (
    <span
      data-staging-review-status={status}
      className={`inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded border ${style.className}`}
    >
      <Icon size={10} />
      {withLabel ? `${t('stagingReview.statusLabel')}：${t(style.labelKey)}` : t(style.labelKey)}
    </span>
  );
};

/** 时间戳（毫秒）→ 本地完整时间；0 或非法值返回空串，由调用方显示“无截止时间 / 时间未知”。 */
function formatTimestamp(ms: number): string {
  if (!ms || !Number.isFinite(ms)) {
    return '';
  }
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString();
}

/* ── 单个引用位置：独立读取、独立失败，不影响其余引用、断言和提交 ── */

type SourceLoadState = { status: 'loading' } | SourceFileReadResult;

function sourceFailureReasonKey(result: Extract<SourceFileReadResult, { status: 'failed' }>): string {
  if (result.kind === 'invalid-path') {
    return 'stagingReview.sourceReadInvalidPath';
  }
  if (result.kind === 'not-found') {
    return 'stagingReview.sourceReadNotFound';
  }
  return 'stagingReview.sourceReadOther';
}

const SourceRefView: React.FC<{ location: SourceRefLocation; t: Translate }> = ({ location, t }) => {
  const [state, setState] = useState<SourceLoadState>({ status: 'loading' });
  const containerRef = useRef<HTMLDivElement | null>(null);
  const highlightRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading' });
    void api.readProjectFile(location.path).then((result) => {
      if (!cancelled) {
        setState(result);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [location.path]);

  const lines = state.status === 'ok' ? state.content.split('\n') : [];
  const lineInRange = location.line !== null && location.line <= lines.length;

  // 带行号的引用：内容加载后把被标出的行滚到源码框内可见位置（只滚源码框，不滚整个抽屉）。
  useEffect(() => {
    if (state.status !== 'ok' || !lineInRange) {
      return;
    }
    const container = containerRef.current;
    const target = highlightRef.current;
    if (container && target) {
      container.scrollTop = Math.max(0, target.offsetTop - container.clientHeight / 3);
    }
  }, [state.status, lineInRange]);

  return (
    <div className="rounded-lg border border-[var(--border-default)] overflow-hidden" data-staging-review-source={location.raw}>
      <div className="flex flex-wrap items-center gap-2 px-3 py-1.5 bg-[var(--bg-subtle)] border-b border-[var(--border-default)]">
        <FileCode2 size={12} className="text-[var(--fg-muted)] shrink-0" />
        <span className="font-mono text-[11px] text-[var(--fg-primary)] break-all">{location.raw}</span>
        {state.status === 'ok' && location.line !== null && lineInRange && (
          <span className="text-[10px] text-amber-700 dark:text-amber-400">{t('stagingReview.sourceLineMarker', { line: location.line })}</span>
        )}
      </div>
      {state.status === 'loading' && (
        <div className="flex items-center gap-2 px-3 py-3 text-[11px] text-[var(--fg-muted)]">
          <Loader2 size={12} className="animate-spin" />
          {t('stagingReview.sourceLoading')}
        </div>
      )}
      {state.status === 'failed' && (
        <div role="alert" data-staging-review-source-failed={state.kind} className="flex items-start gap-2 px-3 py-3 text-[11px] text-red-700 dark:text-red-400 bg-red-500/5">
          <AlertTriangle size={12} className="mt-0.5 shrink-0" />
          <div className="min-w-0">
            <p className="font-bold break-all">{t('stagingReview.sourceReadFailed', { path: location.path })}</p>
            <p className="opacity-80">{t(sourceFailureReasonKey(state))}{state.message ? ` · ${state.message}` : ''}</p>
          </div>
        </div>
      )}
      {state.status === 'ok' && (
        <>
          {location.line !== null && !lineInRange && (
            <p className="px-3 py-1.5 text-[11px] text-amber-700 dark:text-amber-400 bg-amber-500/5">
              {t('stagingReview.sourceLineOutOfRange', { line: location.line, total: lines.length })}
            </p>
          )}
          <div ref={containerRef} className="relative max-h-80 overflow-auto bg-[#282c34] text-[#abb2bf] font-mono text-[11px] leading-5">
            {lines.map((text, index) => {
              const lineNumber = index + 1;
              const highlighted = lineNumber === location.line;
              return (
                <div
                  key={lineNumber}
                  ref={highlighted ? highlightRef : undefined}
                  data-highlighted-line={highlighted ? 'true' : undefined}
                  aria-current={highlighted ? 'location' : undefined}
                  className={`flex min-w-max ${highlighted ? 'bg-amber-400/25 border-l-2 border-amber-400' : 'border-l-2 border-transparent'}`}
                >
                  <span className={`select-none w-12 shrink-0 pr-3 text-right ${highlighted ? 'text-amber-300 font-bold' : 'text-[#5c6370]'}`}>{lineNumber}</span>
                  <span className="whitespace-pre pr-4">{text || ' '}</span>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
};

/* ── 暂存截止时间 ──
 * 来源可信时（队列条目或详情）直接用；来自候选列表的条目给的是 null（列表接口不返回真实值），
 * 这时读一次详情 GET /knowledge/:id。读取中和读取失败都单独显示，绝不显示成“无截止时间”；
 * “无截止时间”只用于详情确认没有截止时间（0 / null）的条目。
 */
type DeadlineState =
  | { status: 'loading' }
  | { status: 'ok'; value: number }
  | { status: 'failed'; message: string };

function useStagingDeadline(id: string, known: number | null): { state: DeadlineState; retry: () => void } {
  const [state, setState] = useState<DeadlineState>(known === null ? { status: 'loading' } : { status: 'ok', value: known });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (known !== null) {
      setState({ status: 'ok', value: known });
      return;
    }
    let cancelled = false;
    setState({ status: 'loading' });
    api.knowledgeGet(id).then(
      (entry) => {
        if (!cancelled) {
          setState({ status: 'ok', value: stagingDeadlineFromDetail(entry) });
        }
      },
      (err: unknown) => {
        console.warn('[stagingReview] staging deadline detail read failed', { id, err });
        if (!cancelled) {
          setState({ status: 'failed', message: err instanceof Error ? err.message : '' });
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [id, known, attempt]);

  return { state, retry: () => setAttempt((value) => value + 1) };
}

/* ── 复核面板 ── */

interface StagingReviewPanelProps {
  subject: StagingReviewSubject;
  /** 结论已记录：父组件据此立即更新卡片状态并把条目移出待复核集合（不刷新页面）。 */
  onRecorded: (id: string, verdict: StagingReviewVerdict) => void;
  /** 后端 409 NOT_IN_STAGING：父组件刷新列表与队列。 */
  onNotInStaging: (id: string) => void;
}

type SubmitMessage =
  | { kind: 'success' }
  | { kind: 'not-in-staging' }
  | { kind: 'failed'; detail: string };

const Clause: React.FC<{ label: string; text: string; emptyLabel: string }> = ({ label, text, emptyLabel }) => (
  <div data-staging-review-clause={label}>
    <p className="text-[10px] font-bold uppercase tracking-wide text-[var(--fg-muted)] mb-0.5">{label}</p>
    <p className={`text-xs leading-relaxed whitespace-pre-wrap ${text.trim() ? 'text-[var(--fg-primary)]' : 'text-[var(--fg-muted)] italic'}`}>
      {text.trim() ? text : emptyLabel}
    </p>
  </div>
);

const StagingReviewPanel: React.FC<StagingReviewPanelProps> = ({ subject, onRecorded, onNotInStaging }) => {
  const { t } = useI18n();
  const editable = canEditStagingReview(subject.lifecycle);
  const verdict = subject.verdict;
  const status = stagingReviewStatusOf(subject.lifecycle, verdict);
  // 表单从已有结论预填；同一条目内提交失败时保留用户已填的内容（父组件以 key=subject.id 重置）。
  const [outcome, setOutcome] = useState<StagingReviewOutcome | null>(verdict?.outcome ?? null);
  const [notes, setNotes] = useState<string>(verdict?.notes ?? '');
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<SubmitMessage | null>(null);

  const notesLength = stagingReviewNotesLength(notes);
  const notesWithinLimit = isStagingReviewNotesWithinLimit(notes);
  const canSubmit = canSubmitStagingReview({ lifecycle: subject.lifecycle, outcome, notes, submitting });
  const locations = subject.sources.map(parseSourceRef);
  const deadline = useStagingDeadline(subject.id, subject.stagingDeadline);

  const handleSubmit = async () => {
    // 二次防线：按钮已按同一条件禁用；这里保证超长备注不会被提交后静默截短。
    if (!canSubmit || outcome === null) {
      console.warn('[stagingReview] submit blocked by precondition', { id: subject.id, outcome, notesLength, editable, submitting });
      return;
    }
    setSubmitting(true);
    setMessage(null);
    const result = await api.submitStagingReview(subject.id, { outcome, notes });
    if (result.status === 'recorded') {
      // 回读服务端记录的结论（复核人、复核时间以后端为准）；回读失败时用本地提交值兜底并告警。
      let recorded: StagingReviewVerdict = { outcome, reviewer: null, notes: notes.trim() ? notes : '', reviewedAt: Date.now() };
      try {
        const entry = await api.knowledgeGet(subject.id);
        const serverVerdict = entry ? stagingReviewVerdictOf(entry) : null;
        if (serverVerdict) {
          recorded = serverVerdict;
        } else {
          console.warn('[stagingReview] read-back after submit returned no stats.stagingReview; using local verdict', { id: subject.id });
        }
      } catch (err: unknown) {
        console.warn('[stagingReview] read-back after submit failed; using local verdict', { id: subject.id, err });
      }
      setSubmitting(false);
      setNotes(recorded.notes);
      setMessage({ kind: 'success' });
      notify(t('stagingReview.submitSuccess'), { title: t('stagingReview.submitSuccess') });
      onRecorded(subject.id, recorded);
      return;
    }
    setSubmitting(false);
    if (result.status === 'not-in-staging') {
      // 不显示成功；提示后让父组件刷新列表与队列。
      setMessage({ kind: 'not-in-staging' });
      notify(t('stagingReview.submitNotInStaging'), { title: t('stagingReview.panelTitle'), type: 'error' });
      onNotInStaging(subject.id);
      return;
    }
    // 网络或服务错误：显示失败，保留已选结论与备注，状态不变。
    setMessage({ kind: 'failed', detail: result.message || t('stagingReview.unknownError') });
  };

  return (
    <section
      className="rounded-xl border border-blue-500/30 bg-blue-500/5 p-3 space-y-3"
      data-staging-review-panel={subject.id}
      aria-label={t('stagingReview.panelTitle')}
    >
      <div className="flex flex-wrap items-center gap-2">
        <ClipboardCheck size={14} className="text-blue-600 dark:text-blue-400" />
        <h3 className="text-sm font-bold text-[var(--fg-primary)]">{t('stagingReview.panelTitle')}</h3>
        {status && <StagingReviewStatusBadge status={status} />}
        <span
          className="text-[11px] text-[var(--fg-muted)]"
          data-staging-review-deadline={deadline.state.status === 'ok' ? deadline.state.value : deadline.state.status}
        >
          {t('stagingReview.deadline')}：
          {deadline.state.status === 'loading' && t('stagingReview.deadlineLoading')}
          {deadline.state.status === 'ok' && (formatTimestamp(deadline.state.value) || t('stagingReview.noDeadline'))}
          {deadline.state.status === 'failed' && (
            <span role="alert" className="text-red-700 dark:text-red-400">
              {t('stagingReview.deadlineFailed')}
              {' '}
              <button type="button" onClick={deadline.retry} className="underline font-bold">{t('stagingReview.retry')}</button>
            </span>
          )}
        </span>
      </div>

      <p className="text-[11px] leading-relaxed text-[var(--fg-secondary)]" data-staging-review-effect-note>
        {t('stagingReview.effectNote')}
      </p>

      {/* 四段断言 */}
      <div className="grid grid-cols-1 gap-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-default)] p-3">
        <Clause label={t('stagingReview.whenClause')} text={subject.whenClause} emptyLabel={t('stagingReview.clauseEmpty')} />
        <Clause label={t('stagingReview.doClause')} text={subject.doClause} emptyLabel={t('stagingReview.clauseEmpty')} />
        <Clause label={t('stagingReview.dontClause')} text={subject.dontClause} emptyLabel={t('stagingReview.clauseEmpty')} />
        <div data-staging-review-clause={t('stagingReview.coreCode')}>
          <p className="text-[10px] font-bold uppercase tracking-wide text-[var(--fg-muted)] mb-0.5">{t('stagingReview.coreCode')}</p>
          {subject.coreCode.trim() ? (
            <CodeBlock code={subject.coreCode} language={subject.language === 'objc' ? 'objectivec' : subject.language} />
          ) : (
            <p className="text-xs text-[var(--fg-muted)] italic">{t('stagingReview.clauseEmpty')}</p>
          )}
        </div>
      </div>

      {/* 引用位置与内嵌源码 */}
      <div className="space-y-2">
        <p className="text-[11px] font-bold text-[var(--fg-secondary)]">{t('stagingReview.sourcesTitle', { count: locations.length })}</p>
        {locations.length === 0 && <p className="text-[11px] text-[var(--fg-muted)]">{t('stagingReview.sourcesEmpty')}</p>}
        {locations.map((location, index) => (
          <SourceRefView key={`${index}:${location.raw}`} location={location} t={t} />
        ))}
      </div>

      {/* 已记录的结论（服务端 stats.stagingReview） */}
      {verdict && (
        <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-3 space-y-1" data-staging-review-verdict={verdict.outcome}>
          <p className="text-[11px] font-bold text-[var(--fg-secondary)]">{t('stagingReview.currentVerdict')}</p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--fg-secondary)]">
            <StagingReviewStatusBadge status={verdict.outcome} withLabel={false} />
            {verdict.reviewer && <span>{t('stagingReview.reviewer')}：{verdict.reviewer}</span>}
            <span>{t('stagingReview.reviewedAt')}：{formatTimestamp(verdict.reviewedAt) || t('stagingReview.reviewedAtUnknown')}</span>
          </div>
          <p className="text-xs whitespace-pre-wrap break-words text-[var(--fg-primary)]">
            <span className="text-[var(--fg-muted)]">{t('stagingReview.notesLabel')}：</span>
            {verdict.notes || t('stagingReview.notesNone')}
          </p>
        </div>
      )}

      {/* 结论表单：只在暂存期内出现；离开暂存期后只读 */}
      {editable ? (
        <div className="space-y-2">
          <p className="text-[11px] text-[var(--fg-muted)]">{t('stagingReview.editHint')}</p>
          <div className="flex items-center gap-2" role="radiogroup" aria-label={t('stagingReview.outcomeLabel')}>
            <span className="text-[11px] font-bold text-[var(--fg-secondary)]">{t('stagingReview.outcomeLabel')}</span>
            {(['pass', 'fail'] as const).map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={outcome === value}
                disabled={submitting}
                onClick={() => setOutcome(value)}
                className={`flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors ${
                  outcome === value
                    ? value === 'pass'
                      ? 'bg-emerald-600 text-white border-emerald-600'
                      : 'bg-red-600 text-white border-red-600'
                    : 'bg-[var(--bg-surface)] text-[var(--fg-secondary)] border-[var(--border-default)] hover:border-[var(--border-emphasis)]'
                }`}
              >
                {value === 'pass' ? <CheckCircle2 size={12} /> : <XCircle size={12} />}
                {value === 'pass' ? t('stagingReview.outcomePass') : t('stagingReview.outcomeFail')}
              </button>
            ))}
          </div>
          <div>
            <label className="block text-[11px] font-bold text-[var(--fg-secondary)] mb-1" htmlFor={`staging-review-notes-${subject.id}`}>
              {t('stagingReview.notesLabel')}
            </label>
            <textarea
              id={`staging-review-notes-${subject.id}`}
              value={notes}
              disabled={submitting}
              onChange={(event) => setNotes(event.target.value)}
              placeholder={t('stagingReview.notesPlaceholder')}
              rows={3}
              aria-invalid={!notesWithinLimit}
              className={`w-full rounded-lg border px-2.5 py-2 text-xs bg-[var(--bg-surface)] text-[var(--fg-primary)] ${notesWithinLimit ? 'border-[var(--border-default)]' : 'border-red-500'}`}
            />
            <div className="flex items-center justify-between gap-2 text-[10px]">
              {notesWithinLimit ? (
                <span />
              ) : (
                <span role="alert" className="text-red-600 dark:text-red-400" data-staging-review-notes-too-long>
                  {t('stagingReview.notesTooLong', { max: STAGING_REVIEW_NOTES_MAX, count: notesLength })}
                </span>
              )}
              <span className={notesWithinLimit ? 'text-[var(--fg-muted)]' : 'text-red-600 dark:text-red-400 font-bold'}>
                {t('stagingReview.notesCounter', { count: notesLength, max: STAGING_REVIEW_NOTES_MAX })}
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => { void handleSubmit(); }}
              disabled={!canSubmit}
              className={`flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-bold border transition-colors ${
                canSubmit
                  ? 'text-white bg-blue-600 border-blue-600 hover:bg-blue-700'
                  : 'text-[var(--fg-muted)] bg-[var(--bg-subtle)] border-[var(--border-default)] cursor-not-allowed'
              }`}
            >
              {submitting ? <Loader2 size={12} className="animate-spin" /> : <ClipboardCheck size={12} />}
              {submitting ? t('stagingReview.submitting') : verdict ? t('stagingReview.resubmit') : t('stagingReview.submit')}
            </button>
          </div>
        </div>
      ) : (
        <p className="flex items-center gap-1.5 text-[11px] text-[var(--fg-muted)]" data-staging-review-readonly>
          <Lock size={12} />
          {t('stagingReview.readOnlyNote')}
        </p>
      )}

      {message?.kind === 'success' && (
        <p role="status" aria-live="polite" className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400" data-staging-review-message="success">
          {t('stagingReview.submitSuccess')}
        </p>
      )}
      {message?.kind === 'not-in-staging' && (
        <p role="alert" aria-live="assertive" className="text-[11px] font-bold text-amber-700 dark:text-amber-400" data-staging-review-message="not-in-staging">
          {t('stagingReview.submitNotInStaging')}
        </p>
      )}
      {message?.kind === 'failed' && (
        <p role="alert" aria-live="assertive" className="text-[11px] font-bold text-red-700 dark:text-red-400" data-staging-review-message="failed">
          {t('stagingReview.submitFailed', { message: message.detail })}
        </p>
      )}
    </section>
  );
};

export default StagingReviewPanel;
