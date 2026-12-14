import { isPlaceholderEmail, placeholderEmailFor } from './placeholder-email';

describe('placeholder email', () => {
  it('builds one from the digits of a number', () => {
    expect(placeholderEmailFor('+91 98765-43210')).toBe(
      'user919876543210@temp.ezprep.com',
    );
  });

  it('recognises placeholders whatever the case', () => {
    expect(isPlaceholderEmail('USER91@Temp.EzPrep.com')).toBe(true);
    expect(isPlaceholderEmail('me@example.com')).toBe(false);
    expect(isPlaceholderEmail('me@temp.ezprep.com.evil.com')).toBe(false);
    expect(isPlaceholderEmail(undefined)).toBe(false);
  });
});
