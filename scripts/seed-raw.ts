/**
 * Load the provider's raw dumps into the staging database.
 *
 *   npm run seed                                   # ./data -> $MONGO_RAW_URI / $MONGO_RAW_DB
 *   npm run seed -- --dir ./data --drop
 *
 * Files are mongoexport-style JSON arrays named "<db>.<collection>.json"
 * (e.g. compero-xbyte.xbyte-raw-menus.json -> collection "xbyte-raw-menus").
 * Each file is STREAMED (never fully loaded) and Extended JSON is decoded so
 * _id stays an ObjectId and createdAt a Date. Upsert by _id => re-seeding is
 * idempotent.
 */
import { createReadStream, readdirSync } from 'fs';
import { basename, join, resolve } from 'path';
import { BSON, MongoClient } from 'mongodb';
import { chain } from 'stream-chain';
import { parser } from 'stream-json';
import { streamArray } from 'stream-json/streamers/StreamArray';

const CHUNK = 200;

export function collectionFromFile(file: string): string {
  const name = basename(file, '.json');
  const parts = name.split('.');
  return parts.length > 1 ? parts.slice(1).join('.') : name;
}

export async function seedFile(client: MongoClient, dbName: string, file: string, drop = false): Promise<number> {
  const collection = client.db(dbName).collection(collectionFromFile(file));
  if (drop) await collection.drop().catch(() => undefined);
  const pipeline = chain([createReadStream(file), parser(), streamArray()]);
  let buffer: any[] = [];
  let total = 0;
  const flush = async () => {
    if (!buffer.length) return;
    await collection.bulkWrite(
      buffer.map((doc) => ({ replaceOne: { filter: { _id: doc._id }, replacement: doc, upsert: true } })),
      { ordered: false },
    );
    total += buffer.length;
    buffer = [];
  };
  for await (const { value } of pipeline as AsyncIterable<{ value: unknown }>) {
    // relaxed: plain JS numbers like the driver returns (canonical mode would yield Int32 wrappers)
    buffer.push(BSON.EJSON.deserialize(value as BSON.Document, { relaxed: true }));
    if (buffer.length >= CHUNK) await flush();
  }
  await flush();
  return total;
}

async function main() {
  const args = process.argv.slice(2);
  const arg = (name: string) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const dir = resolve(arg('dir') ?? 'data');
  const uri = arg('uri') ?? process.env.MONGO_RAW_URI ?? 'mongodb://localhost:27017';
  const dbName = arg('db') ?? process.env.MONGO_RAW_DB ?? 'provider_raw';
  const drop = args.includes('--drop');

  const files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  if (!files.length) {
    console.error(`No *.json dumps found in ${dir}. Put the provider files there (see data/README.md).`);
    process.exit(1);
  }
  const client = await MongoClient.connect(uri);
  try {
    for (const f of files) {
      const t0 = Date.now();
      const n = await seedFile(client, dbName, join(dir, f), drop);
      console.log(`seeded ${dbName}.${collectionFromFile(f)}: ${n} documents (${Date.now() - t0} ms)`);
    }
  } finally {
    await client.close();
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
