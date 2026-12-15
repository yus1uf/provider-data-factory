import { Inject, Injectable } from '@nestjs/common';
import { Collection, Db } from 'mongodb';
import { LEDGER_COLLECTIONS } from '../catalog/catalog.indexes';
import type { QuarantineStore, RunStore } from '../core/ports/run-store.port';
import {
  BatchCounters,
  BatchJob,
  BatchRecord,
  BatchTimings,
  QuarantineEntry,
  Run,
  RunStatus,
  RunSummary,
  SourceCursor,
  TERMINAL_RUN_STATUSES,
} from '../core/run/run.model';
import { DOMAIN_DB } from '../infrastructure/mongo/mongo.module';
import { DUPLICATE_KEY, mongoCall } from '../infrastructure/mongo/mongo-errors';

type RunDoc = Omit<Run, 'runId'> & { _id: string };
type BatchDoc = Omit<BatchRecord, 'batchId'> & { _id: string };
type QuarantineDoc = Omit<QuarantineEntry, 'id'> & { _id: string };

const fromRunDoc = ({ _id, ...rest }: RunDoc): Run => ({ runId: _id, ...rest });
const fromBatchDoc = ({ _id, ...rest }: BatchDoc): BatchRecord => ({ batchId: _id, ...rest });
const fromQuarantineDoc = ({ _id, ...rest }: QuarantineDoc): QuarantineEntry => ({ id: _id, ...rest });

@Injectable()
export class MongoRunStore implements RunStore {
  private readonly runs: Collection<RunDoc>;
  private readonly batches: Collection<BatchDoc>;

  constructor(@Inject(DOMAIN_DB) db: Db) {
    this.runs = db.collection<RunDoc>(LEDGER_COLLECTIONS.runs);
    this.batches = db.collection<BatchDoc>(LEDGER_COLLECTIONS.batches);
  }

  async create(run: Run): Promise<void> {
    const { runId, ...rest } = run;
    await mongoCall('create run', { runId }, () => this.runs.insertOne({ _id: runId, ...rest }));
  }

  async get(runId: string): Promise<Run | null> {
    const doc = await mongoCall('get run', { runId }, () => this.runs.findOne({ _id: runId }));
    return doc ? fromRunDoc(doc) : null;
  }

  async markRunning(runId: string, at: Date): Promise<void> {
    await mongoCall('mark run running', { runId }, () =>
      this.runs.updateOne({ _id: runId, status: 'queued' }, { $set: { status: 'running', startedAt: at } }),
    );
  }

  async saveCursor(runId: string, source: string, cursor: SourceCursor): Promise<void> {
    await mongoCall('save dispatch cursor', { runId, source }, () =>
      this.runs.updateOne({ _id: runId }, { $set: { [`dispatch.cursors.${source}`]: cursor } }),
    );
  }

  async markDispatched(runId: string, totalBatches: number, at: Date): Promise<void> {
    await mongoCall('mark run dispatched', { runId }, () =>
      this.runs.updateOne(
        { _id: runId },
        { $set: { 'dispatch.done': true, 'dispatch.totalBatches': totalBatches, dispatchedAt: at } },
      ),
    );
  }

  async finish(
    runId: string,
    status: RunStatus,
    patch: { summary?: RunSummary; errorSample?: QuarantineEntry[]; failure?: string | null },
    at: Date,
  ): Promise<boolean> {
    const res = await mongoCall('finish run', { runId }, () =>
      this.runs.updateOne(
        { _id: runId, status: { $nin: [...TERMINAL_RUN_STATUSES] } },
        { $set: { status, finishedAt: at, ...patch } },
      ),
    );
    return res.modifiedCount === 1;
  }

  async registerBatch(batch: BatchJob, at: Date): Promise<void> {
    const { batchId, ...rest } = batch;
    try {
      await this.batches.insertOne({
        _id: batchId,
        ...rest,
        status: 'pending',
        attempts: 0,
        counters: null,
        timings: null,
        error: null,
        enqueuedAt: at,
        finishedAt: null,
      });
    } catch (e) {
      if ((e as { code?: number }).code === DUPLICATE_KEY) return; // re-dispatch after a crash
      await mongoCall('register batch', { batchId }, () => Promise.reject(e));
    }
  }

  async getBatch(batchId: string): Promise<BatchRecord | null> {
    const doc = await mongoCall('get batch', { batchId }, () => this.batches.findOne({ _id: batchId }));
    return doc ? fromBatchDoc(doc) : null;
  }

  async completeBatch(
    batchId: string,
    counters: BatchCounters,
    timings: BatchTimings,
    attempts: number,
    at: Date,
  ): Promise<boolean> {
    const res = await mongoCall('complete batch', { batchId }, () =>
      this.batches.updateOne(
        { _id: batchId, status: 'pending' },
        { $set: { status: 'completed', counters, timings, attempts, finishedAt: at, error: null } },
      ),
    );
    return res.modifiedCount === 1;
  }

  async deadLetterBatch(batchId: string, error: string, attempts: number, at: Date): Promise<boolean> {
    const res = await mongoCall('dead-letter batch', { batchId }, () =>
      this.batches.updateOne(
        { _id: batchId, status: 'pending' },
        { $set: { status: 'dead_lettered', error, attempts, finishedAt: at } },
      ),
    );
    return res.modifiedCount === 1;
  }

  async countTerminalBatches(runId: string): Promise<number> {
    return mongoCall('count terminal batches', { runId }, () =>
      this.batches.countDocuments({ runId, status: { $in: ['completed', 'dead_lettered'] } }),
    );
  }

  async *streamBatches(runId: string): AsyncIterable<BatchRecord> {
    const cursor = this.batches.find({ runId }).sort({ _id: 1 });
    try {
      for await (const doc of cursor) yield fromBatchDoc(doc);
    } finally {
      await cursor.close();
    }
  }
}

@Injectable()
export class MongoQuarantineStore implements QuarantineStore {
  private readonly entries: Collection<QuarantineDoc>;

  constructor(@Inject(DOMAIN_DB) db: Db) {
    this.entries = db.collection<QuarantineDoc>(LEDGER_COLLECTIONS.quarantine);
  }

  async record(entries: QuarantineEntry[]): Promise<void> {
    if (!entries.length) return;
    // Idempotent: the id is a hash of (run, source doc, path, stage, reason).
    // $setOnInsert keeps the first createdAt when a retried batch re-records.
    await mongoCall('record quarantine', { runId: entries[0].runId }, () =>
      this.entries.bulkWrite(
        entries.map(({ id, createdAt, ...rest }) => ({
          updateOne: {
            filter: { _id: id },
            update: { $set: rest, $setOnInsert: { createdAt } },
            upsert: true,
          },
        })),
        { ordered: false },
      ),
    );
  }

  async page(
    runId: string,
    opts: { page: number; pageSize: number; kind?: 'failed' | 'skipped' },
  ): Promise<{ items: QuarantineEntry[]; total: number }> {
    const filter = opts.kind ? { runId, kind: opts.kind } : { runId };
    const [docs, total] = await mongoCall('page quarantine', { runId }, () =>
      Promise.all([
        this.entries
          .find(filter)
          .sort({ kind: 1, sourceCollection: 1, sourceId: 1, _id: 1 })
          .skip((opts.page - 1) * opts.pageSize)
          .limit(opts.pageSize)
          .toArray(),
        this.entries.countDocuments(filter),
      ]),
    );
    return { items: docs.map(fromQuarantineDoc), total };
  }
}
