import { logPath, logText } from './log-safe';

describe('log-safe', () => {
  it('drops the query string from a URL', () => {
    expect(logPath('/api/v1/admin/users?search=a%40b.co&page=2')).toBe(
      '/api/v1/admin/users',
    );
    expect(logPath('/api/v1/exams')).toBe('/api/v1/exams');
    expect(logPath()).toBe('');
  });

  it('drops query strings and line breaks from messages', () => {
    expect(logText('Cannot GET /x?token=abc123&a=1')).toBe('Cannot GET /x');
    expect(logText('a\r\n[Nest] forged\tline')).toBe('a [Nest] forged line');
    expect(logText('Why? Because')).toBe('Why? Because');
  });
});
