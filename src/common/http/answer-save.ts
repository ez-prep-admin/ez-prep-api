/**
 * The mock test answer-save call: one per question, so a single attempt on a
 * long paper makes hundreds of them. It is left out of Observe and of the
 * success log. Failures still reach the exception filter.
 */
const ANSWER_SAVE_PATH =
  /^\/api\/v1\/mock-test-attempts\/[^/]+\/answer\/?(\?|$)/i;

export function isAnswerSaveRequest(req: {
  method?: string;
  url?: string;
}): boolean {
  return req.method === 'PATCH' && ANSWER_SAVE_PATH.test(req.url ?? '');
}
