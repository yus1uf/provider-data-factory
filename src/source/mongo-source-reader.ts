import { Inject, Injectable } from '@nestjs/common';
import { Db, Filter, ObjectId } from 'mongodb';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { DependencyError } from '../core/errors';
import type { SourceDocument } from '../core/pipeline/pipeline.types';
import type { SourceReader } from '../core/ports/source-reader.port';
import { RAW_DB } from '../infrastructure/mongo/mongo.module';

/** Source ids travel as strings; restore the native type for range queries. */
export const toNativeId = (id: string): ObjectId | string => (/^[0-9a-f]{24}$/i.test(id) ? new ObjectId(id) : id);

/**
 * Streams raw collections with a server-side cursor. Only `find` is ever
 * issued against the raw database: the factory cannot mutate its source.
 */
@Injectable()
export class MongoSourceReader implements SourceReader {
  constructor(
    @Inject(RAW_DB) private readonly db: Db,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async *pageIds(
    collection: string,
    opts: { afterId: string | null; pageSize: number; limit: number | null },
  ): AsyncIterable<string[]> {
    const filter: Filter<any> = opts.afterId ? { _id: { $gt: toNativeId(opts.afterId) } } : {};
    const cursor = this.db
      .collection(collection)
      .find(filter, { projection: { _id: 1 } })
      .sort({ _id: 1 })
      .batchSize(this.config.CURSOR_BATCH_SIZE);
    if (opts.limit !== null) cursor.limit(opts.limit);
    let page: string[] = [];
    try {
      for await (const doc of cursor) {
        page.push(String(doc._id));
        if (page.length === opts.pageSize) {
          yield page;
          page = [];
        }
      }
    } catch (e) {
      throw new DependencyError('mongo', `paging ${collection}: ${(e as Error).message}`, { collection }, e);
    } finally {
      await cursor.close();
    }
    if (page.length) yield page;
  }

  async *readRange(collection: string, range: { afterId: string | null; upToId: string }): AsyncIterable<SourceDocument> {
    const idFilter: Record<string, unknown> = { $lte: toNativeId(range.upToId) };
    if (range.afterId) idFilter.$gt = toNativeId(range.afterId);
    const cursor = this.db
      .collection(collection)
      .find({ _id: idFilter } as Filter<any>)
      .sort({ _id: 1 })
      .batchSize(this.config.CURSOR_BATCH_SIZE);
    try {
      for await (const raw of cursor) yield { sourceId: String(raw._id), raw };
    } catch (e) {
      throw new DependencyError('mongo', `reading ${collection}: ${(e as Error).message}`, { collection, ...range }, e);
    } finally {
      await cursor.close();
    }
  }
}
