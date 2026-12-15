import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module';
import { ProvidersModule } from '../providers/providers.module';
import { QueueModule } from '../queue/queue.module';
import { RunsModule } from '../runs/runs.module';
import { SourceModule } from '../source/source.module';
import { BatchProcessorService } from './batch-processor.service';
import { DispatcherService } from './dispatcher.service';
import { RunFinalizer } from './run-finalizer.service';

/** Orchestration use-cases. Talks to ports only; BullMQ calls into it. */
@Module({
  imports: [SourceModule, CatalogModule, RunsModule, ProvidersModule, QueueModule],
  providers: [DispatcherService, BatchProcessorService, RunFinalizer],
  exports: [DispatcherService, BatchProcessorService],
})
export class FactoryModule {}
