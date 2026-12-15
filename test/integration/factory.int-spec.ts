import { ObjectId } from 'mongodb';
import { DependencyError } from '../../src/core/errors';
import { TARGET_COLLECTIONS } from '../../src/core/model/entities';
import { clone, loadRaw } from '../support/fixtures';
import { catalogSnapshot, MongoEnv, rawFingerprint } from '../support/harness';
import { SimulatedCrash } from '../support/inline-queue';

/**
 * Full pipeline against a real (ephemeral) MongoDB: seed script -> dispatcher
 * -> batch jobs -> transform -> guarded upserts -> ledger -> finalizer.
 * The queue is in-process (see InlineWorkQueue); BullMQ itself is exercised by
 * docker compose. Each test uses its own databases.
 */
describe('provider data factory (integration)', () => {
  let env: MongoEnv;
  let n = 0;
  const dbs = () => {
    n++;
    return { raw: `raw_${n}`, domain: `domain_${n}` };
  };

  beforeAll(async () => {
    env = await MongoEnv.start();
  });
  afterAll(async () => {
    await env?.stop();
  });

  async function runToCompletion(f: Awaited<ReturnType<MongoEnv['factory']>>, body = {}) {
    const run = await f.runs.create({ provider: 'xbyte', ...body });
    expect(await f.queue.drain()).toBe(true);
    return f.runs.get(run.runId);
  }

  it('builds the normalised model from the raw collections and accounts for every document', async () => {
    const { raw, domain } = dbs();
    const rawDb = await env.seedRaw(raw);
    const before = await rawFingerprint(rawDb);
    const f = await env.factory(raw, domain);

    const run = await runToCompletion(f);

    expect(run.status).toBe('completed');
    expect(run.summary!.totals).toMatchObject({ read: 9, failed: 0 });
    expect(run.summary!.bySource.locations.read).toBe(2);
    expect(run.summary!.bySource.menus.skippedReasons).toEqual([
      { reason: 'provider: This is not restaurant page (Talabat).', count: 1 },
    ]);

    const count = (c: string) => f.domain.collection(c).countDocuments();
    expect(await count(TARGET_COLLECTIONS.areas)).toBe(5); // 2 identical snapshots of 5 areas
    // Listings: al-zaab page 0 was fetched twice and returned DIFFERENT outlets (unstable
    // ranking: 18/18 re-fetched pages differ in the full sample) => union, never "latest page wins".
    // al-zaab {648607,603050,686934,626436,33368} + al-rowdah {648607,631960,36667} + 2 menu outlets.
    expect(await count(TARGET_COLLECTIONS.restaurants)).toBe(9);
    // 5 al-zaab edges + 3 al-rowdah edges + 2 menu (?aid=1280) edges; 648607 serves both areas
    expect(await count(TARGET_COLLECTIONS.restaurantAreas)).toBe(10);

    const menus = loadRaw('menus').filter((d) => d.payload.results?.length);
    const uniqueItems = new Set(
      menus.flatMap((d) => d.payload.results[0].category.flatMap((c: any) => c.items.map((i: any) => i.item_id))),
    );
    expect(await count(TARGET_COLLECTIONS.menuItems)).toBe(uniqueItems.size);

    // virtual-category rails became tags, never categories
    const tagged = await f.domain.collection(TARGET_COLLECTIONS.menuItems).find({ tags: { $ne: [] } }).toArray();
    expect(tagged.length).toBeGreaterThan(0);
    expect(tagged.every((i) => i.categoryKey !== null)).toBe(true);

    // the shared outlet serves both areas
    const shared = await f.domain
      .collection(TARGET_COLLECTIONS.restaurantAreas)
      .aggregate([{ $group: { _id: '$outletCode', areas: { $addToSet: '$areaId' } } }, { $match: { 'areas.1': { $exists: true } } }])
      .toArray();
    expect(shared).toHaveLength(1);

    // skipped documents are recorded, not silently dropped
    const skipped = await f.runs.errors(run.runId, { page: 1, pageSize: 10, kind: 'skipped' });
    expect(skipped.total).toBe(2); // "not a restaurant page" + empty listing page

    // the factory never touched its source
    expect(await rawFingerprint(rawDb)).toBe(before);
  });

  it('is idempotent: a second run over the same input changes nothing', async () => {
    const { raw, domain } = dbs();
    await env.seedRaw(raw);
    const f = await env.factory(raw, domain);
    await runToCompletion(f);
    const first = await catalogSnapshot(f.domain);

    const second = await runToCompletion(f);
    expect(await catalogSnapshot(f.domain)).toEqual(first);
    expect(second.summary!.totals.writes).toMatchObject({ inserted: 0, updated: 0, deactivated: 0 });
    expect(second.summary!.totals.writes.unchanged).toBe(second.summary!.totals.written);
  });

  it('converges to the same state whatever the processing order (newer menu snapshot wins)', async () => {
    const results = [];
    for (const order of ['fifo', 'lifo'] as const) {
      const { raw, domain } = dbs();
      const rawDb = await env.seedRaw(raw);
      // A later export of the same outlet: one item removed, one price changed.
      const [, menu] = loadRaw('menus');
      const newer = clone(menu);
      newer._id = new ObjectId('ffffffffffffffffffffffff');
      newer.createdAt = new Date(menu.createdAt.getTime() + 86_400_000);
      const realCat = newer.payload.results[0].category.find((c: any) => c.category_name !== 'Offers');
      const removed = realCat.items.pop();
      realCat.items[0].price = 99;
      for (const c of newer.payload.results[0].category) c.items = c.items.filter((i: any) => i.item_id !== removed.item_id);
      // ...and a listing that mentions the same outlet under its own name
      const listing = clone(loadRaw('restaurants')[0]);
      listing._id = new ObjectId('000000000000000000000001');
      listing.payload.results = [
        { area_name: 'X', restaurant_name: 'Listing Name', restaurant_url: menu.params.restaurant_url },
      ];
      await rawDb.collection('xbyte-raw-menus').insertOne(newer);
      await rawDb.collection('xbyte-raw-restaurants').insertOne(listing);

      const f = await env.factory(raw, domain, { batchSize: 1, order });
      const run = await runToCompletion(f);
      expect(run.status).toBe('completed');

      const outlet = Number(menu.payload.results[0].outletCode);
      const items = f.domain.collection(TARGET_COLLECTIONS.menuItems);
      expect(await items.findOne({ outletCode: outlet, itemId: removed.item_id })).toMatchObject({ active: false });
      expect(await items.findOne({ outletCode: outlet, itemId: realCat.items[0].item_id })).toMatchObject({
        price: { amountMinor: 9900, currency: 'AED' },
        active: true,
      });
      const restaurant = await f.domain.collection(TARGET_COLLECTIONS.restaurants).findOne({ outletCode: outlet });
      expect(restaurant).toMatchObject({ name: menu.payload.results[0].name, hasProfile: true, listing: { name: 'Listing Name' } });
      results.push(await catalogSnapshot(f.domain));
    }
    expect(results[1]).toEqual(results[0]);
  });

  it('converges to the same state whatever the batch size (re-fetched listing pages keep their earliest sighting)', async () => {
    // al-zaab page 0 was fetched twice: with one big batch both fetches are
    // deduplicated together, with batchSize 1 they are written separately.
    const results = [];
    for (const batchSize of [1, 100]) {
      const { raw, domain } = dbs();
      await env.seedRaw(raw);
      const f = await env.factory(raw, domain, { batchSize });
      expect((await runToCompletion(f)).status).toBe('completed');
      results.push(await catalogSnapshot(f.domain));
    }
    expect(results[1]).toEqual(results[0]);
  });

  it('resumes after the dispatcher and a worker are killed mid-run, without redoing finished batches', async () => {
    const clean = dbs();
    await env.seedRaw(clean.raw);
    const reference = await env.factory(clean.raw, clean.domain, { batchSize: 1 });
    await runToCompletion(reference);

    const { raw, domain } = dbs();
    await env.seedRaw(raw);
    const f = await env.factory(raw, domain, { batchSize: 1 });

    // 1) kill the dispatcher right after it enqueued its 3rd batch, before checkpointing
    const saveCursor = f.runStore.saveCursor.bind(f.runStore);
    let cursorSaves = 0;
    jest.spyOn(f.runStore, 'saveCursor').mockImplementation(async (...args) => {
      if (++cursorSaves === 3) throw new SimulatedCrash('dispatcher killed');
      return saveCursor(...args);
    });
    // 2) kill a worker after it wrote batch "menus.1" but before recording it in the ledger
    const completeBatch = f.runStore.completeBatch.bind(f.runStore);
    let killedWorker = false;
    jest.spyOn(f.runStore, 'completeBatch').mockImplementation(async (batchId, ...rest) => {
      if (batchId.endsWith('.menus.1') && !killedWorker) {
        killedWorker = true;
        throw new SimulatedCrash('worker killed');
      }
      return completeBatch(batchId, ...rest);
    });
    const process = jest.spyOn(f.processor, 'process');

    const run = await f.runs.create({ provider: 'xbyte' });
    expect(await f.queue.drain()).toBe(false); // dispatcher died
    expect(await f.queue.drain()).toBe(false); // a worker died mid-batch
    expect(await f.queue.drain()).toBe(true); // restarted: finishes

    const done = await f.runs.get(run.runId);
    expect(done.status).toBe('completed');
    expect(killedWorker).toBe(true);
    // every document counted exactly once despite the crashes
    expect(done.summary!.totals.read).toBe(9);
    expect(done.summary!.batches).toMatchObject({ total: 9, completed: 9, pending: 0 });
    // only the batch that was in flight ran twice
    expect(process.mock.calls.length).toBe(9 + 1);
    expect(await catalogSnapshot(f.domain)).toEqual(await catalogSnapshot(reference.domain));
  });

  it('retries a broken dependency with backoff, then dead-letters the batch and still finishes the run', async () => {
    const { raw, domain } = dbs();
    await env.seedRaw(raw);
    const f = await env.factory(raw, domain, { batchSize: 10, attempts: 3 });
    const apply = f.writer.apply.bind(f.writer);
    let attempts = 0;
    jest.spyOn(f.writer, 'apply').mockImplementation(async (ops) => {
      if (ops.some((o) => o.entity === 'area')) {
        attempts++;
        throw new DependencyError('mongo', 'primary stepped down');
      }
      return apply(ops);
    });

    const run = await runToCompletion(f);
    expect(attempts).toBe(3);
    expect(f.queue.deadLetters).toHaveLength(1);
    expect(run.status).toBe('completed_with_errors');
    expect(run.summary!.batches).toMatchObject({ deadLettered: 1, completed: 2 });
    const errors = await f.runs.errors(run.runId, { page: 1, pageSize: 10, kind: 'failed' });
    expect(errors.items[0]).toMatchObject({
      stage: 'queue',
      reason: 'dead-lettered: batch exhausted retries',
      sourceCollection: 'xbyte-raw-locations',
      runId: run.runId,
    });
    expect(run.errorSample.length).toBe(1);
  });

  it('quarantines bad documents with run, job and source context and carries on', async () => {
    const { raw, domain } = dbs();
    const rawDb = await env.seedRaw(raw);
    const [, menu] = loadRaw('menus');
    const badItem = clone(menu);
    badItem._id = new ObjectId();
    badItem.payload.results[0].category[1].items[0].price = 'ask staff';
    const brokenEnvelope = clone(menu);
    brokenEnvelope._id = new ObjectId();
    delete brokenEnvelope.params;
    await rawDb.collection('xbyte-raw-menus').insertMany([badItem, brokenEnvelope]);

    const f = await env.factory(raw, domain);
    const run = await runToCompletion(f);

    expect(run.status).toBe('completed_with_errors');
    expect(run.summary!.totals.failed).toBe(2);
    const { items, total } = await f.runs.errors(run.runId, { page: 1, pageSize: 1, kind: 'failed' });
    expect(total).toBe(2);
    expect(items).toHaveLength(1); // paginated
    const all = (await f.runs.errors(run.runId, { page: 1, pageSize: 10, kind: 'failed' })).items;
    expect(all.map((e) => e.reason).sort()).toEqual(['envelope schema violation', 'menuItem: field mapping failed']);
    expect(all.find((e) => e.reason.startsWith('menuItem'))).toMatchObject({
      runId: run.runId,
      jobId: expect.stringContaining(run.runId),
      batchId: expect.any(String),
      sourceId: String(badItem._id),
      sourcePath: 'payload.results[0].category[1].items[0]',
    });
  });
});
