import { Request } from 'express';

/** Set by LoggingInterceptor. Absent when a guard rejected the request. */
export type TimedRequest = Request & { startedAt?: number };
