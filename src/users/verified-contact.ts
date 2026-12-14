/**
 * Rules for the two contact details a student can prove with an OTP.
 * The response mapper and the write path share them so they cannot disagree.
 */
import { isPlaceholderEmail, placeholderEmailFor } from './placeholder-email';

export interface ContactState {
  email?: string;
  phoneNumber?: string;
  googleSub?: string;
  emailVerifiedAt?: Date;
  phoneVerifiedAt?: Date;
}

/**
 * A number is verified once stamped. Accounts created by mobile OTP before the
 * stamp existed still carry that number's placeholder email, which proves it.
 */
export function isPhoneVerified(user: ContactState): boolean {
  if (!user.phoneNumber) {
    return false;
  }
  return (
    Boolean(user.phoneVerifiedAt) ||
    user.email === placeholderEmailFor(user.phoneNumber)
  );
}

/** Google only shares verified addresses, so a linked Google account counts. */
export function isEmailVerified(user: ContactState): boolean {
  return (
    Boolean(user.email) &&
    !isPlaceholderEmail(user.email) &&
    Boolean(user.emailVerifiedAt || user.googleSub)
  );
}

export const VERIFIED_CONTACTS = {
  phone: {
    field: 'phoneNumber',
    stamp: 'phoneVerifiedAt',
    /** Fields that decide whether the current value is already verified. */
    proofFields: ['phoneVerifiedAt'],
    isVerified: isPhoneVerified,
    alreadySet: {
      error: 'PHONE_ALREADY_SET',
      message: 'This account already has a verified mobile number.',
    },
    inUse: {
      error: 'PHONE_IN_USE',
      message:
        'This mobile number is already linked to another account. Sign in with that number instead.',
    },
  },
  email: {
    field: 'email',
    stamp: 'emailVerifiedAt',
    proofFields: ['emailVerifiedAt', 'googleSub'],
    isVerified: isEmailVerified,
    alreadySet: {
      error: 'EMAIL_ALREADY_SET',
      message: 'This account already has a verified email address.',
    },
    inUse: {
      error: 'EMAIL_IN_USE',
      message: 'This email is already linked to another account.',
    },
  },
} as const;

export type ContactKind = keyof typeof VERIFIED_CONTACTS;
