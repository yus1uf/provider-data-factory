import { Inject, Injectable, Logger, Module, OnModuleInit } from '@nestjs/common';
import { Db } from 'mongodb';
import { CATALOG_WRITER } from '../core/ports/catalog-writer.port';
import { DOMAIN_DB } from '../infrastructure/mongo/mongo.module';
import { CATALOG_INDEXES, LEDGER_INDEXES } from './catalog.indexes';
import { MongoCatalogWriter } from './mongo-catalog-writer';

/** Creates the indexes the writer's correctness depends on, before any job runs. */
@Injectable()
export class IndexBootstrapper implements OnModuleInit {
  private readonly log = new Logger(IndexBootstrapper.name);
  constructor(@Inject(DOMAIN_DB) private readonly db: Db) {}

  async onModuleInit(): Promise<void> {
    await ensureIndexes(this.db);
    this.log.log({ msg: 'indexes ensured', collections: Object.keys({ ...CATALOG_INDEXES, ...LEDGER_INDEXES }) });
  }
}

export async function ensureIndexes(db: Db): Promise<void> {
  for (const [collection, indexes] of Object.entries({ ...CATALOG_INDEXES, ...LEDGER_INDEXES })) {
    await db.collection(collection).createIndexes(indexes);
  }
}

/** The target domain model: areas, restaurants, serviceability edges, menu items. */
@Module({
  providers: [IndexBootstrapper, { provide: CATALOG_WRITER, useClass: MongoCatalogWriter }],
  exports: [CATALOG_WRITER],
})
export class CatalogModule {}
