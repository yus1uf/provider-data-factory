import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { QUARANTINE_STORE, QuarantineStore, RUN_STORE, RunStore } from '../core/ports/run-store.port';
import { BatchRecord, TERMINAL_RUN_STATUSES } from '../core/run/run.model';
import { summarise } from '../core/run/summary';

/**
 * Closes a run once the dispatcher is done AND every batch it registered is
 * terminal. Called after every batch and at the end of dispatch; safe to call
 * any number of times from any number of workers (the terminal transition is
 * a conditional update, and the summary is derived, not accumulated).
 */
@Injectable()
export class RunFinalizer {
  private readonly log = new Logger(RunFinalizer.name);

  constructor(
    @Inject(RUN_STORE) private readonly runs: RunStore,
    @Inject(QUARANTINE_STORE) private readonly quarantine: QuarantineStore,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async maybeFinalize(runId: string): Promise<void> {
    const run = await this.runs.get(runId);
    if (!run || TERMINAL_RUN_STATUSES.includes(run.status) || !run.dispatch.done) return;
    const terminal = await this.runs.countTerminalBatches(runId);
    if (terminal < run.dispatch.totalBatches) return;

    const batches: BatchRecord[] = [];
    for await (const b of this.runs.streamBatches(runId)) batches.push(b);
    const summary = summarise(batches);
    const { items: errorSample } = await this.quarantine.page(runId, {
      page: 1,
      pageSize: this.config.ERROR_SAMPLE_SIZE,
      kind: 'failed',
    });
    const status = summary.totals.failed > 0 ? 'completed_with_errors' : 'completed';
    const changed = await this.runs.finish(runId, status, { summary, errorSample }, new Date());
    if (changed) {
      const { read, transformed, written, skipped, failed } = summary.totals;
      this.log.log({ msg: 'run finished', runId, status, read, transformed, written, skipped, failed });
    }
  }
}
