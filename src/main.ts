import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { DomainExceptionFilter } from './common/domain-exception.filter';
import { AppConfig, loadConfig } from './config/app-config';

async function bootstrap(): Promise<void> {
  let config: AppConfig;
  try {
    config = loadConfig();
  } catch (e) {
    // Refuse to boot: better now than halfway through a run.
    console.error((e as Error).message);
    process.exit(1);
  }

  const app = await NestFactory.create(AppModule.forRoot(config), { bufferLogs: true });
  app.useLogger(app.get(Logger));
  app.useGlobalFilters(new DomainExceptionFilter());
  app.enableShutdownHooks();
  await app.listen(config.PORT);
  app.get(Logger).log({ msg: 'provider-data-factory up', port: config.PORT, role: config.APP_ROLE });
}

void bootstrap();
