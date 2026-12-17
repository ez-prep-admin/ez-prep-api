/**
 * Enum representing the action a user should take for a mock test
 * Based on their attempt history
 */
export enum UserAttemptAction {
  /**
   * User has never attempted this mock test before
   */
  START = 'START',

  /**
   * User has a paused attempt, or an in-progress attempt that still has time
   * (a section that ran out of time on a session-wise paper still counts).
   * An in-progress attempt whose paper has timed out is treated as completed.
   */
  RESUME = 'RESUME',

  /**
   * User has completed (submitted, expired or timed out) this mock test at
   * least once. Reported regardless of `allowRetake`; POST /start enforces it.
   */
  RETAKE = 'RETAKE',
}
