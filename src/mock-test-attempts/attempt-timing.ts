/**
 * Pure attempt timing rules. No database access, so the attempts service, the
 * catalog (START / RESUME / RETAKE) and list endpoints all agree on whether an
 * attempt has run out of time.
 */

export interface TimingSession {
  status: string;
  durationInMinutes: number;
  startedAt?: Date;
  timeConsumed?: number;
}

export interface TimingFields {
  status: string;
  startedAt?: Date;
  timeConsumed?: number;
  durationInMinutes: number;
  isSessionWise?: boolean;
  sessions?: TimingSession[];
  currentSessionIndex?: number;
}

/**
 * NONE    - still within the running timer
 * SECTION - a non-last section ran out; the attempt is still resumable and the
 *           client must call sessions/complete
 * PAPER   - the whole paper ran out (single timer, or the last section)
 */
export type TimeoutVerdict = 'NONE' | 'SECTION' | 'PAPER';

export function getTimingSession<T extends TimingSession>(attempt: {
  isSessionWise?: boolean;
  sessions?: T[];
  currentSessionIndex?: number;
}): T | null {
  if (!attempt.isSessionWise || !attempt.sessions?.length) {
    return null;
  }
  return attempt.sessions[attempt.currentSessionIndex ?? 0] || null;
}

/** Seconds allowed for the running timer (current section when session-wise). */
export function getAllowedSeconds(attempt: TimingFields): number {
  const session = getTimingSession(attempt);
  if (session) {
    return session.durationInMinutes * 60;
  }
  return attempt.durationInMinutes * 60;
}

/**
 * Seconds consumed on the running timer: persisted time plus the live stretch
 * since `startedAt` while the clock is running. A paused or closed timer is
 * frozen at the persisted value.
 */
export function getElapsedSeconds(
  attempt: TimingFields,
  now: number = Date.now(),
): number {
  const session = getTimingSession(attempt);
  if (session) {
    if (
      attempt.status === 'PAUSED' ||
      session.status === 'PAUSED' ||
      session.status === 'SUBMITTED' ||
      session.status === 'EXPIRED' ||
      session.status === 'LOCKED'
    ) {
      return session.timeConsumed || 0;
    }
    const started = session.startedAt || attempt.startedAt;
    const live = started ? Math.floor((now - started.getTime()) / 1000) : 0;
    return (session.timeConsumed || 0) + live;
  }

  if (
    attempt.status === 'PAUSED' ||
    attempt.status === 'SUBMITTED' ||
    attempt.status === 'EXPIRED'
  ) {
    return attempt.timeConsumed || 0;
  }

  const live = attempt.startedAt
    ? Math.floor((now - attempt.startedAt.getTime()) / 1000)
    : 0;
  return (attempt.timeConsumed || 0) + live;
}

export function isLastTimingSession(attempt: TimingFields): boolean {
  return (
    (attempt.currentSessionIndex ?? 0) >= (attempt.sessions?.length || 1) - 1
  );
}

/** Whether, and how far, an attempt has run out of time. Only IN_PROGRESS attempts can time out. */
export function getTimeoutVerdict(
  attempt: TimingFields,
  now: number = Date.now(),
): TimeoutVerdict {
  if (attempt.status !== 'IN_PROGRESS') {
    return 'NONE';
  }
  const allowed = getAllowedSeconds(attempt);
  // Without a usable duration (malformed legacy data) never declare a timeout.
  if (!Number.isFinite(allowed)) {
    return 'NONE';
  }
  if (getElapsedSeconds(attempt, now) <= allowed) {
    return 'NONE';
  }
  const session = getTimingSession(attempt);
  if (session && session.status === 'IN_PROGRESS') {
    return isLastTimingSession(attempt) ? 'PAPER' : 'SECTION';
  }
  return 'PAPER';
}
