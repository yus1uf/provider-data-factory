import { ArgumentsHost, Catch, ExceptionFilter, HttpStatus } from '@nestjs/common';
import type { Response } from 'express';
import { DependencyError, InvalidRequestError, NotFoundError } from '../core/errors';

/** Maps core errors to HTTP without leaking HTTP concerns into services. */
@Catch(NotFoundError, InvalidRequestError, DependencyError)
export class DomainExceptionFilter implements ExceptionFilter {
  catch(error: Error, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const status =
      error instanceof NotFoundError
        ? HttpStatus.NOT_FOUND
        : error instanceof InvalidRequestError
          ? HttpStatus.BAD_REQUEST
          : HttpStatus.SERVICE_UNAVAILABLE;
    res.status(status).json({ statusCode: status, error: error.name, message: error.message });
  }
}
