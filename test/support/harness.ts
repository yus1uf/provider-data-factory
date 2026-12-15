import { createHash } from 'crypto';
import { join } from 'path';
import { Logger } from '@nestjs/common';
import { BSON, Db, MongoClient } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { seedFile } from '../../scripts/seed-raw';
import { ensureIndexes } from '../../src/catalog/catalog.module';
import { MongoCatalogWriter } from '../../src/catalog/mongo-catalog-writer';
import { loadConfig } from '../../src/config/app-config';
import { TARGET_COLLECTIONS } from '../../src/core/model/entities';
import { ProviderRegistry } from '../../src/core/provider/provider-registry';
import { BatchProcessorService } from '../../src/factory/batch-processor.service';
import { DispatcherService } from '../../src/factory/dispatcher.service';
import { RunFinalizer } from '../../src/factory/run-finalizer.service';
import { ADAPTERS } from '../../src/providers/providers.module';
import { MongoQuarantineStore, MongoRunStore } from '../../src/runs/mongo-run-store';
import { RunsService } from '../../src/runs/runs.service';
import { MongoSourceReader } from '../../src/source/mongo-source-reader';
import { FIXTURE_DIR } from './fixtures';
import { InlineWorkQueue } from './inline-queue';

Logger.overrideLogger(false);

export class MongoEnv {
  private constructor(
    readonly server: MongoMemoryServer,
    readonly client: MongoClient,
  ) {}

  static async start(): Promise<MongoEnv> {
    const server = await MongoMemoryServer.create();
    const client = await MongoClient.connect(server.getUri());
    return new MongoEnv(server, client);
  }

  async stop() {
    await this.client.close();
    await this.server.stop();
  }

  /** A raw DB seeded from the fixtures through the real seed script. */
  async seedRaw(dbName: string): Promise<Db> {
    for (const name of ['locations', 'restaurants', 'menus']) {
      await seedFile(this.client, dbName, join(FIXTURE_DIR, `compero-xbyte.xbyte-raw-${name}.json`), true);
    }
    return this.client.db(dbName);
  }

  /** Wire the real services (Mongo adapters + pipeline) around an in-process queue. */
  async factory(rawDb: string, domainDb: string, opts: { batchSize?: number; order?: 'fifo' | 'lifo'; attempts?: number } = {}) {
    const config = loadConfig({
      MONGO_RAW_URI: this.server.getUri(),
      MONGO_RAW_DB: rawDb,
      MONGO_DOMAIN_URI: this.server.getUri(),
      MONGO_DOMAIN_DB: domainDb,
      REDIS_URL: 'redis://unused:6379',
      BATCH_SIZE: String(opts.batchSize ?? 2),
      CURSOR_BATCH_SIZE: '2',
      JOB_ATTEMPTS: String(opts.attempts ?? 3),
    });
    const raw = this.client.db(rawDb);
    const domain = this.client.db(domainDb);
    await ensureIndexes(domain);
    const registry = new ProviderRegistry(ADAPTERS);
    const runStore = new MongoRunStore(domain);
    const quarantine = new MongoQuarantineStore(domain);
    const reader = new MongoSourceReader(raw, config);
    const writer = new MongoCatalogWriter(domain);
    const queue = new InlineWorkQueue({ maxAttempts: config.JOB_ATTEMPTS, order: opts.order });
    const finalizer = new RunFinalizer(runStore, quarantine, config);
    const dispatcher = new DispatcherService(runStore, reader, queue, registry, finalizer);
    const processor = new BatchProcessorService(runStore, quarantine, reader, writer, registry, finalizer);
    queue.bind(dispatcher, processor);
    const runs = new RunsService(runStore, quarantine, queue, config, registry);
    return { config, raw, domain, runStore, quarantine, reader, writer, queue, dispatcher, processor, runs };
  }
}

/** Order-independent dump of the target collections (no _id, sorted by natural key). */
export async function catalogSnapshot(db: Db) {
  const out: Record<string, unknown[]> = {};
  for (const name of Object.values(TARGET_COLLECTIONS)) {
    const docs = await db.collection(name).find({}, { projection: { _id: 0 } }).toArray();
    // Field ORDER may legitimately differ (listing-first vs profile-first insert); values may not.
    out[name] = docs
      .map((d) => JSON.stringify(sortKeys(BSON.EJSON.serialize(d, { relaxed: false }))))
      .sort()
      .map((s) => JSON.parse(s));
  }
  return out;
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, sortKeys((v as Record<string, unknown>)[k])]),
    );
  }
  return v;
}

export async function rawFingerprint(db: Db): Promise<string> {
  const h = createHash('sha256');
  for (const name of (await db.listCollections().toArray()).map((c) => c.name).sort()) {
    for await (const d of db.collection(name).find().sort({ _id: 1 })) h.update(BSON.EJSON.stringify(d));
  }
  return h.digest('hex');
}
