import { emptyTally } from '../ports/catalog-writer.port';
import type { BatchRecord } from './run.model';
import { summarise } from './summary';

const batch = (over: Partial<BatchRecord>): BatchRecord => ({
  batchId: 'b',
  runId: 'r',
  provider: 'xbyte',
  source: 'menus',
  collection: 'c',
  afterId: null,
  upToId: 'z',
  seq: 0,
  size: 10,
  status: 'completed',
  attempts: 1,
  counters: {
    read: 10,
    transformed: 30,
    written: 30,
    skipped: 1,
    failed: 1,
    merged: 2,
    writes: { ...emptyTally(), inserted: 30 },
    skippedReasons: [{ reason: 'provider: x', count: 1 }],
    failedReasons: [{ reason: 'menuItem: field mapping failed', count: 1 }],
    byEntity: { menuItem: 30 },
  },
  timings: { readMs: 1, transformMs: 2, writeMs: 3, totalMs: 6 },
  error: null,
  enqueuedAt: new Date(0),
  finishedAt: new Date(0),
  ...over,
});

describe('summarise', () => {
  it('derives totals and per-source counters from the batch ledger', () => {
    const s = summarise([batch({}), batch({ source: 'locations' })]);
    expect(s.totals).toMatchObject({ read: 20, transformed: 60, written: 60, skipped: 2, failed: 2 });
    expect(s.bySource.menus.read).toBe(10);
    expect(s.totals.failedReasons).toEqual([{ reason: 'menuItem: field mapping failed', count: 2 }]);
    expect(s.batches).toEqual({ total: 2, completed: 2, deadLettered: 0, pending: 0 });
  });

  it('counts a dead-lettered batch as read + failed so totals reconcile with what was dispatched', () => {
    const s = summarise([batch({}), batch({ status: 'dead_lettered', counters: null, size: 7 })]);
    expect(s.totals.read).toBe(17);
    expect(s.totals.failed).toBe(8);
    expect(s.batches.deadLettered).toBe(1);
  });

  it('ignores pending batches in counters but reports them', () => {
    const s = summarise([batch({ status: 'pending', counters: null })]);
    expect(s.totals.read).toBe(0);
    expect(s.batches.pending).toBe(1);
  });
});
