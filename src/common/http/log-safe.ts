/**
 * For anything about a request that goes to the logs. Query strings carry what
 * the caller typed (an email or phone in a search, a token in a link), and
 * line breaks would let a caller forge log lines.
 */
export function logPath(url = ''): string {
  return url.split('?')[0];
}

export function logText(text: string): string {
  return text
    .replace(/\?[^\s"'=]*=[^\s"']*/g, '')
    .replace(/[\p{Cc}\u2028\u2029]+/gu, ' ');
}
