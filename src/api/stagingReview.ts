/**
 * stagingReview — 暂存（staging）Recipe 复核的三个后端接口与纯函数归一化。
 *
 * 后端来源（Alembic，均未登记进路由契约表，因此请求 / 响应形状在 Dashboard 本地声明）：
 *  - GET  /api/v1/knowledge/staging-review-queue → { success, data: { queue, count } }
 *    只列出 lifecycle 为 staging 且尚无 pass/fail 结论的条目，最旧优先。
 *  - POST /api/v1/knowledge/:id/staging-review   → 成功 { success, data: { id, outcome, recorded: true } }
 *    失败为手写的 { success: false, error: { message, code } }：
 *    400 VALIDATION_ERROR（outcome 非法），409 NOT_IN_STAGING（条目已不在暂存期）。
 *    Dashboard 不传 reviewer，由后端按请求来源记录。
 *  - GET  /api/v1/commands/files/read?path=       → { success, data: { content } }（整个文件文本）
 *    400 INVALID_FILE_PATH（绝对路径或越出项目根），404 NOT_FOUND（文件不存在）。
 *
 * 已记下的结论不走队列接口：它在知识条目自身的 stats.stagingReview（生成类型
 * KnowledgeStatsWire.stagingReview，可选；没复核过的条目不带它）。
 *
 * 归一化规则：后端输入先在本文件收束成封闭的 view model，再进入 UI 状态；
 * 组件不直接猜原始字段。所有降级分支都通过 console.warn 留下可诊断的日志。
 */

import { http } from './client';
import type { KnowledgeEntry } from '../types';

// ═══════════════════════════════════════════════════════
//  View models
// ═══════════════════════════════════════════════════════

/** 结论只有两种取值，与 Core StagingManager.recordReview 一致。 */
export type StagingReviewOutcome = 'pass' | 'fail';

/** 候选卡片 / 复核面板上显示的复核状态：待复核、已通过、未通过。 */
export type StagingReviewStatus = 'pending-review' | 'pass' | 'fail';

/** 已记录的复核结论（来自 stats.stagingReview）。 */
export interface StagingReviewVerdict {
  outcome: StagingReviewOutcome;
  reviewer: string | null;
  notes: string;
  /** 毫秒时间戳；后端写入时用 Date.now()。 */
  reviewedAt: number;
}

/** 队列接口返回的单个条目（Core StagingReviewQueueItem 的本地声明）。 */
export interface StagingReviewQueueItem {
  id: string;
  title: string;
  whenClause: string;
  doClause: string;
  dontClause: string;
  coreCode: string;
  sources: string[];
  /** 0 表示没有截止时间。 */
  stagingDeadline: number;
}

export interface StagingReviewQueue {
  queue: StagingReviewQueueItem[];
  count: number;
}

/**
 * 复核面板的统一输入：可以来自候选列表里的知识条目，也可以来自队列接口的条目
 * （“只看待复核”模式下队列与本地列表可能短暂不同步）。
 */
export interface StagingReviewSubject {
  id: string;
  title: string;
  lifecycle: string;
  whenClause: string;
  doClause: string;
  dontClause: string;
  coreCode: string;
  language: string;
  sources: string[];
  /**
   * 暂存截止时间（毫秒）。0 表示确实没有截止时间；null 表示当前来源给不出可信值，
   * 面板必须再读条目详情 GET /knowledge/:id 才能显示。
   * 实测：候选列表接口 GET /knowledge 对每个条目都返回 stagingDeadline 为 null，
   * 而复核队列与详情接口返回真实值，所以来自列表条目的 null 只能当作“未知”。
   */
  stagingDeadline: number | null;
  verdict: StagingReviewVerdict | null;
}

/** 引用位置的解析结果：只识别“路径”与“路径:行号”两种形态。 */
export interface SourceRefLocation {
  /** 原样保留的引用文本，用于界面显示。 */
  raw: string;
  /** 传给文件读取接口的项目内相对路径。 */
  path: string;
  /** 1 起算的行号；没有行号时为 null。 */
  line: number | null;
}

export type SourceFileReadFailureKind = 'invalid-path' | 'not-found' | 'failed';

export type SourceFileReadResult =
  | { status: 'ok'; content: string }
  | { status: 'failed'; kind: SourceFileReadFailureKind; message: string };

export type StagingReviewSubmitResult =
  | { status: 'recorded'; id: string; outcome: StagingReviewOutcome }
  /** 409 NOT_IN_STAGING：条目已不在暂存期，结论没有记录。 */
  | { status: 'not-in-staging'; message: string }
  /** 网络、服务或校验错误：结论没有记录，界面保留已填写的内容。 */
  | { status: 'failed'; httpStatus: number | null; code: string | null; message: string };

/** 备注上限与 Core recordReview 截断长度一致；超过时界面不允许提交，避免被静默截短。 */
export const STAGING_REVIEW_NOTES_MAX = 500;

// ═══════════════════════════════════════════════════════
//  Pure helpers
// ═══════════════════════════════════════════════════════

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function finiteNumberOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

/**
 * 归一化 stats.stagingReview。outcome 不是 pass/fail 时视为没有结论并告警，
 * 而不是猜测；reviewedAt 缺失时记为 0（界面显示为“时间未知”）。
 */
export function normalizeStagingReviewVerdict(value: unknown): StagingReviewVerdict | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (!isRecord(value) || (value.outcome !== 'pass' && value.outcome !== 'fail')) {
    console.warn('[stagingReview] ignoring malformed stats.stagingReview (expected outcome pass|fail)', value);
    return null;
  }
  return {
    outcome: value.outcome,
    reviewer: typeof value.reviewer === 'string' && value.reviewer.trim() ? value.reviewer : null,
    notes: stringOf(value.notes),
    reviewedAt: finiteNumberOf(value.reviewedAt),
  };
}

/** 读取条目已记录的复核结论（来源唯一：stats.stagingReview）。 */
export function stagingReviewVerdictOf(entry: Pick<KnowledgeEntry, 'stats'>): StagingReviewVerdict | null {
  return normalizeStagingReviewVerdict(entry.stats?.stagingReview);
}

/**
 * 候选卡片的复核状态：
 *  - staging 条目：无结论 → 待复核；pass → 已通过；fail → 未通过。
 *  - 已离开暂存期但带结论（例如到期回滚为 pending）：显示最后一次结论（只读）。
 *  - 其余条目：null，不显示复核状态。
 */
export function stagingReviewStatusOf(
  lifecycle: string | undefined,
  verdict: StagingReviewVerdict | null,
): StagingReviewStatus | null {
  if (verdict) {
    return verdict.outcome;
  }
  return lifecycle === 'staging' ? 'pending-review' : null;
}

/** 只有暂存期内的条目可以记录或修改结论；离开暂存期后只读回显。 */
export function canEditStagingReview(lifecycle: string | undefined): boolean {
  return lifecycle === 'staging';
}

/** 备注是否在上限内；按字符（码点）计数，与界面上的计数一致。 */
export function stagingReviewNotesLength(notes: string): number {
  return Array.from(notes).length;
}

export function isStagingReviewNotesWithinLimit(notes: string): boolean {
  return stagingReviewNotesLength(notes) <= STAGING_REVIEW_NOTES_MAX;
}

/** 提交前置条件：在暂存期、已选结论、备注不超过 500 字符、没有正在进行的提交。 */
export function canSubmitStagingReview(input: {
  lifecycle: string | undefined;
  outcome: StagingReviewOutcome | null;
  notes: string;
  submitting: boolean;
}): boolean {
  return canEditStagingReview(input.lifecycle)
    && (input.outcome === 'pass' || input.outcome === 'fail')
    && isStagingReviewNotesWithinLimit(input.notes)
    && !input.submitting;
}

/**
 * 解析引用位置。“路径:行号”（行号为正整数）解析出行号；其他形态一律当作只有路径，
 * 原样传给文件读取接口并原样显示，不报错。
 */
export function parseSourceRef(raw: string): SourceRefLocation {
  const trimmed = raw.trim();
  const match = /^(.+?):(\d+)$/.exec(trimmed);
  if (match) {
    const line = Number(match[2]);
    if (Number.isSafeInteger(line) && line >= 1) {
      return { raw: trimmed, path: match[1], line };
    }
  }
  return { raw: trimmed, path: trimmed, line: null };
}

/** 从知识条目构造复核面板输入；sources 取自 reasoning.sources（与队列接口同源）。 */
export function stagingReviewSubjectFromEntry(entry: KnowledgeEntry): StagingReviewSubject {
  return {
    id: entry.id,
    title: entry.title || entry.id,
    lifecycle: entry.lifecycle,
    whenClause: stringOf(entry.whenClause),
    doClause: stringOf(entry.doClause),
    dontClause: stringOf(entry.dontClause),
    coreCode: stringOf(entry.coreCode),
    language: stringOf(entry.language),
    sources: stringList(entry.reasoning?.sources),
    // 列表条目的 null 不代表“没有截止时间”，保留为未知，由面板读详情确定。
    stagingDeadline: typeof entry.stagingDeadline === 'number' && Number.isFinite(entry.stagingDeadline)
      ? entry.stagingDeadline
      : null,
    verdict: stagingReviewVerdictOf(entry),
  };
}

/**
 * 从条目详情接口（GET /knowledge/:id）读取的截止时间：详情返回的是真实值，
 * 此处的 null / 缺失才表示确实没有截止时间，统一为 0。
 */
export function stagingDeadlineFromDetail(entry: Pick<KnowledgeEntry, 'stagingDeadline'> | null | undefined): number {
  const value = entry?.stagingDeadline;
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/** 队列条目一定处于 staging 且尚无结论。 */
export function stagingReviewSubjectFromQueueItem(item: StagingReviewQueueItem, language = ''): StagingReviewSubject {
  return {
    id: item.id,
    title: item.title || item.id,
    lifecycle: 'staging',
    whenClause: item.whenClause,
    doClause: item.doClause,
    dontClause: item.dontClause,
    coreCode: item.coreCode,
    language,
    sources: item.sources,
    stagingDeadline: item.stagingDeadline,
    verdict: null,
  };
}

/** 队列接口响应归一化：丢弃没有 id 的条目并告警，保留后端顺序（最旧优先）。 */
export function normalizeStagingReviewQueueResponse(body: unknown): StagingReviewQueue {
  const data = isRecord(body) && isRecord(body.data) ? body.data : null;
  if (!data || !Array.isArray(data.queue)) {
    console.warn('[stagingReview] staging-review-queue response has no data.queue array; treating as empty', body);
    return { queue: [], count: 0 };
  }
  const queue: StagingReviewQueueItem[] = [];
  for (const raw of data.queue) {
    if (!isRecord(raw) || typeof raw.id !== 'string' || !raw.id) {
      console.warn('[stagingReview] dropping staging-review-queue item without id', raw);
      continue;
    }
    queue.push({
      id: raw.id,
      title: stringOf(raw.title),
      whenClause: stringOf(raw.whenClause),
      doClause: stringOf(raw.doClause),
      dontClause: stringOf(raw.dontClause),
      coreCode: stringOf(raw.coreCode),
      sources: stringList(raw.sources),
      stagingDeadline: finiteNumberOf(raw.stagingDeadline),
    });
  }
  return { queue, count: queue.length };
}

/** 从 axios 风格错误中读取 HTTP 状态与 { success: false, error: { message, code } }。 */
function readHttpFailure(err: unknown): { httpStatus: number | null; code: string | null; message: string } {
  const response = isRecord(err) && isRecord(err.response) ? err.response : null;
  const httpStatus = response && typeof response.status === 'number' ? response.status : null;
  const body = response && isRecord(response.data) ? response.data : null;
  const errorField = body ? body.error : undefined;
  let code: string | null = null;
  let message = '';
  if (isRecord(errorField)) {
    code = typeof errorField.code === 'string' ? errorField.code : null;
    message = stringOf(errorField.message);
  } else if (typeof errorField === 'string') {
    message = errorField;
  }
  if (!message && err instanceof Error) {
    message = err.message;
  }
  return { httpStatus, code, message };
}

/**
 * 提交失败分类：code 为 NOT_IN_STAGING（后端 409）→ not-in-staging；
 * 其余（网络断开、5xx、400 校验错误）→ failed。分类结果写入日志，便于对照后端返回。
 */
export function classifyStagingReviewSubmitError(err: unknown): StagingReviewSubmitResult {
  const failure = readHttpFailure(err);
  if (failure.code === 'NOT_IN_STAGING' || (failure.httpStatus === 409 && failure.code === null)) {
    console.warn('[stagingReview] submit rejected: entry is no longer in staging', failure);
    return { status: 'not-in-staging', message: failure.message };
  }
  console.warn('[stagingReview] submit failed', failure);
  return { status: 'failed', httpStatus: failure.httpStatus, code: failure.code, message: failure.message };
}

/** 文件读取失败分类：400 INVALID_FILE_PATH、404 NOT_FOUND、其余为 failed。 */
export function classifySourceFileReadError(err: unknown): SourceFileReadResult {
  const failure = readHttpFailure(err);
  let kind: SourceFileReadFailureKind = 'failed';
  if (failure.code === 'INVALID_FILE_PATH' || failure.httpStatus === 400) {
    kind = 'invalid-path';
  } else if (failure.code === 'NOT_FOUND' || failure.httpStatus === 404) {
    kind = 'not-found';
  }
  console.warn('[stagingReview] source file read failed', { kind, ...failure });
  return { status: 'failed', kind, message: failure.message };
}

// ═══════════════════════════════════════════════════════
//  HTTP calls
// ═══════════════════════════════════════════════════════

export const stagingReviewApi = {
  /** 读取复核队列（只含尚无结论的暂存条目，最旧优先）。 */
  async getStagingReviewQueue(): Promise<StagingReviewQueue> {
    const res = await http.get('/knowledge/staging-review-queue');
    return normalizeStagingReviewQueueResponse(res.data);
  },

  /**
   * 提交复核结论。只发送 outcome 与可选 notes，不发送 reviewer。
   * 失败不抛出，而是归一化为 not-in-staging / failed，由面板决定提示与后续刷新。
   */
  async submitStagingReview(
    id: string,
    input: { outcome: StagingReviewOutcome; notes: string },
  ): Promise<StagingReviewSubmitResult> {
    const body: { outcome: StagingReviewOutcome; notes?: string } = { outcome: input.outcome };
    if (input.notes.trim()) {
      body.notes = input.notes;
    }
    try {
      const res = await http.post(`/knowledge/${encodeURIComponent(id)}/staging-review`, body);
      const data = isRecord(res.data) && isRecord(res.data.data) ? res.data.data : null;
      if (!data || data.recorded !== true) {
        console.warn('[stagingReview] submit response did not confirm recorded: true', res.data);
        return { status: 'failed', httpStatus: res.status, code: null, message: '' };
      }
      return { status: 'recorded', id, outcome: input.outcome };
    } catch (err: unknown) {
      return classifyStagingReviewSubmitError(err);
    }
  },

  /** 读取项目内源码文件全文；失败归一化为 invalid-path / not-found / failed。 */
  async readProjectFile(path: string): Promise<SourceFileReadResult> {
    try {
      const res = await http.get('/commands/files/read', { params: { path } });
      const data = isRecord(res.data) && isRecord(res.data.data) ? res.data.data : null;
      if (!data || typeof data.content !== 'string') {
        console.warn('[stagingReview] files/read response has no data.content string', { path });
        return { status: 'failed', kind: 'failed', message: '' };
      }
      return { status: 'ok', content: data.content };
    } catch (err: unknown) {
      return classifySourceFileReadError(err);
    }
  },
};
