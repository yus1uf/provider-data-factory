import { Module } from '@nestjs/common';
import { SOURCE_READER } from '../core/ports/source-reader.port';
import { MongoSourceReader } from './mongo-source-reader';

/** Read-only access to the raw staging database. */
@Module({
  providers: [{ provide: SOURCE_READER, useClass: MongoSourceReader }],
  exports: [SOURCE_READER],
})
export class SourceModule {}
