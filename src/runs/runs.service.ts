import { randomUUID } from 'crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { NotFoundError } from '../core/errors';
import { QUARANTINE_STORE, QuarantineStore, RUN_STORE, RunStore } from '../core/ports/run-store.port';
import { WORK_QUEUE, WorkQueue } from '../core/ports/work-queue.port';
import { ProviderRegistry } from '../core/provider/provider-registry';
import { BatchRecord, QuarantineEntry, Run, TERMINAL_RUN_STATUSES } from '../core/run/run.model';
import { summarise } from '../core/run/summary';
import type { CreateRunRequest } from './runs.dto';

/** Use-cases behind the HTTP surface. Controllers only translate HTTP. */
@Injectable()
export class RunsService {
  private readonly log = new Logger(RunsService.name);

  constructor(
    @Inject(RUN_STORE) private readonly runs: RunStore,
    @Inject(QUARANTINE_STORE) private readonly quarantine: QuarantineStore,
    @Inject(WORK_QUEUE) private readonly queue: WorkQueue,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly registry: ProviderRegistry,
  ) {}

  async create(req: CreateRunRequest): Promise<Run> {
    const provider = this.registry.get(req.provider);
    const sources = req.sources ?? provider.sources.map((s) => s.name);
    for (const s of sources) this.registry.source(provider.id, s); // validates names
    const run: Run = {
      runId: randomUUID(),
      status: 'queued',
      options: { provider: provider.id, sources, limit: req.limit ?? null, batchSize: req.batchSize ?? this.config.BATCH_SIZE },
      createdAt: new Date(),
      startedAt: null,
      dispatchedAt: null,
      finishedAt: null,
      dispatch: { done: false, totalBatches: 0, cursors: {} },
      summary: null,
      errorSample: [],
      failure: null,
    };
    await this.runs.create(run);
    await this.queue.enqueueDispatch(run.runId);
    this.log.log({ msg: 'run created', runId: run.runId, options: run.options });
    return run;
  }

  /** While a run is in flight its counters are derived live from the batch ledger. */
  async get(runId: string): Promise<Run> {
    const run = await this.runs.get(runId);
    if (!run) throw new NotFoundError(`run ${runId} not found`);
    if (TERMINAL_RUN_STATUSES.includes(run.status)) return run;
    const batches: BatchRecord[] = [];
    for await (const b of this.runs.streamBatches(runId)) batches.push(b);
    return { ...run, summary: summarise(batches) };
  }

  async errors(
    runId: string,
    opts: { page: number; pageSize: number; kind?: 'failed' | 'skipped' },
  ): Promise<{ items: QuarantineEntry[]; page: number; pageSize: number; total: number }> {
    const run = await this.runs.get(runId);
    if (!run) throw new NotFoundError(`run ${runId} not found`);
    const { items, total } = await this.quarantine.page(runId, opts);
    return { items, page: opts.page, pageSize: opts.pageSize, total };
  }
}
