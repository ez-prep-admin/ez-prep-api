import { LogLevel } from '@nestjs/common';

/** Most severe first. Choosing a level keeps it and everything above it. */
const LEVELS: LogLevel[] = [
  'fatal',
  'error',
  'warn',
  'log',
  'debug',
  'verbose',
];

/**
 * LOG_LEVEL accepts error, warn, log (or info), debug and verbose. Unset or
 * unrecognised means log, whatever NODE_ENV says.
 */
export function resolveLogLevels(
  env: NodeJS.ProcessEnv = process.env,
): LogLevel[] {
  const requested = env.LOG_LEVEL?.trim().toLowerCase();
  const wanted = requested === 'info' ? 'log' : requested;
  const index = LEVELS.indexOf(wanted as LogLevel);
  return LEVELS.slice(0, (index >= 0 ? index : LEVELS.indexOf('log')) + 1);
}
