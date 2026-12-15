import { DynamicModule, Global, Module } from '@nestjs/common';
import { z } from 'zod';

const int = (def: number, min: number, max: number) => z.coerce.number().int().min(min).max(max).default(def);

export const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: int(3000, 1, 65535),
  /** all = API + workers in one process; api / worker split them for scaling. */
  APP_ROLE: z.enum(['all', 'api', 'worker']).default('all'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

  MONGO_RAW_URI: z.string().regex(/^mongodb(\+srv)?:\/\//, 'must be a mongodb:// URI'),
  MONGO_RAW_DB: z.string().min(1).default('provider_raw'),
  MONGO_DOMAIN_URI: z.string().regex(/^mongodb(\+srv)?:\/\//, 'must be a mongodb:// URI'),
  MONGO_DOMAIN_DB: z.string().min(1).default('provider_domain'),
  REDIS_URL: z.string().regex(/^rediss?:\/\//, 'must be a redis:// URI'),

  /** Source documents per job. */
  BATCH_SIZE: int(100, 1, 10_000),
  /** Documents per cursor round-trip when streaming from Mongo. */
  CURSOR_BATCH_SIZE: int(100, 1, 10_000),
  WORKER_CONCURRENCY: int(4, 1, 256),
  JOB_ATTEMPTS: int(5, 1, 50),
  /** First retry delay; doubles each attempt (exponential backoff). */
  JOB_BACKOFF_MS: int(1_000, 10, 600_000),
  /** A worker must renew its job lock within this window or the job is considered stalled. */
  JOB_LOCK_MS: int(30_000, 1_000, 600_000),
  ERROR_SAMPLE_SIZE: int(20, 0, 1_000),
});

export type AppConfig = z.infer<typeof EnvSchema>;
export const APP_CONFIG = Symbol('APP_CONFIG');

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

/** Parse and validate the environment. Throws ConfigError listing every problem. */
export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
    throw new ConfigError(`Invalid configuration:\n${lines.join('\n')}`);
  }
  return Object.freeze(parsed.data);
}

@Global()
@Module({})
export class ConfigModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: ConfigModule,
      providers: [{ provide: APP_CONFIG, useValue: config }],
      exports: [APP_CONFIG],
    };
  }
}
