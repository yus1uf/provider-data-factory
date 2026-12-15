import { DynamicModule, Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { CatalogModule } from './catalog/catalog.module';
import { AppConfig, ConfigModule } from './config/app-config';
import { HealthModule } from './health/health.module';
import { MongoModule } from './infrastructure/mongo/mongo.module';
import { WorkersModule } from './queue/workers.module';
import { RunsModule } from './runs/runs.module';

@Module({})
export class AppModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ConfigModule.forRoot(config),
        LoggerModule.forRoot({
          pinoHttp: {
            level: config.LOG_LEVEL,
            base: { service: 'provider-data-factory', role: config.APP_ROLE },
            transport: config.NODE_ENV === 'development' ? { target: 'pino-pretty', options: { singleLine: true } } : undefined,
            autoLogging: { ignore: (req) => req.url === '/health' },
          },
        }),
        MongoModule,
        CatalogModule,
        RunsModule,
        HealthModule,
        ...(config.APP_ROLE === 'api' ? [] : [WorkersModule]),
      ],
    };
  }
}
