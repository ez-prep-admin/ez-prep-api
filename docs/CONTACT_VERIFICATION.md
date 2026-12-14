# Verified phone and email

A student who signed in with mobile OTP can add an email, and a student who
signed in with Google can add a phone number. Both are proven with an MSG91 OTP.
The API never takes an email or phone number from the client: it reads the value
MSG91 reports for the widget's access token.

Neither step is mandatory. Email OTP is not a sign-in method.

## Rules

| Current value on the account | What the student can do |
| --- | --- |
| None, or the mobile sign-up placeholder email | Add one |
| Unverified (typed before this change) | Verify it, or replace it by verifying another |
| Verified | Nothing. Changes go through an admin |

A value that belongs to another account is refused. Accounts are never merged.

Verified means:

- `phoneVerified`: `phoneVerifiedAt` is set, or the account's email is that
  number's placeholder (`user<digits>@temp.ezprep.com`), which only a mobile OTP
  sign-up creates.
- `emailVerified`: a real email with `emailVerifiedAt` set or a linked Google
  account.

OTP sign-in stamps `phoneVerifiedAt`.

## API

`POST /api/v1/users/me/phone/verify` and `POST /api/v1/users/me/email/verify`

- Auth: JWT. Limit: 10 requests per minute.
- Body: `{ "accessToken": "<token from the MSG91 widget>" }`
- Success: `200 { message, data: <user profile> }`

| Case | Result |
| --- | --- |
| Token invalid or expired, or for the other channel | `400 OTP_VERIFICATION_FAILED` (never 401: the web client treats that as an expired session) |
| A different verified value already on the account | `409 PHONE_ALREADY_SET` / `EMAIL_ALREADY_SET` |
| Value owned by another account | `409 PHONE_IN_USE` / `EMAIL_IN_USE` |
| Account changed during the request | `409 CONTACT_CHANGED` (retry) |
| MSG91 unreachable | `503` |

`PATCH /api/v1/users/me` rejects `phoneNumber`, and rejects a new or different
`email` with `400 EMAIL_VERIFICATION_REQUIRED`. Re-sending the current real email
is ignored.

Admin routes (`POST /users`, `PATCH /users/:id`) still accept values without an
OTP. Changing a value there removes its verified stamp.

## Widget

One MSG91 widget serves both channels. Its verification type in the dashboard
must be "both mobile and email": a mobile-only or email-only widget ignores
`hideMethod` and shows its own channel. The web app passes `hideMethod: 'email'` for login and adding a phone,
and `hideMethod: 'mobile'` for adding an email. `hideMethod` is read by
`otp-provider.js` but is not in MSG91's published docs, so re-check it if the
popup ever offers the wrong channel.

The API does not rely on it: an email token is rejected on the phone paths,
including sign-in, and the reverse.

## Phone number index

Mongoose builds `phoneNumber_unique` at startup. The build fails silently while
two accounts share a number, so resolve duplicates first and confirm with
`db.users.getIndexes()`. A database from before this change may also list the old
`phoneNumber_1` index; it is redundant and can be dropped with
`db.users.dropIndex('phoneNumber_1')`.

## Known limits

- A student who never adds the second contact can still end up with two accounts.
- Google sign-in still links by email to an account whose email is unverified.
- A number set through the old `PATCH` by the wrong person is treated as theirs
  at the next OTP sign-in. The web profile never allowed editing it.
- Accounts already duplicated stay separate; adding the other contact reports
  "in use".
- `ez-prep-mobile` still has an editable email field. Saving a changed email
  there now shows the API's message.
