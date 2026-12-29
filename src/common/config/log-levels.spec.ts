import { resolveLogLevels } from './log-levels';

describe('resolveLogLevels', () => {
  it('drops debug and verbose unless asked for, in every environment', () => {
    for (const NODE_ENV of ['production', 'development', undefined]) {
      expect(resolveLogLevels({ NODE_ENV })).toEqual([
        'fatal',
        'error',
        'warn',
        'log',
      ]);
    }
  });

  it('honours LOG_LEVEL, including the info alias', () => {
    expect(resolveLogLevels({ LOG_LEVEL: ' WARN ' })).toEqual([
      'fatal',
      'error',
      'warn',
    ]);
    expect(resolveLogLevels({ LOG_LEVEL: 'debug' })).toContain('debug');
    expect(resolveLogLevels({ LOG_LEVEL: 'info' })).not.toContain('debug');
  });

  it('falls back to the default on an unknown value', () => {
    expect(resolveLogLevels({ LOG_LEVEL: 'loud' })).toEqual([
      'fatal',
      'error',
      'warn',
      'log',
    ]);
  });
});
