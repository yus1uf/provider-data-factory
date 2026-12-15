import type { EntityKind } from '../model/canonical';
import type { ReasonCount, Rejection, TransformCounters } from '../pipeline/pipeline.types';
import type { WriteTally } from '../ports/catalog-writer.port';

export type RunStatus = 'queued' | 'running' | 'completed' | 'completed_with_errors' | 'failed';
export const TERMINAL_RUN_STATUSES: readonly RunStatus[] = ['completed', 'completed_with_errors', 'failed'];

export interface RunOptions {
  provider: string;
  /** Logical source names to process; all of the provider's sources by default. */
  sources: string[];
  /** Max documents per source (null = all). */
  limit: number | null;
  batchSize: number;
}

/** Dispatcher checkpoint per source: lets a killed dispatcher resume exactly. */
export interface SourceCursor {
  /** Last source _id already enqueued (exclusive lower bound of the next batch). */
  lastId: string | null;
  nextSeq: number;
  dispatchedDocs: number;
  done: boolean;
}

export interface Run {
  runId: string;
  status: RunStatus;
  options: RunOptions;
  createdAt: Date;
  startedAt: Date | null;
  dispatchedAt: Date | null;
  finishedAt: Date | null;
  dispatch: { done: boolean; totalBatches: number; cursors: Record<string, SourceCursor> };
  summary: RunSummary | null;
  errorSample: QuarantineEntry[];
  failure: string | null;
}

export type BatchStatus = 'pending' | 'completed' | 'dead_lettered';

/** One unit of work: a contiguous _id range of one source collection. */
export interface BatchJob {
  batchId: string;
  runId: string;
  provider: string;
  source: string;
  collection: string;
  /** Exclusive lower bound (null = from the start). */
  afterId: string | null;
  /** Inclusive upper bound. */
  upToId: string;
  seq: number;
  size: number;
}

export interface BatchCounters extends TransformCounters {
  /** Records accepted by the store (inserted + updated + unchanged). */
  written: number;
  writes: WriteTally;
}

export interface BatchTimings {
  readMs: number;
  transformMs: number;
  writeMs: number;
  totalMs: number;
}

export interface BatchRecord extends BatchJob {
  status: BatchStatus;
  attempts: number;
  counters: BatchCounters | null;
  timings: BatchTimings | null;
  error: string | null;
  enqueuedAt: Date;
  finishedAt: Date | null;
}

export interface StageCounters {
  read: number;
  transformed: number;
  written: number;
  skipped: number;
  failed: number;
  merged: number;
  writes: WriteTally;
  skippedReasons: ReasonCount[];
  failedReasons: ReasonCount[];
  byEntity: Partial<Record<EntityKind, number>>;
}

export interface RunSummary {
  totals: StageCounters;
  bySource: Record<string, StageCounters>;
  batches: { total: number; completed: number; deadLettered: number; pending: number };
  timings: { readMs: number; transformMs: number; writeMs: number; batchMsMax: number };
}

export interface QuarantineEntry extends Rejection {
  /** Deterministic id: re-processing a batch never duplicates an entry. */
  id: string;
  runId: string;
  batchId: string;
  jobId: string;
  provider: string;
  createdAt: Date;
}
