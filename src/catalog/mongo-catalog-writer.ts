import { Inject, Injectable } from '@nestjs/common';
import { AnyBulkWriteOperation, Db, Document, MongoBulkWriteError, MongoServerError } from 'mongodb';
import { DependencyError } from '../core/errors';
import { CatalogWriter, emptyTally, WriteOp, WriteReport, WriteTally } from '../core/ports/catalog-writer.port';
import { DOMAIN_DB } from '../infrastructure/mongo/mongo.module';
import { DUPLICATE_KEY, mongoCall } from '../infrastructure/mongo/mongo-errors';

type Guard = NonNullable<WriteOp['guard']>;

/** Matches documents whose stored version at `path` is strictly older than the guard. */
export function olderThan(path: string, g: { observedAt: Date; sourceId: string }) {
  return {
    $or: [
      { [`${path}.observedAt`]: { $lt: g.observedAt } },
      { [`${path}.observedAt`]: g.observedAt, [`${path}.sourceId`]: { $lt: g.sourceId } },
    ],
  };
}

/** Matches when the write may apply: nothing stored yet, older, or the very same version (replay). */
export function acceptsWrite(g: Guard) {
  return {
    $or: [
      { [g.path]: { $exists: false } },
      { [`${g.path}.observedAt`]: { $lt: g.observedAt } },
      { [`${g.path}.observedAt`]: g.observedAt, [`${g.path}.sourceId`]: { $lte: g.sourceId } },
    ],
  };
}

export function toUpdate(op: WriteOp): AnyBulkWriteOperation<Document> {
  const update: Record<string, unknown> = {};
  if (Object.keys(op.set).length) update.$set = op.set;
  if (op.setOnInsert && Object.keys(op.setOnInsert).length) update.$setOnInsert = op.setOnInsert;
  if (op.min && Object.keys(op.min).length) update.$min = op.min;
  if (op.max && Object.keys(op.max).length) update.$max = op.max;
  const filter = op.guard ? { ...op.key, ...acceptsWrite(op.guard) } : { ...op.key };
  return { updateOne: { filter, update, upsert: true } };
}

const isDupKey = (e: unknown) => (e as MongoServerError)?.code === DUPLICATE_KEY;

/**
 * Executes WriteOps as guarded, unordered bulk upserts.
 *
 * Idempotency: every write is an upsert on a unique natural key; replaying
 * the same op matches the same document and sets identical values.
 *
 * Order-independence: a guarded op only applies if its (observedAt, sourceId)
 * is >= the stored one. When it is older, the filter matches nothing, the
 * upsert tries to insert, and the unique index rejects it (E11000) — that is
 * how a stale write is detected. Because two workers can race to insert the
 * same new key, a duplicate-key failure is retried once before being
 * classified as stale.
 */
@Injectable()
export class MongoCatalogWriter implements CatalogWriter {
  constructor(@Inject(DOMAIN_DB) private readonly db: Db) {}

  async apply(ops: WriteOp[]): Promise<WriteReport> {
    const report: WriteReport = { total: emptyTally(), byCollection: {} };
    const parents = ops.filter((o) => o.snapshot?.role === 'parent');
    const children = ops.filter((o) => o.snapshot?.role === 'child');
    const plain = ops.filter((o) => !o.snapshot);

    await this.execute(plain, report);
    const parentOutcomes = await this.execute(parents, report);

    // Children of an accepted snapshot are live. Children of a STALE snapshot
    // are still written (guarded) but inactive: an item that only an older
    // snapshot listed must end up stored-and-inactive whether that snapshot
    // is processed before or after the newer one. This is what makes the
    // final state independent of processing order.
    const accepted = new Set(parents.filter((_, i) => parentOutcomes[i]).map((p) => p.snapshot!.snapshotId));
    const childOps = children.map((c) =>
      accepted.has(c.snapshot!.snapshotId) ? c : { ...c, set: { ...c.set, active: false } },
    );
    await this.execute(childOps, report);

    for (const parent of parents) await this.sweep(parent, report);
    return report;
  }

  /**
   * Deactivate children older than the parent's CURRENTLY STORED snapshot
   * (not necessarily this op's): if two snapshots of one outlet are applied
   * concurrently, whichever sweep runs last sees the newest snapshot, so no
   * interleaving can leave an outdated item active.
   */
  private async sweep(parent: WriteOp, report: WriteReport): Promise<void> {
    if (parent.snapshot?.role !== 'parent' || !parent.guard) return;
    const { collection, scope } = parent.snapshot.children;
    const guardPath = parent.guard.path;
    const stored = await mongoCall('read snapshot head', { collection: parent.collection }, () =>
      this.db.collection(parent.collection).findOne(parent.key, { projection: { [guardPath]: 1 } }),
    );
    const head = guardPath.split('.').reduce<any>((v, k) => v?.[k], stored);
    if (!head?.observedAt || !head?.sourceId) return;
    const res = await mongoCall('snapshot sweep', { collection, scope }, () =>
      this.db
        .collection(collection)
        .updateMany({ ...scope, active: true, ...olderThan('snapshot', head) }, { $set: { active: false } }),
    );
    this.add(report, collection, { deactivated: res.modifiedCount });
  }

  /** Returns, per op, whether it was applied (true) or rejected as stale (false). */
  private async execute(ops: WriteOp[], report: WriteReport): Promise<boolean[]> {
    const outcome = new Array<boolean>(ops.length).fill(true);
    const byCollection = new Map<string, number[]>();
    ops.forEach((op, i) => byCollection.set(op.collection, [...(byCollection.get(op.collection) ?? []), i]));

    for (const [collection, indexes] of byCollection) {
      const models = indexes.map((i) => toUpdate(ops[i]));
      let dupIndexes: number[] = [];
      try {
        const res = await this.db.collection(collection).bulkWrite(models, { ordered: false });
        this.addResult(report, collection, res);
      } catch (e) {
        if (!(e instanceof MongoBulkWriteError)) {
          throw new DependencyError('mongo', `bulk upsert into ${collection}: ${(e as Error).message}`, { collection }, e);
        }
        const errors = Array.isArray(e.writeErrors) ? e.writeErrors : [e.writeErrors];
        const fatal = errors.find((we) => we.code !== DUPLICATE_KEY);
        if (fatal) {
          throw new DependencyError('mongo', `bulk upsert into ${collection}: ${fatal.errmsg}`, { collection }, e);
        }
        this.addResult(report, collection, e.result);
        dupIndexes = errors.map((we) => we.index);
      }
      // Retry each duplicate-key loser once, individually: it either lost an
      // insert race (now matches and applies) or is genuinely stale.
      for (const local of dupIndexes) {
        const i = indexes[local];
        const { filter, update } = (models[local] as { updateOne: { filter: Document; update: Document } }).updateOne;
        try {
          const res = await this.db.collection(collection).updateOne(filter, update, { upsert: true });
          this.add(report, collection, {
            inserted: res.upsertedCount,
            updated: res.modifiedCount,
            unchanged: res.matchedCount - res.modifiedCount,
          });
        } catch (err) {
          if (!isDupKey(err)) {
            throw new DependencyError('mongo', `upsert into ${collection}: ${(err as Error).message}`, { collection }, err);
          }
          outcome[i] = false;
          this.add(report, collection, { stale: 1 });
        }
      }
    }
    return outcome;
  }

  private addResult(
    report: WriteReport,
    collection: string,
    res: { upsertedCount: number; matchedCount: number; modifiedCount: number },
  ) {
    this.add(report, collection, {
      inserted: res.upsertedCount,
      updated: res.modifiedCount,
      unchanged: res.matchedCount - res.modifiedCount,
    });
  }

  private add(report: WriteReport, collection: string, delta: Partial<WriteTally>) {
    const c = (report.byCollection[collection] ??= emptyTally());
    for (const [k, v] of Object.entries(delta) as [keyof WriteTally, number][]) {
      c[k] += v;
      report.total[k] += v;
    }
  }
}
