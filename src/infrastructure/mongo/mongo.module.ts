import { Global, Inject, Injectable, Module, OnApplicationShutdown } from '@nestjs/common';
import { Db, MongoClient } from 'mongodb';
import { APP_CONFIG, AppConfig } from '../../config/app-config';

/** Staging database holding the provider's raw exports. Read-only for the factory. */
export const RAW_DB = Symbol('RAW_DB');
/** Target database: domain collections + run ledger. */
export const DOMAIN_DB = Symbol('DOMAIN_DB');

@Injectable()
export class MongoConnections implements OnApplicationShutdown {
  readonly raw: MongoClient;
  readonly domain: MongoClient;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    const opts = { serverSelectionTimeoutMS: 5_000, appName: 'provider-data-factory' };
    // Raw reads prefer secondaries: the factory never needs read-your-writes on the source.
    this.raw = new MongoClient(config.MONGO_RAW_URI, { ...opts, readPreference: 'secondaryPreferred' });
    // Separate clients even when the URIs match: they may point at different clusters in production.
    this.domain = new MongoClient(config.MONGO_DOMAIN_URI, opts);
  }

  async connect(): Promise<void> {
    await Promise.all([this.raw.connect(), this.domain.connect()]);
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.allSettled([this.raw.close(), this.domain.close()]);
  }
}

@Global()
@Module({
  providers: [
    {
      provide: MongoConnections,
      inject: [APP_CONFIG],
      useFactory: async (config: AppConfig) => {
        const c = new MongoConnections(config);
        await c.connect();
        return c;
      },
    },
    { provide: RAW_DB, inject: [MongoConnections, APP_CONFIG], useFactory: (c: MongoConnections, cfg: AppConfig) => c.raw.db(cfg.MONGO_RAW_DB) },
    {
      provide: DOMAIN_DB,
      inject: [MongoConnections, APP_CONFIG],
      useFactory: (c: MongoConnections, cfg: AppConfig) => c.domain.db(cfg.MONGO_DOMAIN_DB),
    },
  ],
  exports: [RAW_DB, DOMAIN_DB, MongoConnections],
})
export class MongoModule {}
