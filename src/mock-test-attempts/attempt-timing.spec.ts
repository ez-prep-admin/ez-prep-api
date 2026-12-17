import {
  getTimeoutVerdict,
  getElapsedSeconds,
  TimingFields,
} from './attempt-timing';

const now = Date.now();
const ago = (seconds: number) => new Date(now - seconds * 1000);

function single(overrides: Partial<TimingFields> = {}): TimingFields {
  return {
    status: 'IN_PROGRESS',
    startedAt: ago(30),
    timeConsumed: 0,
    durationInMinutes: 10,
    ...overrides,
  };
}

function sessionWise(
  index: number,
  sessions: Array<Record<string, unknown>>,
  overrides: Partial<TimingFields> = {},
): TimingFields {
  return {
    status: 'IN_PROGRESS',
    startedAt: ago(30),
    timeConsumed: 0,
    durationInMinutes: 0,
    isSessionWise: true,
    currentSessionIndex: index,
    sessions: sessions as unknown as TimingFields['sessions'],
    ...overrides,
  };
}

describe('attempt-timing', () => {
  describe('getTimeoutVerdict', () => {
    it('is NONE while time remains', () => {
      expect(getTimeoutVerdict(single(), now)).toBe('NONE');
    });

    it('is PAPER once a single timer is over', () => {
      expect(getTimeoutVerdict(single({ startedAt: ago(700) }), now)).toBe(
        'PAPER',
      );
    });

    it('counts consumed time from earlier pause cycles', () => {
      expect(
        getTimeoutVerdict(
          single({ timeConsumed: 590, startedAt: ago(20) }),
          now,
        ),
      ).toBe('PAPER');
      expect(
        getTimeoutVerdict(
          single({ timeConsumed: 500, startedAt: ago(20) }),
          now,
        ),
      ).toBe('NONE');
    });

    it('never times out a paused or closed attempt', () => {
      for (const status of ['PAUSED', 'SUBMITTED', 'EXPIRED']) {
        expect(
          getTimeoutVerdict(
            single({ status, startedAt: ago(9999), timeConsumed: 100 }),
            now,
          ),
        ).toBe('NONE');
      }
    });

    it('is SECTION for a non-last section and PAPER for the last', () => {
      const sessions = [
        { status: 'IN_PROGRESS', durationInMinutes: 5, startedAt: ago(600) },
        { status: 'LOCKED', durationInMinutes: 5 },
      ];
      expect(getTimeoutVerdict(sessionWise(0, sessions), now)).toBe('SECTION');
      expect(
        getTimeoutVerdict(
          sessionWise(1, [
            { status: 'SUBMITTED', durationInMinutes: 5, timeConsumed: 100 },
            {
              status: 'IN_PROGRESS',
              durationInMinutes: 5,
              startedAt: ago(600),
            },
          ]),
          now,
        ),
      ).toBe('PAPER');
    });

    it('is NONE for a section that was already closed as expired', () => {
      const sessions = [
        { status: 'EXPIRED', durationInMinutes: 5, timeConsumed: 300 },
        { status: 'LOCKED', durationInMinutes: 5 },
      ];
      expect(getTimeoutVerdict(sessionWise(0, sessions), now)).toBe('NONE');
    });

    it('fails open without a usable duration', () => {
      expect(
        getTimeoutVerdict(
          single({ durationInMinutes: undefined as unknown as number }),
          now,
        ),
      ).toBe('NONE');
    });
  });

  describe('getElapsedSeconds', () => {
    it('freezes at the persisted value when paused', () => {
      expect(
        getElapsedSeconds(
          single({ status: 'PAUSED', timeConsumed: 42, startedAt: ago(1000) }),
          now,
        ),
      ).toBe(42);
    });
  });
});
