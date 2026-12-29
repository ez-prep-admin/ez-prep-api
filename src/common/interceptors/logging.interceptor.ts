import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
  Logger,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';
import { Request, Response } from 'express';
import { isAnswerSaveRequest } from '../http/answer-save';
import { logPath } from '../http/log-safe';
import { TimedRequest } from '../http/timed-request';

@Injectable()
export class LoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HTTP');

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const ctx = context.switchToHttp();
    const request = ctx.getRequest<Request>();
    const response = ctx.getResponse<Response>();
    const { method, url, ip } = request;
    const userAgent = request.get('user-agent') || '';
    const startTime = Date.now();
    // Failures are logged once, by the exception filter, which reads this.
    (request as TimedRequest).startedAt = startTime;

    return next.handle().pipe(
      tap(() => {
        const { statusCode } = response;
        const contentLength = response.get('content-length');
        const responseTime = Date.now() - startTime;
        const line = `${method} ${logPath(url)} ${statusCode} ${contentLength || 0}b - ${responseTime}ms - ${ip} - ${userAgent}`;

        if (isAnswerSaveRequest(request)) {
          this.logger.debug(line);
        } else {
          this.logger.log(line);
        }
      }),
    );
  }
}
