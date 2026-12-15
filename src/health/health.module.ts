import { Controller, Get, Inject, Module, Res } from '@nestjs/common';
import type { Response } from 'express';
import IORedis from 'ioredis';
import { Db } from 'mongodb';
import { DOMAIN_DB, RAW_DB } from '../infrastructure/mongo/mongo.module';
import { QueueModule, REDIS } from '../queue/queue.module';

const TIMEOUT_MS = 2_000;

async function probe(fn: () => Promise<unknown>): Promise<{ status: 'up' | 'down'; latencyMs: number; error?: string }> {
  const t0 = Date.now();
  try {
    await Promise.race([
      fn(),
      new Promise((_, reject) => setTimeout(() => reject(new Error(`timeout after ${TIMEOUT_MS}ms`)), TIMEOUT_MS)),
    ]);
    return { status: 'up', latencyMs: Date.now() - t0 };
  } catch (e) {
    return { status: 'down', latencyMs: Date.now() - t0, error: (e as Error).message };
  }
}

@Controller('health')
export class HealthController {
  constructor(
    @Inject(RAW_DB) private readonly raw: Db,
    @Inject(DOMAIN_DB) private readonly domain: Db,
    @Inject(REDIS) private readonly redis: IORedis,
  ) {}

  @Get()
  async check(@Res({ passthrough: true }) res: Response) {
    const [mongoRaw, mongoDomain, redis] = await Promise.all([
      probe(() => this.raw.command({ ping: 1 })),
      probe(() => this.domain.command({ ping: 1 })),
      probe(() => this.redis.ping()),
    ]);
    const ok = [mongoRaw, mongoDomain, redis].every((c) => c.status === 'up');
    res.status(ok ? 200 : 503);
    return { status: ok ? 'ok' : 'degraded', checks: { mongoRaw, mongoDomain, redis } };
  }
}

@Module({ imports: [QueueModule], controllers: [HealthController] })
export class HealthModule {}
