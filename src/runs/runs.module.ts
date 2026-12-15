import { Module } from '@nestjs/common';
import { QUARANTINE_STORE, RUN_STORE } from '../core/ports/run-store.port';
import { ProvidersModule } from '../providers/providers.module';
import { QueueModule } from '../queue/queue.module';
import { MongoQuarantineStore, MongoRunStore } from './mongo-run-store';
import { RunsController } from './runs.controller';
import { RunsService } from './runs.service';

/** Run ledger (runs, batches, quarantine) and the HTTP surface to drive it. */
@Module({
  imports: [ProvidersModule, QueueModule],
  controllers: [RunsController],
  providers: [
    RunsService,
    { provide: RUN_STORE, useClass: MongoRunStore },
    { provide: QUARANTINE_STORE, useClass: MongoQuarantineStore },
  ],
  exports: [RUN_STORE, QUARANTINE_STORE],
})
export class RunsModule {}
