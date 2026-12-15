import type { ReasonCount } from '../pipeline/pipeline.types';
import { emptyTally, WriteTally } from '../ports/catalog-writer.port';
import type { BatchRecord, RunSummary, StageCounters } from './run.model';

export const emptyCounters = (): StageCounters => ({
  read: 0,
  transformed: 0,
  written: 0,
  skipped: 0,
  failed: 0,
  merged: 0,
  writes: emptyTally(),
  skippedReasons: [],
  failedReasons: [],
  byEntity: {},
});

function addReasons(into: ReasonCount[], from: ReasonCount[]): ReasonCount[] {
  const m = new Map(into.map((r) => [r.reason, r.count]));
  for (const r of from) m.set(r.reason, (m.get(r.reason) ?? 0) + r.count);
  return [...m.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => a.reason.localeCompare(b.reason));
}

function addTally(a: WriteTally, b: WriteTally): WriteTally {
  return {
    inserted: a.inserted + b.inserted,
    updated: a.updated + b.updated,
    unchanged: a.unchanged + b.unchanged,
    stale: a.stale + b.stale,
    deactivated: a.deactivated + b.deactivated,
  };
}

export function addCounters(a: StageCounters, b: StageCounters): StageCounters {
  const byEntity = { ...a.byEntity };
  for (const [k, v] of Object.entries(b.byEntity)) {
    byEntity[k as keyof typeof byEntity] = (byEntity[k as keyof typeof byEntity] ?? 0) + (v ?? 0);
  }
  return {
    read: a.read + b.read,
    transformed: a.transformed + b.transformed,
    written: a.written + b.written,
    skipped: a.skipped + b.skipped,
    failed: a.failed + b.failed,
    merged: a.merged + b.merged,
    writes: addTally(a.writes, b.writes),
    skippedReasons: addReasons(a.skippedReasons, b.skippedReasons),
    failedReasons: addReasons(a.failedReasons, b.failedReasons),
    byEntity,
  };
}

/**
 * Run counters are DERIVED from batch records rather than incremented in
 * place. A batch retried after a crash rewrites its own record, so counts can
 * never be doubled by retries. Dead-lettered batches count their documents as
 * read + failed so totals always reconcile with what was dispatched.
 */
export function summarise(batches: Iterable<BatchRecord>): RunSummary {
  const summary: RunSummary = {
    totals: emptyCounters(),
    bySource: {},
    batches: { total: 0, completed: 0, deadLettered: 0, pending: 0 },
    timings: { readMs: 0, transformMs: 0, writeMs: 0, batchMsMax: 0 },
  };
  for (const b of batches) {
    summary.batches.total++;
    let c: StageCounters | null = null;
    if (b.status === 'completed' && b.counters) {
      summary.batches.completed++;
      c = b.counters;
    } else if (b.status === 'dead_lettered') {
      summary.batches.deadLettered++;
      c = {
        ...emptyCounters(),
        read: b.size,
        failed: b.size,
        failedReasons: [{ reason: 'dead-lettered: batch exhausted retries', count: b.size }],
      };
    } else {
      summary.batches.pending++;
    }
    if (c) {
      summary.totals = addCounters(summary.totals, c);
      summary.bySource[b.source] = addCounters(summary.bySource[b.source] ?? emptyCounters(), c);
    }
    if (b.timings) {
      summary.timings.readMs += b.timings.readMs;
      summary.timings.transformMs += b.timings.transformMs;
      summary.timings.writeMs += b.timings.writeMs;
      summary.timings.batchMsMax = Math.max(summary.timings.batchMsMax, b.timings.totalMs);
    }
  }
  return summary;
}
