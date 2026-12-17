# Mock test attempts — frontend contract

Student take-test APIs. Topic-wise papers and published full mocks share the same endpoints. Branch on `mockTestData.isSessionWise`.

Base: `/api/v1/mock-test-attempts`. All routes need a JWT. Attempts are owner-only.

---

## Which catalog to start from

| Paper | List / get | Start |
|---|---|---|
| Topic-wise | `GET /mock-tests` | `POST /mock-test-attempts/start` `{ mockTestId }` |
| Full exam | `GET /full-mock-tests` | Same start endpoint, `mockTestId` = published full mock `id` |

Do not start a draft. Drafts are not attemptable.

`userAttemptAction` on the catalog: `START` | `RESUME` | `RETAKE`. If `RESUME`, use `resumeAttemptId` with `GET .../resume` (do not call start).

---

## Start — `POST /start`

Creates an attempt. Returns **201**.

### Topic-wise / mixed full exam (`isSessionWise` is false)

- One timer: `mockTestData.durationInMinutes`
- Show **all** `questions`
- `sessions` and `currentSessionIndex` are **omitted**
- `sessionOrder` is omitted on topic-wise. Mixed full exams may still have `sessionOrder` when the paper has `subjectConfig` (subject blocks, still one timer)

### Session-wise full exam (`isSessionWise` is true)

- `questions` is the **full paper**, in **locked session order** (contiguous subject blocks)
- Each question has `sessionOrder` (same as `sessions[].order`)
- Each session has `questionIds`, `questionCount`, `durationInMinutes`, `status`
- Only session `0` starts as `IN_PROGRESS`; the rest are `LOCKED`
- Live timer is **`sessions[currentSessionIndex].durationInMinutes`**, not the paper `durationInMinutes` (that value is the sum)

**How to render the current session (do all three mentally; use 2 as source of truth):**

1. `const session = sessions.find(s => s.status === 'IN_PROGRESS') ?? sessions[currentSessionIndex]`
2. Visible questions = `questions.filter(q => q.sessionOrder === session.order)`  
   Confirm with `session.questionIds.includes(q._id)`
3. Optional splice: `questions` is already grouped, so you may `slice` using each session’s `questionCount` in order — still verify with `sessionOrder`

Do **not** group by live `question.subject`. Do **not** use `startIndex` / `endIndex` in the UI.

---

## Answer — `PATCH /:attemptId/answer`

Body: `{ questionId, selectedOptionId }`. **204**.

- Only `IN_PROGRESS` (not paused)
- Session-wise: `questionId` must be in the **current** session’s `questionIds`
- If the current session timer has expired: 400 — call complete-session, do not keep answering

---

## Pause — `POST /:attemptId/pause`

Session-wise: pauses the **current session** timer. Answers are kept. Cannot answer until resume.

- `timeConsumed` / `timeRemaining` describe the **running timer** — the current section on session-wise papers
- `totalTimeConsumed` is the whole paper, summed across sections
- Time spent paused is never charged, and pausing repeatedly does not inflate the total
- Allowed while any time remains. Once the timer has run out it returns 400 with `details.code = ATTEMPT_TIME_EXPIRED` — submit or complete-session instead (the client should do this automatically)

After pausing, drop any locally cached attempt payload: the client clock is stale and `GET /:id` is the source of truth on the next load.

---

## Resume — `GET /:attemptId/resume`

Not read-only. If the attempt is `PAUSED`, this **unpauses** it and resets the running clock (`startedAt = now`). Time already consumed stays in `timeConsumed` / session `timeConsumed`.

Use this for: page reload, reconnect, returning from pause, and after `userAttemptAction === RESUME`.

Safety while this stays a GET: the unpause is atomic and idempotent (a replayed or concurrent call does not reset the clock or add a second RESUME event), browser prefetch/prerender requests get 403, and the response is `Cache-Control: no-store`. Auth is Bearer-header only, so a cross-site request cannot carry credentials.

> **TODO — fix together with the next mobile build:** move the unpause to `POST /:attemptId/resume` and make this GET read-only. It cannot change earlier because shipped web tabs and mobile builds rely on GET unpausing.

Response shape matches start, plus:

- `selectedOption` on answered questions
- `timeElapsed` / `timeRemaining` for the **current session** if session-wise
- Same `sessionOrder` / `sessions[].questionIds` as start

If the attempt is already `SUBMITTED` or `EXPIRED`, this returns 400 — use `GET /:id` for results. The 400 carries `details.code`: `ATTEMPT_EXPIRED` (timed out / expired) or `ATTEMPT_NOT_RESUMABLE`. The message text is unchanged.

---

## Complete session — `POST /:attemptId/sessions/complete`

**Session-wise only.** Mixed and topic-wise must use `POST /:attemptId/submit`.

Must be `IN_PROGRESS` or `PAUSED`. A paused section is closed from its frozen time; there is no need to resume first (which would restart the clock).

Optional body `{ "sessionIndex": <number> }` — the section the client is finishing. If the attempt has already moved past it, nothing advances and the current section is returned (`paperCompleted: false`, `nextSession`), so a retried call can never skip a section. Clients that send no body keep the old behaviour.

| Result | Meaning | What the UI does |
|---|---|---|
| `paperCompleted: false` | Current subject locked (`SUBMITTED` or `EXPIRED`). Next subject unlocked. | Read `nextSession` (resume-shaped). It still contains the **full** `questions` array. Filter again with the new `currentSessionIndex`. Start the new session timer from `nextSession.timeRemaining`. |
| `paperCompleted: true` | Last session done. Whole paper scored. | Show `results` (same as submit). Do not call submit again. |

Expiry of a mid-paper session does **not** open the next subject by itself. The client must call this endpoint.

Do not blindly retry complete-session on network timeout. `GET .../resume` first and check `currentSessionIndex` / `sessions[].status`. Completing twice in a row will complete **two** subjects if the first call already succeeded.

---

## Submit — `POST /:attemptId/submit`

Topic-wise, mixed full exam, or **last session only**.

If session-wise and not on the last session: 400 — use complete-session.

---

## Detail / results — `GET /:id`

Completed papers: score, pass/fail, `timeTaken` (seconds spent on the paper — all sections, paused time excluded), keys only if `showResultsImmediately`.

In-progress: same grouping fields as resume (`isSessionWise`, `sessions`, `sessionOrder` on questions) plus `timeElapsed` / `timeRemaining`.

This route is read-only, so use it on page load to learn the true `status` and remaining time — a `PAUSED` attempt stays paused. Call resume only when the student actually resumes.

---

## Status cheatsheet

Paper: `IN_PROGRESS` ⇄ `PAUSED` → `SUBMITTED` | `EXPIRED`

Session: `LOCKED` → `IN_PROGRESS` ⇄ `PAUSED` → `SUBMITTED` | `EXPIRED`

You cannot go back to an earlier session.
