# Email OTP flow: implementation guide for porting to ez-prep-api

**Audience:** a Claude Code session working in `ez-prep-api` (and its web client), which has never seen ExamFlex.
**Source of truth:** `examflex-api` (NestJS + Mongoose) and `examflex-app` (Next.js / React). ExamFlex was forked from ez-prep-api, so the two backends share a lot of structure. Everything below was read from the ExamFlex code. Where ez-prep-api may differ, this guide says what to check instead of guessing.

Reference commits in ExamFlex: `examflex-api` `5865afb` ("email otp flow (#21)") and `examflex-app` `e43f0a0` ("email otp flow (#29)"). The shorter design note `docs/EMAIL_VERIFICATION.md` in examflex-api covers the same feature. This guide is the replication-grade version.

---

## 1. What the feature is (and is not)

A signed-in user who has **no real email** adds one on their profile page by proving they own it:

1. They type the email and press **Verify**.
2. A dialog opens. The MSG91 OTP widget emails them a code.
3. They enter the code. MSG91 returns an **access token** to the browser.
4. The browser sends **only that token** to our API (`POST /users/me/email/verify`).
5. The API asks MSG91 "who does this token belong to?", gets the verified email back, and saves **that** email on the user with `emailVerifiedAt = now`.

It is **not a sign-in method**. There is no email login and no new session or JWT. It only attaches a verified email to an already-authenticated account.

### The one security rule everything is built around

> **The email that gets saved is the one MSG91 reports for the token. It is never taken from the request body.**

The browser types an email only to trigger the send. A client cannot verify address A and then save address B, because the API never reads an email from the client at all.

Why it matters in ExamFlex: accounts created by mobile OTP have no email, and the schema requires one, so they get a placeholder (`user<digits>@temp.examflex.com`). Previously `PATCH /users/me` let such a user set any email unverified. ExamFlex also has Google sign-in, which **links accounts by email**, so someone could type another person's Gmail and capture that person's next Google sign-in. Verified-only email closes that hole. (If ez-prep-api has no Google or email-based account linking, the feature is still correct, just less urgent.)

---

## 2. Architecture overview

```
Browser (profile page)                MSG91                         API
──────────────────────                ─────                         ───
type email → click Verify
 dialog mounts → widget init
 user ticks human check (hCaptcha)
 sendOtp("riya@example.com") ───────▶ emails the code
 user enters code
 verifyOtp("1234") ─────────────────▶ returns { message: "<accessToken>" }
 POST /api/v1/users/me/email/verify
   { accessToken } ────────────────────────────────────────────────▶
                                       POST control.msg91.com/api/v5/widget/verifyAccessToken
                                       { authkey, "access-token" } ◀──────
                                       reply contains the verified email
                                        check it is an email → lowercase
                                        UsersService.setVerifiedEmail(user, email)
 ◀──────────────────────────────────────────────── 200 { message, data: profile (emailVerified: true) }
 field locks, "Verified" badge shows
```

Two sides of the same MSG91 **OTP widget**:

- **Browser side:** the widget script (`https://verify.msg91.com/otp-provider.js`) is loaded in "custom UI" mode (`exposeMethods: true`). It sends and checks the code and renders only the human-check (hCaptcha). All other UI is ours.
- **Server side:** `MSG91_AUTH_KEY` is used with `verifyAccessToken` to turn the browser's token into a verified identifier.

### How the existing widget is reused (no new MSG91 widget)

ExamFlex already used one MSG91 widget for **mobile OTP** (login + onboarding). For email, the **same widget id and token** are reused. The only MSG91 dashboard change is on the widget configuration: the **Email** contact point is enabled and the sending domain is verified. No new widget id, no new env vars, and DLT does not apply to email. The widget decides SMS vs email from the `identifier` passed to `sendOtp`: a phone number (`919876543210`, country code, no `+`) goes by SMS; an email string goes by email.

Because the same widget serves both, the **backend verify call is also shared** (`/widget/verifyAccessToken`). The server cannot tell from the token alone whether it was a phone or an email OTP, so each verify method checks the *shape* of the returned identifier (see §4.1). That is the key backend change.

---

## 3. Prerequisites in ez-prep-api: check before coding

ExamFlex's email flow sits on top of pieces that were added in ExamFlex *after* the fork. Check each one in ez-prep-api and decide whether to add it or adapt.

| Dependency | In ExamFlex | Likely in ez-prep-api? | If missing |
| --- | --- | --- | --- |
| `Msg91Service.verifyAccessToken` + `MSG91_AUTH_KEY` env | yes, from the original OTP-login commit (`6e73f63`, Sept 2025, upstream ez-prep) | **Yes** (forked from there). Compare it with the "before" code in §4.1 | Add as in §4.1 |
| Phone OTP login via the widget | `POST /auth/verify-otp` | Yes | Not required for email, but the widget setup will exist |
| `User` schema with unique, lowercase `email` | required, unique, regex-matched | Probably | Email uniqueness is essential: the `E11000` handling in §4.5 relies on a unique index |
| `UsersService.findOne(id)` returning a response DTO via a mapper (`toResponse`-style) | yes | Probably, check naming | §4.6 hooks into the mapper |
| `isDeleted` / `isActive` flags on `User` | yes | Check | Drop that part of the guard in `setVerifiedEmail` if absent |
| **Placeholder email** (`placeholder-email.ts`) | ExamFlex-specific: mobile-OTP signups get `user<digits>@temp.examflex.com` | Check how ez-prep creates mobile-OTP users. If it also invents a placeholder email, port the same helper (change the domain constant). If it leaves email empty or stores something else, adapt `hasRealEmail` accordingly | See §4.5 |
| `OnboardingModule` / controller at `users/me` | ExamFlex-specific (phone verify, name + exam onboarding, profile gate) | Probably not | Put the endpoint on whichever controller owns `users/me/*` (e.g. `UsersController`). The onboarding module is only the host in ExamFlex |
| Profile gate (`@AllowIncompleteProfile`, `PROFILE_INCOMPLETE`) | ExamFlex-specific | Probably not | Ignore |
| `phoneVerifiedAt`, `setVerifiedPhone` | ExamFlex-specific, but it is the template for `setVerifiedEmail` | Probably not | Not needed. Only the pattern is reused |
| Google sign-in linking by email | yes (`googleSub`) | Check | Only affects the `emailVerified` computation (§4.6) |
| `@nestjs/throttler` | yes | Check | Use whatever rate limiting exists, or add it. Keep the 10/min limit |
| Global `ValidationPipe` with `whitelist`/`forbidNonWhitelisted` | yes | Check | Matters for the `PATCH` DTO (§4.7) |

---

## 4. Backend changes (NestJS)

Files changed in ExamFlex, in the order to implement them. Paths are examflex-api paths; map to ez-prep equivalents.

### 4.1 `src/auth/services/msg91.service.ts`: the core change

**Before** (the upstream ez-prep version): one method, `verifyAccessToken(accessToken)`, which called MSG91, parsed the reply inline, assumed the identifier was a phone number, validated length ≥ 10, and prefixed `+`.

**After:** the MSG91 call and reply parsing are extracted into a private `fetchVerifiedIdentifier`, and two public methods sit on top of it.

```ts
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

/**
 * The verified identifier from a verifyAccessToken reply, in any of the shapes
 * MSG91 has been seen to use. `message` only counts on a success reply, so an
 * error message is never mistaken for an identifier.
 */
function pickIdentifier(data: any): string | null {
  if (typeof data === 'string') return nonEmptyString(data);
  if (!data || typeof data !== 'object') return null;
  if (data.type === 'success') {
    const fromSuccess =
      nonEmptyString(data.data?.mobile) ??
      nonEmptyString(data.data?.email) ??
      nonEmptyString(data.data?.identifier) ??
      nonEmptyString(data.message);
    if (fromSuccess) return fromSuccess;
  }
  return nonEmptyString(data.mobile) ?? nonEmptyString(data.email);
}
```

`fetchVerifiedIdentifier(accessToken)` (private):

```ts
const response = await fetch('https://control.msg91.com/api/v5/widget/verifyAccessToken', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ authkey: this.authKey, 'access-token': accessToken }),
});
if (!response.ok) {
  // log status
  throw new HttpException('Failed to verify access token with MSG91', HttpStatus.INTERNAL_SERVER_ERROR); // 500
}
const responseText = await response.text();
this.logger.log(`MSG91 API raw response: ${responseText}`);   // see privacy note
let data: any;
try { data = JSON.parse(responseText); } catch { data = responseText; } // non-JSON body = the identifier itself
const identifier = pickIdentifier(data);
if (!identifier) {
  throw new HttpException('Invalid or expired access token', HttpStatus.UNAUTHORIZED); // 401
}
return identifier;
```

Public method 1: `verifyAccessToken` (existing phone flow, behaviour preserved). The **only** behavioural change is the added `@` rejection, so an email token can never become `+you@example.com`:

```ts
async verifyAccessToken(accessToken: string): Promise<string> {
  try {
    const phoneNumber = (await this.fetchVerifiedIdentifier(accessToken)).trim();
    if (!phoneNumber || phoneNumber.length < 10 || phoneNumber.includes('@')) {
      throw new HttpException('Invalid phone number received', HttpStatus.UNAUTHORIZED);
    }
    return phoneNumber.startsWith('+') ? phoneNumber : `+${phoneNumber}`;
  } catch (error) {
    if (error instanceof HttpException) throw error;
    throw new HttpException('Failed to verify access token', HttpStatus.INTERNAL_SERVER_ERROR);
  }
}
```

Public method 2: `verifyEmailAccessToken` (new):

```ts
async verifyEmailAccessToken(accessToken: string): Promise<string> {
  try {
    const email = (await this.fetchVerifiedIdentifier(accessToken)).trim().toLowerCase();
    if (!EMAIL_PATTERN.test(email)) {
      throw new HttpException('Invalid or expired access token', HttpStatus.UNAUTHORIZED);
    }
    return email;               // trimmed + lowercased, straight from MSG91
  } catch (error) {
    if (error instanceof HttpException) throw error;
    throw new HttpException('Failed to verify access token', HttpStatus.INTERNAL_SERVER_ERROR);
  }
}
```

Contract of the two methods:

| Method | Accepts | Rejects with 401 | Other failures |
| --- | --- | --- | --- |
| `verifyAccessToken` (phone) | 10+ chars, no `@`; returned with a leading `+` | anything containing `@`, anything short, or an unparseable/failed reply | MSG91 non-2xx or a thrown error → 500 |
| `verifyEmailAccessToken` | a string matching `EMAIL_PATTERN`; returned lowercased | anything that is not an email (including a phone number) | MSG91 non-2xx or a thrown error → 500 |

Notes:

- The `Msg91Service` constructor throws if `MSG91_AUTH_KEY` is missing. It was already like this, so no env change.
- `pickIdentifier` is deliberately tolerant because MSG91's reply shape has varied. Order on a `type:"success"` reply: `data.mobile`, `data.email`, `data.identifier`, `message`. Otherwise top-level `mobile`, then `email`. The "don't use `message` unless success" rule stops an error string from being treated as an identifier. **Keep this order**: phone login already depends on `mobile` coming first.
- Native Node `fetch` is used (Node 18+), no HTTP client dependency.
- **Privacy:** the raw MSG91 reply is logged (it already was, for phones). It now contains email addresses, so these logs are personal data. Consider redacting if ez-prep's logs are shipped anywhere.
- Unrelated dead code in the file (`formatPhoneNumber`) is untouched.
- `Msg91Service` must be exported from `AuthModule` and importable by whichever module hosts the endpoint (ExamFlex: `AuthModule` exports `Msg91Service`; `OnboardingModule` imports `AuthModule` and `UsersModule`).

### 4.2 `src/onboarding/dto/verify-email.dto.ts` (new)

```ts
import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class VerifyEmailDto {
  @ApiProperty({
    description:
      'Access token returned by the MSG91 widget after the learner entered the emailed OTP. The email address is taken from MSG91, never from the client.',
  })
  @IsString({ message: 'Access token must be a valid string' })
  @IsNotEmpty({ message: 'Access token is required' })
  @MaxLength(4096)
  accessToken: string;
}
```

No `email` field, by design.

### 4.3 Controller endpoint (`OnboardingController`, base path `users/me`)

```ts
@Post('email/verify')
@HttpCode(HttpStatus.OK)
@Throttle({ default: { limit: 10, ttl: 60000 } })
@ApiOperation({ summary: 'Verify and attach an email address', /* … */ })
@ApiResponse({ status: 200, type: UserResponseDto })
@ApiBadRequestResponse({ description: 'Invalid or expired verification' })
@ApiConflictResponse({ description: 'Address belongs to another account, or the account already has a different email' })
async verifyEmail(
  @GetUser() user: UserResponseDto,
  @Body() dto: VerifyEmailDto,
): Promise<{ message: string; data: UserResponseDto }> {
  const data = await this.onboarding.verifyEmail(user.id, dto.accessToken);
  return { message: 'Email verified', data };
}
```

- Class-level `@UseGuards(JwtAuthGuard)` and `@ApiBearerAuth('JWT-auth')` apply: it requires a signed-in user.
- Full path: `POST /api/v1/users/me/email/verify`.
- Returns **200** (not 201), body `{ message: "Email verified", data: <UserResponseDto> }`. The web client reads `data`.
- 10 requests/minute throttle.
- In ExamFlex this route is **not** `@AllowIncompleteProfile` (it is a profile-page action behind the onboarding gate). `@AllowIncompleteProfile` was moved from the controller class down onto `phone/verify` and `onboarding` so those two stay open exactly as before. Irrelevant if ez-prep has no profile gate.

### 4.4 Service method (`OnboardingService.verifyEmail`)

```ts
async verifyEmail(userId: string, accessToken: string): Promise<UserResponseDto> {
  let email: string;
  try {
    email = await this.msg91.verifyEmailAccessToken(accessToken);
  } catch (error) {
    if (error instanceof HttpException && error.getStatus() < 500) {
      // Not 401: the web client treats 401 as "session expired".
      throw new BadRequestException({
        statusCode: 400,
        error: 'OTP_VERIFICATION_FAILED',
        message: 'We could not verify that code. It may have expired, so please request a new one.',
      });
    }
    this.logger.error(`MSG91 email verification unavailable: ${(error as Error)?.message}`);
    throw new ServiceUnavailableException(
      'Email verification is temporarily unavailable. Please try again shortly.',
    );
  }
  return this.users.setVerifiedEmail(userId, email);
}
```

**Important error-mapping decision:** a bad/expired token (MSG91 401 from `Msg91Service`) is converted to **400** `OTP_VERIFICATION_FAILED`, never 401. The web client treats any 401 as "session expired", rotates tokens and bounces the user to login. If ez-prep's client behaves the same, keep this. MSG91 unreachable or erroring (500) becomes **503**. This is exactly the mapping the existing `verifyPhone` uses.

The service depends on `Msg91Service` and `UsersService`.

### 4.5 `UsersService.setVerifiedEmail` (new)

```ts
async setVerifiedEmail(userId: string, email: string): Promise<UserResponseDto> {
  const user = await this.userModel.findById(userId).exec();
  if (!user || user.isDeleted || !user.isActive) {
    throw new NotFoundException(`User with ID "${userId}" not found`);
  }

  const normalized = email.trim().toLowerCase();
  const hasRealEmail = Boolean(user.email) && !isPlaceholderEmail(user.email);
  if (hasRealEmail && user.email.toLowerCase() !== normalized) {
    throw new ConflictException({
      statusCode: 409, error: 'EMAIL_ALREADY_SET',
      message: 'This account already has an email address.',
    });
  }

  const emailInUse = () => new ConflictException({
    statusCode: 409, error: 'EMAIL_IN_USE',
    message: 'This email belongs to another ExamFlex account.',   // change brand name for ez-prep
  });

  const owner = await this.userModel
    .findOne({ email: normalized, _id: { $ne: user._id } })
    .select('_id').lean().exec();
  if (owner) throw emailInUse();

  try {
    await this.userModel
      .updateOne({ _id: user._id }, { $set: { email: normalized, emailVerifiedAt: new Date() } })
      .exec();
  } catch (error) {
    if ((error as { code?: number })?.code === 11000) throw emailInUse(); // two requests racing
    throw error;
  }
  return this.findOne(userId);   // fresh response DTO
}
```

Outcome table:

| Situation | Result |
| --- | --- |
| User not found / deleted / inactive | `404` |
| User has no email, or only the placeholder | email saved, `emailVerifiedAt = now` |
| Same real email already on the account (any case) | `emailVerifiedAt` re-stamped, email unchanged |
| A *different* real email already on the account | `409 EMAIL_ALREADY_SET` |
| Another account owns that email | `409 EMAIL_IN_USE` |
| Race: unique index fires (`E11000`) | `409 EMAIL_IN_USE` |

Error codes live in the `error` field of the exception body (`{ statusCode, error, message }`). The web client surfaces `message`.

**Placeholder email helper** (`src/users/placeholder-email.ts`), ExamFlex-specific; port only if ez-prep invents placeholder emails for mobile-OTP signups:

```ts
const PLACEHOLDER_EMAIL_DOMAIN = 'temp.examflex.com';
export function placeholderEmailFor(phoneNumber: string): string {
  return `user${phoneNumber.replace(/\D/g, '')}@${PLACEHOLDER_EMAIL_DOMAIN}`;
}
export function isPlaceholderEmail(email: string | undefined | null): boolean {
  return typeof email === 'string' && email.toLowerCase().endsWith(`@${PLACEHOLDER_EMAIL_DOMAIN}`);
}
```

It is used by (a) the OTP login resolver to create the user (`StudentAccountResolver.resolveOtp`), and (b) `setVerifiedEmail`, `updateMe` and the response mapper to decide whether an account "has a real email". **In ez-prep, replace `isPlaceholderEmail` with whatever identifies "no real email" there.** If ez-prep users can simply have no email, `hasRealEmail = Boolean(user.email)`.

### 4.6 Schema and response DTO

`src/users/schemas/user.schema.ts`: one new optional field. **No migration** (existing documents just lack it):

```ts
/** When ownership of `email` was proven with an email OTP (MSG91). */
@Prop()
emailVerifiedAt?: Date;
```

`src/users/dto/user-response.dto.ts`: new exposed field:

```ts
@ApiProperty({ description: 'True once the email has been proven with an email OTP, or comes from a linked Google account. Always false for the placeholder email of mobile-only accounts.', example: true })
@Expose()
emailVerified: boolean;
```

`UsersService` response mapper (the function that builds `UserResponseDto`, where `phoneVerified` etc. are computed): add the computed flag and **strip the raw timestamp**:

```ts
// Google only shares verified addresses, so a linked Google account counts.
obj.emailVerified =
  typeof obj.email === 'string' &&
  !isPlaceholderEmail(obj.email) &&
  Boolean(obj.emailVerifiedAt || obj.googleSub);
delete obj.emailVerifiedAt;
```

Semantics: `emailVerified = real email && (emailVerifiedAt set || Google account linked)`. Google-linked accounts count as verified because Google only shares addresses with `email_verified: true`, which covers existing Google users without a migration. Real emails added earlier through the old unverified `PATCH` stay as they are: locked, `emailVerified: false`. If ez-prep has no Google linking, drop the `googleSub` term. If ez-prep has other trusted email sources (e.g. admin-created users), decide whether they count.

### 4.7 Closing the old unverified path: `PATCH /users/me`

Without this the feature is bypassable, so it is part of the change.

`UpdateMeDto` (`src/users/dto/update-me.dto.ts`): remove `@IsEmail` and the lowercase `@Transform` from `email`, make it an untyped deprecated property that is accepted but never used:

```ts
@ApiPropertyOptional({
  description: 'Not accepted: always rejected with EMAIL_VERIFICATION_REQUIRED. Use POST /users/me/email/verify.',
  deprecated: true,
})
@IsOptional()
email?: unknown;
```

It is kept on the DTO (instead of deleted) so that, under `whitelist`/`forbidNonWhitelisted`, old clients that still send `email` get the explicit error below instead of a generic validation error. Remove the now-unused `IsEmail` import.

`UsersService.updateMe` replaced the old "add once / `EMAIL_LOCKED` / uniqueness" block with:

```ts
if (dto.email !== undefined) {
  const current = await this.userModel.findById(id).select('email').lean().exec();
  if (!current) throw new NotFoundException(`User with ID "${id}" not found`);

  const sent = typeof dto.email === 'string' ? dto.email.trim().toLowerCase() : null;
  const unchanged =
    sent !== null &&
    Boolean(current.email) &&
    !isPlaceholderEmail(current.email) &&
    current.email.toLowerCase() === sent;

  if (!unchanged) {
    throw new BadRequestException({
      statusCode: 400,
      error: 'EMAIL_VERIFICATION_REQUIRED',
      message: 'Verify your email with a code to add it.',
    });
  }
}
// … and the `$set` no longer includes email:
//   if (dto.email !== undefined) $set.email = dto.email;   ← deleted
```

Behaviour:

- A new or different email → `400 EMAIL_VERIFICATION_REQUIRED`; **nothing** in that request is written (including other fields).
- Re-sending the account's *current real* email unchanged (any case, surrounding spaces) is accepted and ignored. This keeps clients that always post the whole form working.
- The old `403 EMAIL_LOCKED` and the old `409` uniqueness check are gone from `updateMe`. The `ConflictException`/`ForbiddenException` imports may still be used elsewhere; check before removing.
- Update the controller's Swagger text for `PATCH /users/me` accordingly.

Do not change admin-side edit routes (`PATCH /users/:id`); ExamFlex deliberately left them alone.

### 4.8 Module wiring

No new module in ExamFlex beyond the existing ones: `OnboardingModule` imports `AuthModule` (for `Msg91Service`) and `UsersModule`. In ez-prep, put the controller method, service method and DTO wherever fits, but ensure the host module can inject both `Msg91Service` (exported by `AuthModule`) and `UsersService`.

### 4.9 Environment

Nothing new on the API: `MSG91_AUTH_KEY` already exists for phone OTP.

### 4.10 API contract summary

`POST /api/v1/users/me/email/verify` (JWT required, 10 req/min)

Request: `{ "accessToken": "<MSG91 widget token, ≤ 4096 chars>" }`

| Case | Response |
| --- | --- |
| Success | `200 { message: "Email verified", data: UserResponseDto }` with `emailVerified: true` |
| Token invalid/expired, or it verified a phone number | `400` `{ error: "OTP_VERIFICATION_FAILED", message: "We could not verify that code. It may have expired, so please request a new one." }` |
| Different real email already on the account | `409 EMAIL_ALREADY_SET` |
| Address belongs to another account (incl. race) | `409 EMAIL_IN_USE` |
| MSG91 unreachable / erroring | `503` ("Email verification is temporarily unavailable…") |
| User deleted / inactive | `404` |
| No/invalid JWT | `401` (normal auth) |
| Throttled | `429` |

`PATCH /api/v1/users/me` with `email`: `400 EMAIL_VERIFICATION_REQUIRED`, unless it is the current real email (ignored).

---

## 5. Web client changes (examflex-app: Next.js 16 App Router, React 19, Tailwind)

ez-prep's web client is a different codebase and may be a different stack. Everything MSG91-specific here is plain browser JS and portable. Re-skin the UI to ez-prep's design system. The files and responsibilities:

| ExamFlex file | Role | Status |
| --- | --- | --- |
| `lib/auth/otp-widget.ts` | Promise wrapper over the MSG91 widget globals | existed for phone OTP, small edits |
| `hooks/use-otp-verification.ts` | The shared state machine: load + start the widget, send/verify/resend, countdown, captcha fit, retry | **new**, extracted from the phone form |
| `components/auth/otp-captcha-box.tsx` | Container the widget draws the human check into | **new**, extracted |
| `lib/auth/otp-theme.ts` | Per-surface Tailwind class sets | **new**, extracted |
| `components/auth/otp-code-input.tsx` | Row of digit boxes over one real `<input>` | existed |
| `components/auth/mobile-otp-form.tsx` | Phone form, rewritten on top of the hook (386 lines removed) | refactor, behaviour unchanged |
| `components/profile/email-verify-dialog.tsx` | The email dialog | **new** |
| `components/profile/profile-contact-form.tsx` | Email field states + Verify button + Verified badge | modified |
| `components/profile/profile-view.tsx` | Opens the dialog, applies the returned profile | modified |
| `lib/api/onboarding.ts` → `verifyMyEmail` | API call | **new function** |
| `lib/api/users.ts` | parse `emailVerified` | modified |
| `lib/profile/validate.ts`, `map-user.ts`, `types/*`, `static-data.ts` | email moves out of the Save flow | modified |
| `next.config.ts` | CSP allowlists for MSG91 and hCaptcha | already present for phone OTP |

If ez-prep's client does **not** already use the widget in custom-UI mode (`exposeMethods: true`), it needs the whole stack (widget wrapper → hook → dialog). If it already has a phone OTP form, the best path is the same refactor ExamFlex did: extract the shared hook from it so phone and email share one implementation.

### 5.1 Environment (browser, public values)

```
NEXT_PUBLIC_MSG91_WIDGET_ID=...     # same widget as phone OTP
NEXT_PUBLIC_MSG91_TOKEN_AUTH=...    # same widget token
```

Both are public by design (they ship in the browser). No new variables for email.

### 5.2 CSP (only if the app enforces one)

ExamFlex's `next.config.ts` already allowlists, for phone OTP, in `script-src`, `connect-src` and `frame-src`: `https://verify.msg91.com`, `https://control.msg91.com`, `https://api.msg91.com`, `https://js.hcaptcha.com`, `https://*.hcaptcha.com`, `https://hcaptcha.com` (`style-src` for hCaptcha too; `frame-src` also `https://newassets.hcaptcha.com`; `form-action` allows hCaptcha). Email needed **no CSP change**. Check that ez-prep's allowlist includes the same hosts.

### 5.3 `lib/auth/otp-widget.ts`: the widget wrapper (reference implementation)

Thin, promise-based wrapper over globals that `otp-provider.js` attaches to `window`. Key pieces:

```ts
export const MSG91_SCRIPT_SRC = "https://verify.msg91.com/otp-provider.js";

// window globals the widget provides once initSendOTP runs with exposeMethods:true
//   initSendOTP(config)                    (available as soon as the script loads)
//   sendOtp(identifier, ok?, fail?)
//   retryOtp(channel | null, ok?, fail?)
//   verifyOtp(code, ok?, fail?)
//   getWidgetData()                        (dashboard settings: otpLength, retryTime, retryCount)
//   isCaptchaVerified()

export const DEFAULT_OTP_SETTINGS = { otpLength: 4, retryTimeSec: 60, retryCount: 2 };
const CALL_TIMEOUT_MS = 25_000;
const READY_TIMEOUT_MS = 5_000;
```

Functions:

- `loadOtpScript()`: injects the `<script async>` once per page (cached in a module-level promise; resets on error so it can be retried). Resolves immediately if `window.initSendOTP` already exists.
- `initOtpWidget(captchaElementId)`: clears the captcha container's `innerHTML` (so the checkbox is never rendered twice), then calls:
  ```ts
  window.initSendOTP({
    widgetId: process.env.NEXT_PUBLIC_MSG91_WIDGET_ID,
    tokenAuth: process.env.NEXT_PUBLIC_MSG91_TOKEN_AUTH,
    identifier: "",
    exposeMethods: true,
    captchaRenderId: captchaElementId,
    success: () => undefined,   // results come through each method's own callbacks;
    failure: () => undefined,   // handling the config-level ones too would act on every event twice
  });
  ```
  Safe to call again, and it **must** be re-called after each use because the captcha is spent after one use.
- `waitForOtpMethods(timeout = 5s)`: polls every 50 ms until `sendOtp`, `verifyOtp` and `retryOtp` exist on `window`.
- `readWidgetSettings()`: reads `window.getWidgetData()` and returns `{ otpLength (3–8), retryTimeSec (10–600), retryCount (0–10) }` from `otpLength` / `retryTime` / `retryCount`, falling back to the defaults for anything missing or out of range. The code length and resend rules therefore come from the MSG91 dashboard, never hard-coded.
- `callWidget(invoke, onSuccess)`: the core promisifier. Wraps a callback-style widget call in a promise with a 25 s timeout (rejects with `{ message: "This is taking too long. Please try again." }`), a `settled` flag so only the first outcome counts, and a `try/catch` around `onSuccess` so a throw there rejects instead of leaving the promise pending forever.
- `sendOtp(identifier)`: `window.sendOtp(identifier, ok, fail)`. **For email, pass the email string as-is** (lowercased). For phones the format is `91XXXXXXXXXX` (`toWidgetIdentifier` = `"91" + digits`, no `+`).
- `resendOtp(channel = null)`: `window.retryOtp(channel, ok, fail)`. `null` = the widget's default channel. There is an exported `EMAIL_RETRY_CHANNEL = "3"` for the case where MSG91 resends an email code by SMS (custom widget config). It is **not** used today; the dialog passes nothing. Wire it into the hook's `resendChannel` option only if that misbehaviour appears.
- `verifyOtpCode(code)`: `window.verifyOtp(code, ok, fail)`. On success, MSG91 returns the **access token in the `message` field** of the callback payload. `extractMsg91AccessToken(data)` returns `data.message.trim()` or `null`; `null` raises "We could not confirm that code. Please try again."
- `isCaptchaVerified()`: wraps `window.isCaptchaVerified?.()` in try/catch. Used to turn a failed `sendOtp` into "Please tick “I am human”, then send the code again."
- `otpErrorMessage(error, fallback)`: normalizes whatever the widget rejects with (string, `{message}`, anything) into a readable sentence.
- `isCaptchaVerified`, `resetOtpWidgetForTests` and the typed `Window` globals declaration complete the file.

The only edits to this file for email were: a new `EMAIL_RETRY_CHANNEL` constant, and neutral copy ("Verification is not ready." instead of "Phone verification is not ready.") because the helpers are now shared.

### 5.4 `hooks/use-otp-verification.ts`: the shared flow

Signature:

```ts
useOtpVerification({
  captchaElementId: string,   // one id per page; the dialog uses "msg91-email-captcha", the phone form "msg91-captcha"
  onVerified: (accessToken: string, target: string) => Promise<OtpVerifiedOutcome>,
  resendChannel?: string | null,
})
type OtpVerifiedOutcome =
  | { ok: true }
  | { ok: false; message: string; retryable: boolean };
```

State it owns: `widget: "loading" | "ready" | "failed"`, `step: "start" | "code"`, `target` (the number/email shown), `code`, `busy: "sending" | "verifying" | "finishing" | "resending" | null`, `error`, `notice`, `settings` (from the widget), `resendsUsed`, `nextResendAt`/`now` (countdown), `pendingToken` (a verified token awaiting our API), captcha scaling `captchaFit`.

Behaviour:

1. **Start effect:** on mount (and on "Try again", via a `loadAttempt` counter): `loadOtpScript()` → `initOtpWidget(captchaElementId)` → `waitForOtpMethods()` → `readWidgetSettings()` → `widget = "ready"`. Any failure → `widget = "failed"`. A `cancelled` flag guards against unmount.
2. **`send(identifier, display)`:** ignored if busy or not ready. Calls `sendOtp(identifier)`. On failure shows the captcha hint if `isCaptchaVerified() === false`, else the widget's message. On success: re-read settings, store `target = display`, clear the code, `resendsUsed = 0`, start the resend countdown (`now + retryTimeSec`), `step = "code"`. For email: `send(email, email)`. For phone: `send("91" + digits, digits)`.
3. **`verify(value)`:** requires `value.length === settings.otpLength`. Calls `verifyOtpCode`; on failure clears the code and shows the reason (a wrong code just stays on the code step). On success calls `finish(token, target)`.
4. **`finish(token, value)`:** stores `pendingToken`, `busy = "finishing"`, awaits `onVerified(token, value)`.
   - `{ ok: true }`: stay in "finishing" (parent navigates or replaces the form; it must not look clickable again).
   - `{ ok: false, retryable: true }`: keep the step and token, show the message. The UI offers **Try again** (`retryFinish()` re-submits the same token **without a new code**).
   - `{ ok: false, retryable: false }`: `backToStart(message)`: reset step/code/token, show the message and **re-init the widget** (fresh captcha).
5. **`resend()`:** `resendOtp(resendChannel)`, restart the countdown, `resendsUsed++`, clear the code, notice "A new code is on its way." UI shows "Resend code in m:ss", then a Resend link, then, once `resendsLeft <= 0`, "Didn’t get it? Try again in a few minutes."
6. **Captcha fit:** hCaptcha's normal checkbox is a fixed 303×78 widget, wider than a phone-width card. A `ResizeObserver` on the container computes `scale = clamp(available/304, 0.5, 1)` and the box height. `OtpCaptchaBox` applies `transform: translateX(-50%) scale(...)`. The captcha container is **always mounted** and only hidden with CSS, because MSG91 keeps a reference to the element.
7. A `mounted` ref prevents state updates after unmount. `formatCountdown(sec)` → `m:ss`.

### 5.5 `components/auth/otp-captcha-box.tsx`

A wrapper `div` (the measured box, `hidden` when not visible) around an inner `div` with `id={elementId}` (where MSG91 renders the checkbox), positioned absolutely, `width: 304`, centred and scaled by the hook's `captchaFit`.

### 5.6 `components/auth/otp-code-input.tsx` (existing)

N digit boxes backed by **one** real `<input>` (keeps paste, mobile one-time-code autofill and screen readers working). Strips non-digits, caps to `length`, calls `onComplete` when the last digit is entered. The email dialog uses it with `length = settings.otpLength` so the code verifies itself on the last digit.

### 5.7 `components/profile/email-verify-dialog.tsx`

Props: `{ email (trimmed, lowercased, format-checked), onVerified(profile), onClose() }`.
**Mount it only while open**, because the widget starts on mount.

```tsx
async function handleVerified(accessToken: string): Promise<OtpVerifiedOutcome> {
  const result = await verifyMyEmail(accessToken);
  if (result.ok) { onVerified(result.data); return { ok: true }; }
  // network/server trouble: the same code can be submitted again.
  // Anything else (expired code, email on another account) needs a fresh start.
  const transient = result.status === undefined || result.status >= 500;
  return { ok: false, retryable: transient, message: result.message };
}
const otp = useOtpVerification({ captchaElementId: "msg91-email-captcha", onVerified: handleVerified });
```

Screens:

1. **Start**: "Sending to {email}" card, the human check, **Send code** (`otp.send(email, email)`; shows "Getting ready…" while the widget loads and "Sending code…" while sending) and **Use a different email** (closes).
2. **Code**: "Enter the N-digit code", "Sent to {email} · Change email", the digit boxes (auto-verifies on the last digit), a **Verify** button, the resend countdown, and the hint "Can’t find it? Check your spam or promotions folder."
3. **Finishing**: "Saving your email…". Close button and dismissal are disabled in this state (`dismissible={!finishing}`).
4. **Widget failed**: "We couldn’t load email verification. Check your connection and try again." + **Try again** (`retryLoad`).

Failure handling:

- Wrong code → boxes clear, reason shown.
- Network error or 5xx from our API → the verified token is kept, and **Try again** re-submits it without a new code.
- Any other API error (`EMAIL_IN_USE`, `EMAIL_ALREADY_SET`, `OTP_VERIFICATION_FAILED`) → back to the start step with the API's `message` and a fresh human check.

Container: ExamFlex's `AttemptModal` (focus trap, Escape, focus returns to the Verify button). Use the equivalent accessible modal in ez-prep. Theme is the `study` class set from `otp-theme.ts`.

### 5.8 `lib/auth/otp-theme.ts`

A `Record<"landing" | "study", OtpTheme>` of Tailwind class strings (`label, input, prefix, primary, secondary, link, muted, error, notice, slot, slotActive, spinner`) so the same hook-driven forms can be skinned for the landing page vs the in-app area. Pure styling; recreate in ez-prep's design tokens.

### 5.9 `lib/api/onboarding.ts` → `verifyMyEmail`

```ts
export async function verifyMyEmail(accessToken: string): Promise<ApiResult<ApiUserProfile>> {
  try {
    const response = await apiFetch("/api/v1/users/me/email/verify", {
      method: "POST",
      body: JSON.stringify({ accessToken }),
    });
    return parseProfileResponse(response, "We could not verify that email. Please try again.");
  } catch {
    return networkApiFailure(NETWORK_FAILURE);   // result.status === undefined
  }
}
```

It is identical in shape to `verifyMyPhone`. `parseProfileResponse` returns `{ ok: true, data }` or `{ ok: false, status, message }`, where `message` is the API's `message`. `status` being `undefined` means a network failure, and the dialog uses that to decide retryable vs not. **The email is never sent from the browser.**

### 5.10 Profile page integration

`lib/api/users.ts` (`parseApiUserProfile`): copy `emailVerified` when it is a boolean. `types/user.ts`: add `emailVerified?: boolean` to `ApiUserProfile`, and **remove `email` from `UpdateMyProfilePayload`**.

`lib/profile/map-user.ts`:
- `ProfileUser` gains `emailVerified = email.length > 0 && profile.emailVerified === true`. `emailLocked = email.length > 0` (the placeholder maps to an empty displayed email, so those users can add one).
- `buildUpdatePayload(draft, saved)` now sends only `name`. It never sends the phone or the email.

`lib/profile/validate.ts`:
- `validateProfileContact` no longer validates email (Save does not send it).
- New `emailVerifyError(email)`: `"Add an email address."` when empty, `"That email does not look right."` when not matching the pattern, else `null`. It runs before opening the dialog.
- `isProfileContactDirty` ignores email: a typed, unverified email does **not** enable Save.

`components/profile/profile-contact-form.tsx`, email field states:

| State | Shown |
| --- | --- |
| No real email (none or placeholder) | Editable input + **Verify** button (disabled while empty or saving) + hint "We’ll email you a code to confirm it’s yours." Enter inside the field triggers verify and `preventDefault`s so it never submits the form. |
| Real and verified (`emailLocked && emailVerified`) | Disabled input + green **Verified** badge (`BadgeCheck` icon) |
| Real, not verified (added before this change) | Disabled input, no badge |

New props: `emailVerified?: boolean`, `onVerifyEmail: () => void`.

`components/profile/profile-view.tsx`:
- State `verifyingEmail: string | null` (the email being verified; non-null means the dialog is open).
- `handleVerifyEmail(ready)`: runs `emailVerifyError`, and either sets a field error or `setVerifyingEmail(draft.email.trim().toLowerCase())`.
- `handleEmailVerified(ready, profile)`: closes the dialog, `applyUser(mapApiUserToProfileUser(profile), { name: ready.draft.name })` and shows "Email verified."
- `applyUser(user, keep)` now takes `keep: Partial<ProfileContact>` so finishing one action never wipes the other's unsaved draft (an unsaved name edit survives verification; a typed-but-unverified email survives a name save). A locked email always shows the server's value.
- Save with no changes: `saved = { ...sanitized, email: ready.saved.email }` (email is never "saved" here).
- Status banner success set becomes `{"Saved.", "Email verified."}`.
- Renders `<EmailVerifyDialog>` only when `verifyingEmail` is set.

### 5.11 Phone form refactor (regression-sensitive)

`MobileOtpForm` was rewritten onto the shared hook with identical markup, copy, captcha id (`msg91-captcha`), identifier format (`91` + 10 digits) and resend channel. Its existing tests pass unchanged. If ez-prep already has a phone OTP form, either refactor it onto the extracted hook (best, one implementation) or leave it alone and build the email dialog on a copy of the hook. Do not break phone login while doing this.

---

## 6. MSG91 dashboard setup (done manually by the owner, outside code)

Per the author's design note (not verifiable from code):

- In the OTP widget's settings, enable the **Email** contact point alongside mobile.
- The email **sending domain** must be verified in MSG91 so the OTP mails deliver.
- DLT registration does not apply to email.
- Code length, retry time and retry count are read by the web client from `getWidgetData()` at runtime; no code change is needed when they change in the dashboard.

Ask the user whether ez-prep's MSG91 widget already has Email enabled and a verified domain; without that, `sendOtp(email)` fails at runtime even if all code is correct.

---

## 7. Tests added in ExamFlex (use them as a checklist)

API:
- `src/auth/services/msg91.service.spec.ts`: phone path reply shapes (`data.mobile`, `message`, top-level `mobile`, plain-text body), phone path rejects an email token, error-reply `message` not read as an identifier; `verifyEmailAccessToken` happy path, rejects a phone token, error reply, empty body, JSON `null`, non-2xx → 500, wrapped fetch errors.
- `src/users/users.onboarding.spec.ts`: `setVerifiedEmail` (including swapping an existing real email → refused, and a duplicate-key race → `EMAIL_IN_USE`); `PATCH` rules (new email → `EMAIL_VERIFICATION_REQUIRED`, current email re-sent accepted, nothing written on rejection); `emailVerified` computation (placeholder, `emailVerifiedAt`, Google).
- `src/onboarding/onboarding.service.spec.ts`: error mapping (401 → 400 `OTP_VERIFICATION_FAILED`, 5xx → 503).
- `src/onboarding/profile-gate-wiring.spec.ts`: `phone/verify` and `onboarding` stay gate-exempt, `email/verify` stays gated.

Web:
- `components/profile/email-verify-dialog.test.tsx`, `components/profile/profile-view.test.tsx`, `lib/api/onboarding.test.ts`, `lib/api/users.test.ts`, `lib/profile/*.test.ts`, `lib/auth/otp-widget.test.ts`, and the unchanged `mobile-otp-form.test.tsx`.

---

## 8. Suggested implementation order for ez-prep-api

1. **Audit** (§3): compare ez-prep's `Msg91Service`, `User` schema, response mapper, `updateMe`, and any placeholder-email handling. Decide the "has a real email" rule.
2. **Backend:** `Msg91Service` refactor (§4.1), then `VerifyEmailDto`, then `UsersService.setVerifiedEmail` + schema `emailVerifiedAt` + response DTO/mapper `emailVerified`, then the service method and controller endpoint, then lock down `PATCH /users/me` (§4.7), then tests.
3. **Verify no regressions:** phone OTP login must behave the same (the `@` rejection is the only change to `verifyAccessToken`).
4. **Web:** wrapper (§5.3) → hook (§5.4) → captcha box → dialog → profile page integration → API client call → validation/mapping changes. Refactor any phone OTP form onto the hook if one exists.
5. **MSG91 dashboard** check (§6), then the manual test below.

### Manual test

As a user with no real email, on the profile page:

1. Add an email, press Verify, tick the human check, send the code, enter it. The field locks with the **Verified** badge.
2. `GET /users/me` now returns `emailVerified: true`.
3. Try a wrong code, a resend, and an address owned by another account (expect `EMAIL_IN_USE` message and a return to the start step).
4. `PATCH /users/me` with a different email returns `400 EMAIL_VERIFICATION_REQUIRED`.
5. Confirm phone login and any Google sign-in still work.

---

## 9. Gotchas

- **Never read the email from the request.** The whole security model depends on it.
- **Never return 401 for a bad OTP token** from this endpoint; use 400 `OTP_VERIFICATION_FAILED`, otherwise the web client's session-expiry handling fires.
- **Keep `pickIdentifier`'s field order** (`mobile` before `email`); phone login depends on it.
- **The captcha is single use.** Re-init the widget after any completed or failed attempt (`backToStart` does).
- **Mount the dialog only while open**; the widget starts on mount, and the captcha container must stay mounted (hidden, not removed) across steps.
- **Use one captcha element id per widget instance on a page**; two simultaneous widgets with the same id break.
- **Raw MSG91 replies are logged** and now include emails. Treat or redact accordingly.
- **Brand strings** in error copy (e.g. "belongs to another ExamFlex account", the placeholder domain) must be changed for ez-prep.
- This guide describes ExamFlex as of the reference commits above. The ez-prep session should adapt names and file locations rather than copy paths verbatim.
