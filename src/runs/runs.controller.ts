import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { CreateRunRequest, CreateRunSchema, ErrorsQuery, ErrorsQuerySchema } from './runs.dto';
import { RunsService } from './runs.service';

@Controller('runs')
export class RunsController {
  constructor(private readonly runs: RunsService) {}

  /** Trigger a run. 202: the work happens asynchronously on the queue. */
  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  async create(@Body(new ZodValidationPipe(CreateRunSchema)) body: CreateRunRequest) {
    const run = await this.runs.create(body);
    return { runId: run.runId, status: run.status, options: run.options, links: { self: `/runs/${run.runId}` } };
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.runs.get(id);
  }

  @Get(':id/errors')
  errors(@Param('id', ParseUUIDPipe) id: string, @Query(new ZodValidationPipe(ErrorsQuerySchema)) query: ErrorsQuery) {
    return this.runs.errors(id, query);
  }
}
