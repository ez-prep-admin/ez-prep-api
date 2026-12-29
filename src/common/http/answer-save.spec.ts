import { isAnswerSaveRequest } from './answer-save';

const base = '/api/v1/mock-test-attempts';

describe('isAnswerSaveRequest', () => {
  it('matches saving an answer', () => {
    for (const url of [
      `${base}/abc123/answer`,
      `${base}/abc123/answer/`,
      `${base}/abc123/answer?t=1`,
    ]) {
      expect(isAnswerSaveRequest({ method: 'PATCH', url })).toBe(true);
    }
  });

  it('leaves every other attempt call alone', () => {
    for (const [method, url] of [
      ['POST', `${base}/start`],
      ['POST', `${base}/abc123/submit`],
      ['POST', `${base}/abc123/pause`],
      ['POST', `${base}/abc123/sessions/complete`],
      ['GET', `${base}/abc123/resume`],
      ['GET', `${base}/abc123`],
      ['POST', `${base}/abc123/answer`],
      ['PATCH', `${base}/abc123/answers`],
    ]) {
      expect(isAnswerSaveRequest({ method, url })).toBe(false);
    }
    expect(isAnswerSaveRequest({})).toBe(false);
  });
});
