import type {
  BatchCounters,
  BatchJob,
  BatchRecord,
  BatchTimings,
  QuarantineEntry,
  Run,
  RunStatus,
  RunSummary,
  SourceCursor,
} from '../run/run.model';

/** Persistence of runs and their batch ledger. */
export interface RunStore {
  create(run: Run): Promise<void>;
  get(runId: string): Promise<Run | null>;
  /** queued -> running; no-op if already running or terminal. */
  markRunning(runId: string, at: Date): Promise<void>;
  saveCursor(runId: string, source: string, cursor: SourceCursor): Promise<void>;
  markDispatched(runId: string, totalBatches: number, at: Date): Promise<void>;
  /** Transition to a terminal status only from a non-terminal one. Returns true if this call did it. */
  finish(
    runId: string,
    status: RunStatus,
    patch: { summary?: RunSummary; errorSample?: QuarantineEntry[]; failure?: string | null },
    at: Date,
  ): Promise<boolean>;

  /** Idempotent: inserting an existing batch id is a no-op. */
  registerBatch(batch: BatchJob, at: Date): Promise<void>;
  getBatch(batchId: string): Promise<BatchRecord | null>;
  /** pending -> completed. Returns false if the batch was already terminal. */
  completeBatch(batchId: string, counters: BatchCounters, timings: BatchTimings, attempts: number, at: Date): Promise<boolean>;
  /** pending -> dead_lettered. Returns false if the batch was already terminal. */
  deadLetterBatch(batchId: string, error: string, attempts: number, at: Date): Promise<boolean>;
  countTerminalBatches(runId: string): Promise<number>;
  streamBatches(runId: string): AsyncIterable<BatchRecord>;
}
export const RUN_STORE = Symbol('RUN_STORE');

export interface QuarantineStore {
  /** Idempotent upsert by entry id. */
  record(entries: QuarantineEntry[]): Promise<void>;
  page(runId: string, opts: { page: number; pageSize: number; kind?: 'failed' | 'skipped' }): Promise<{
    items: QuarantineEntry[];
    total: number;
  }>;
}
export const QUARANTINE_STORE = Symbol('QUARANTINE_STORE');
