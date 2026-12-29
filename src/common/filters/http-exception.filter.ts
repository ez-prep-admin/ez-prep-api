import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { ThrottlerException } from '@nestjs/throttler';
import { MongoError } from 'mongodb';
import { Error as MongooseError } from 'mongoose';
import { logPath, logText } from '../http/log-safe';
import { TimedRequest } from '../http/timed-request';

interface ValidationErrorDetail {
  field?: string;
  message?: string;
  [key: string]: unknown;
}

interface ErrorResponse {
  statusCode: number;
  error: string;
  message: string | string[];
  timestamp: string;
  path: string;
  method: string;
  details?: ValidationErrorDetail[];
}

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);
  private readonly isProduction = process.env.NODE_ENV === 'production';

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    let status: number;
    let message: string | string[];
    let error: string;
    let details: ValidationErrorDetail[] | undefined = undefined;

    // Handle different types of exceptions
    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const exceptionResponse = exception.getResponse();

      if (typeof exceptionResponse === 'object' && exceptionResponse !== null) {
        const responseObj = exceptionResponse as {
          message?: string | string[];
          error?: string;
          errors?: ValidationErrorDetail[] | string[];
          details?: ValidationErrorDetail[] | string[];
        };
        message = responseObj.message || exception.message;
        error = responseObj.error || exception.name;
        if (responseObj.errors) {
          details = Array.isArray(responseObj.errors)
            ? responseObj.errors.map(entry =>
                typeof entry === 'string' ? { message: entry } : entry,
              )
            : responseObj.errors;
        } else if (responseObj.details) {
          details = Array.isArray(responseObj.details)
            ? responseObj.details.map(entry =>
                typeof entry === 'string' ? { message: entry } : entry,
              )
            : responseObj.details;
        }
      } else {
        message = exceptionResponse as string;
        error = exception.name;
      }
    } else if (exception instanceof ThrottlerException) {
      status = HttpStatus.TOO_MANY_REQUESTS;
      message = 'Too many requests. Please try again later.';
      error = 'TooManyRequests';
    } else if (this.isMongoError(exception)) {
      // Handle MongoDB errors
      const mongoError = exception as MongoError;
      const result = this.handleMongoError(mongoError);
      status = result.status;
      message = result.message;
      error = result.error;
    } else if (exception instanceof MongooseError.ValidationError) {
      // Handle Mongoose validation errors
      status = HttpStatus.BAD_REQUEST;
      error = 'ValidationError';
      message = 'Database validation failed';
      details = Object.values(exception.errors).map((err: any) => ({
        field: err.path,
        message: err.message,
        value: err.value,
      }));
    } else if (exception instanceof MongooseError.CastError) {
      // Handle invalid ObjectId or type casting errors
      status = HttpStatus.BAD_REQUEST;
      error = 'InvalidId';
      message = `Invalid ${exception.path}: ${exception.value}`;
    } else if (
      exception instanceof Error &&
      exception.name === 'JsonWebTokenError'
    ) {
      // Handle JWT errors
      status = HttpStatus.UNAUTHORIZED;
      error = 'InvalidToken';
      message = 'Invalid or malformed authentication token';
    } else if (
      exception instanceof Error &&
      exception.name === 'TokenExpiredError'
    ) {
      // Handle expired JWT
      status = HttpStatus.UNAUTHORIZED;
      error = 'TokenExpired';
      message = 'Authentication token has expired';
    } else if (
      exception instanceof Error &&
      exception.name === 'NotBeforeError'
    ) {
      // Handle JWT not yet valid
      status = HttpStatus.UNAUTHORIZED;
      error = 'TokenNotActive';
      message = 'Authentication token is not yet active';
    } else if (exception instanceof Error) {
      // Handle other known errors
      status = HttpStatus.INTERNAL_SERVER_ERROR;
      error = 'InternalServerError';
      message = this.isProduction
        ? 'An unexpected error occurred. Please try again later.'
        : exception.message;
    } else {
      // Handle completely unknown errors
      status = HttpStatus.INTERNAL_SERVER_ERROR;
      message = this.isProduction
        ? 'An unexpected error occurred. Please try again later.'
        : 'Internal server error';
      error = 'UnknownError';
    }

    // Build error response
    const errorResponse: ErrorResponse = {
      statusCode: status,
      error,
      message,
      timestamp: new Date().toISOString(),
      path: request.url,
      method: request.method,
    };

    // Only include details in non-production or for client errors
    if (details && (!this.isProduction || status < 500)) {
      errorResponse.details = details;
    }

    // Log errors appropriately
    this.logError(status, request, error, message, exception);

    response.status(status).json(errorResponse);
  }

  /**
   * Check if error is a MongoDB error
   */
  private isMongoError(exception: unknown): exception is MongoError {
    return (
      exception instanceof Error &&
      (exception.name === 'MongoError' ||
        exception.name === 'MongoServerError' ||
        'code' in exception)
    );
  }

  /**
   * Handle MongoDB-specific errors
   */
  private handleMongoError(error: MongoError): {
    status: number;
    message: string;
    error: string;
  } {
    const code = (error as any).code;

    switch (code) {
      case 11000:
      case 11001: {
        // Duplicate key error
        return {
          status: HttpStatus.CONFLICT,
          message: this.duplicateKeyMessage(error),
          error: 'DuplicateEntry',
        };
      }

      case 121:
        // Document validation failed
        return {
          status: HttpStatus.BAD_REQUEST,
          message: 'Document validation failed',
          error: 'ValidationError',
        };

      default:
        return {
          status: HttpStatus.INTERNAL_SERVER_ERROR,
          message: this.isProduction
            ? 'A database error occurred'
            : error.message,
          error: 'DatabaseError',
        };
    }
  }

  /**
   * Duplicate-key text safe to show in the client.
   * Compound index names are not field labels.
   */
  private duplicateKeyMessage(error: MongoError): string {
    if (this.isProviderPaymentDuplicate(error)) {
      return 'Payment could not be started. Please try again.';
    }
    const field = this.extractDuplicateField(error);
    return field
      ? `A record with this ${field} already exists`
      : 'Duplicate entry. A record with this value already exists.';
  }

  private isProviderPaymentDuplicate(error: MongoError): boolean {
    const keyPattern = (error as { keyPattern?: Record<string, unknown> })
      .keyPattern;
    if (keyPattern && 'providerPaymentId' in keyPattern) {
      return true;
    }
    return (
      error.message.includes('providerPaymentId') ||
      error.message.includes('provider_1_providerPaymentId')
    );
  }

  /**
   * Extract a single-field index name from a duplicate key error.
   */
  private extractDuplicateField(error: MongoError): string | null {
    const keyPattern = (error as { keyPattern?: Record<string, unknown> })
      .keyPattern;
    const fields = keyPattern ? Object.keys(keyPattern) : [];
    if (fields.length === 1 && /^[A-Za-z0-9]+$/.test(fields[0])) {
      return fields[0];
    }
    const match = error.message.match(/index: ([A-Za-z0-9]+)_/);
    return match ? match[1] : null;
  }

  /**
   * The one log line a failed request gets.
   */
  private logError(
    status: number,
    request: TimedRequest,
    error: string,
    message: string | string[],
    exception: unknown,
  ): void {
    const timing = request.startedAt
      ? ` - ${Date.now() - request.startedAt}ms`
      : '';
    const source = request.ip ? ` - ${request.ip}` : '';
    const prefix = `${request.method} ${logPath(request.url)} - ${status}${timing}${source}`;

    if (status >= 500) {
      // Server errors - log as error, with the real reason rather than the
      // generic text sent to the client in production.
      this.logger.error(
        `${prefix} - ${logText(this.describeFailure(message, exception))}`,
        exception instanceof Error ? exception.stack : undefined,
      );
    } else if (status === 400 || status === 401) {
      // Routine validation and auth failures: the error type only. A message
      // can quote what the client sent - a malformed JSON body puts part of
      // itself, password included, in the parser's message.
      this.logger.log(`${prefix} - ${error}`);
    } else if (status >= 400) {
      this.logger.warn(
        `${prefix} - ${logText(this.stringifyMessage(message))}`,
      );
    }
  }

  private describeFailure(
    message: string | string[],
    exception: unknown,
  ): string {
    if (exception instanceof HttpException) {
      return this.stringifyMessage(message);
    }
    if (exception instanceof Error) {
      const code = (exception as { code?: unknown }).code;
      return code === undefined
        ? exception.message
        : `${exception.message} (code ${String(code)})`;
    }
    try {
      return `Unknown error: ${JSON.stringify(exception)}`;
    } catch {
      return `Unknown error: ${String(exception)}`;
    }
  }

  /**
   * Convert message to string for logging
   */
  private stringifyMessage(message: string | string[]): string {
    return Array.isArray(message) ? message.join(', ') : message;
  }
}
