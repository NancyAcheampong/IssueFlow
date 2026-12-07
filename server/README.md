# IssueFlow API

Node.js + Express + TypeScript REST API and WebSocket gateway for IssueFlow,
backed by PostgreSQL. Domain data (users, projects, issues, ...) goes
through Prisma; a separate lightweight `pg` pool exists only for the
liveness/readiness check (see "Database migrations" below).

## Architecture at a glance

```
src/
  config/     Environment loading & validation (fails fast on bad config)
  lib/        Shared singletons: Prisma client, Postgres pool (pg,
              readiness check only), logger, AppError, asyncHandler, jwt
  middleware/ Cross-cutting Express middleware: error handling,
              requireAuth (protects a route with a Bearer JWT)
  modules/    One folder per feature area (health, auth, users, and
              later: projects, issues, comments, labels, board, search),
              each owning its own routes/service/schema files
  types/      Ambient TypeScript declarations (Express Request
              augmentation for req.userId)
  app.ts      Express app assembly (middleware stack + route mounting) —
              exported as a factory so tests can build a fresh app per test
  index.ts    Process entry point: starts the HTTP server, handles graceful
              shutdown
```

Error responses always use one envelope shape (spec API-03):

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "...", "fields": { "email": "..." } } }
```

## API routes implemented so far

| Method | Path                                          | Access            | Notes                                                                                                                                                                                                                                                                                                            |
| ------ | --------------------------------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/health`                                     | Public            | Liveness only, no dependencies checked                                                                                                                                                                                                                                                                           |
| GET    | `/api/v1/status`                              | Public            | Readiness — also checks the database                                                                                                                                                                                                                                                                             |
| POST   | `/api/v1/auth/login`                          | Public            | AUTH-02. Verifies credentials, returns `{ user, token, refreshToken, expiresIn }`. Wrong password and unknown email return the identical error (AUTH-07 — no account enumeration). Rate-limited (20/15min per IP — D-27, resolving D-10's deferred item).                                                       |
| POST   | `/api/v1/auth/refresh`                        | Public            | D-33. Body `{ refreshToken }`. Rotates — the presented token is revoked and a new `{ token, refreshToken, expiresIn }` pair is issued. Reusing an already-rotated token revokes every refresh token that user currently holds (theft signal, not just this one request failing). Rate-limited same as login.   |
| POST   | `/api/v1/auth/logout`                         | Public            | D-33. Body `{ refreshToken }`. Revokes it server-side; idempotent (an unknown/already-revoked token still 204s). The access token already issued keeps working until it naturally expires — there's nothing to revoke there without a separate blocklist.                                                      |
| GET    | `/api/v1/me`                                  | **Authenticated** | AUTH-04. First protected route — requires `Authorization: Bearer <token>`, via `requireAuth` middleware.                                                                                                                                                                                                         |
| POST   | `/api/v1/admin/users`                         | **Admin only**    | D-32. Replaces the old public signup — IssueFlow has no self-service account creation. Same email/displayName/password shape signup used to take; the admin sets the account's initial password directly. Rate-limited same as login.                                                                          |
| GET    | `/api/v1/admin/users`                         | **Admin only**    | D-32. Full user roster, so the admin has somewhere to see who already has an account.                                                                                                                                                                                                                            |
| POST   | `/api/v1/projects`                            | **Authenticated** | PRJ-01. Creator becomes owner + first member (two rows written atomically — see DECISIONS.md D-11).                                                                                                                                                                                                              |
| GET    | `/api/v1/projects`                            | **Authenticated** | PRJ-02. Only projects the requester belongs to.                                                                                                                                                                                                                                                                  |
| POST   | `/api/v1/projects/:projectId/members`         | **Owner only**    | PRJ-03. Non-member → 404; member-but-not-owner → 403 (see DECISIONS.md D-06).                                                                                                                                                                                                                                    |
| GET    | `/api/v1/projects/:projectId/members`         | **Member**        | PRJ-02b. Added for the Phase 6 assignee filter/picker — member-level (unlike add/remove), since the roster isn't sensitive to someone already on the project.                                                                                                                                                  |
| DELETE | `/api/v1/projects/:projectId/members/:userId` | **Owner only**    | PRJ-04. Owner can't remove themselves (400); removing a non-member is 404. Also unassigns (not deletes) any issues currently assigned to the removed member, in the same transaction — D-28.                                                                                                                    |
| PATCH  | `/api/v1/projects/:projectId`                 | **Owner only**    | PRJ-05. Partial update of name/description; empty string clears description; empty patch is rejected.                                                                                                                                                                                                            |
| POST   | `/api/v1/projects/:projectId/issues`          | **Member**        | ISS-01. Any project member (not owner-only). Creates the `Issue` + its `BoardPlacement` together; assignee must be a current project member (ASN-02).                                                                                                                                                            |
| GET    | `/api/v1/projects/:projectId/issues`          | **Member**        | ISS-07/SRC-01..03. Ordered by issue number, offset-paginated (`?page=&pageSize=`, defaults 1/25, `pageSize` capped at 100). `?search=` is a case-insensitive title/description substring match; `?status=`, `?assigneeId=`, `?labelId=` each take a comma-separated list (OR within one param, AND across different params — D-26). Response includes a `pagination` object whose `total` reflects the filtered count. |
| GET    | `/api/v1/issues/:issueId`                     | **Member**        | ISS-03. Not nested under `/projects` — authorization looks the issue up first, then checks membership in _its_ project (D-06 applies the same way).                                                                                                                                                              |
| PATCH  | `/api/v1/issues/:issueId`                     | **Member**        | ISS-04. Partial update of title/description/assignee (member-level, not owner-only). Empty string clears description; `null` unassigns; reassigning re-validates project membership (ASN-02); empty patch is rejected. Status transitions and labels are out of scope — see DECISIONS.md D-13.                   |
| POST   | `/api/v1/issues/:issueId/close`               | **Member**        | ISS-05. Sets status to `DONE`. Idempotent — closing an already-closed issue is a 200 no-op. See DECISIONS.md D-14.                                                                                                                                                                                               |
| POST   | `/api/v1/issues/:issueId/reopen`              | **Member**        | ISS-05. Sets status to `BACKLOG` (not whatever it was before closing — no history is tracked). Idempotent.                                                                                                                                                                                                       |
| POST   | `/api/v1/issues/:issueId/comments`            | **Member**        | COM-01/02/03. Markdown body, rendered + sanitized to `bodyHtml` at write time (D-15); optional `parentId` for a threaded reply, must belong to the same issue (D-16); `@mentions` resolved against current project members only (D-17).                                                                          |
| GET    | `/api/v1/issues/:issueId/comments`            | **Member**        | Flat list, oldest first — client builds any thread tree from `parentId`.                                                                                                                                                                                                                                         |
| POST   | `/api/v1/projects/:projectId/labels`          | **Member**        | LBL-01. Name + hex color (`#rrggbb`); unique per `(projectId, name)`.                                                                                                                                                                                                                                            |
| GET    | `/api/v1/projects/:projectId/labels`          | **Member**        | Alphabetical by name.                                                                                                                                                                                                                                                                                            |
| DELETE | `/api/v1/projects/:projectId/labels/:labelId` | **Member**        | 404 if the label doesn't belong to this project.                                                                                                                                                                                                                                                                 |
| POST   | `/api/v1/issues/:issueId/labels`              | **Member**        | LBL-02. Body `{ labelId }`. 400 if the label belongs to a _different_ project (cross-project reference rejected); 409 if already attached. Returns the issue's full label list.                                                                                                                                  |
| GET    | `/api/v1/issues/:issueId/labels`              | **Member**        | Labels currently on this issue, alphabetical.                                                                                                                                                                                                                                                                    |
| DELETE | `/api/v1/issues/:issueId/labels/:labelId`     | **Member**        | 404 if that label isn't currently attached to this issue.                                                                                                                                                                                                                                                        |
| GET    | `/api/v1/projects/:projectId/board`           | **Member**        | Every issue in the project, grouped by status column, ordered within each column by its `BoardPlacement.rank` (fractional/lexicographic — D-19).                                                                                                                                                                 |
| PATCH  | `/api/v1/issues/:issueId/move`                | **Member**        | Phase 4/D-20. Body `{ status?, prevIssueId?, nextIssueId?, version }`. Status + rank change together in one transaction; `version` guards optimistic concurrency — a stale value is rejected with 409 and nothing (status included) is written. A `prevIssueId`/`nextIssueId` from a different project is a 400. |

Full reference contract lives in the product spec, §8.

## Realtime (Socket.IO)

Attached to the same HTTP server/port as the REST API (`src/realtime/socket.ts`,
wired in from `src/index.ts` — not from `createApp()`, so the test
suite's Supertest-only `createApp()` calls never start a real socket
server). See DECISIONS.md D-24/D-25.

| Direction       | Event            | Payload                       | Notes                                                                                                               |
| --------------- | ---------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| Client → Server | _(handshake)_    | `auth: { token }`              | Same JWT as the REST `Authorization` header. An invalid/missing token rejects the connection outright.               |
| Client → Server | `join`           | `projectId: string`            | Joins that project's room — only if the socket's user is actually a member (D-06 applied to realtime). |
| Server → Client | `join:ok`        | `{ projectId }`                | Join succeeded.                                                                                                        |
| Server → Client | `join:error`     | `{ message }`                  | Not a member (or a malformed/missing project id) — same non-leakage as a REST 404.                                     |
| Client → Server | `leave`          | `projectId: string`            | Leaves the room.                                                                                                       |
| Server → Client | `project:changed`| `{ type: "issue" \| "comment" \| "label" }` | Broadcast to everyone in the project's room after a write commits. Carries no record data on purpose — D-25. |

## Auth tokens (D-33, Dec 7)

Two tokens, two different jobs. The **access token** (`src/lib/jwt.ts`)
is a short-lived, stateless JWT sent on every request — the thing
that can't be revoked before it expires on its own, by design (no
blocklist to check on every request). The **refresh token**
(`src/lib/refreshToken.ts`) is the opposite: a long-lived, server-
tracked opaque random value, only ever sent to `POST /auth/refresh`,
that *can* be revoked, because there's exactly one database row to
flip. `RefreshToken.tokenHash` stores a SHA-256 hash, never the raw
value — same "don't persist the secret itself" reasoning as
`passwordHash`, though SHA-256 rather than bcrypt here: the token is
already high-entropy and random (`crypto.randomBytes(32)`), not a
human-chosen password, so there's nothing for bcrypt's deliberate
slowness to defend against.

**Rotation**: using a refresh token revokes it and issues a new one in
the same transaction — a refresh token is single-use. **Reuse
detection** is the actual security property that buys: if an already-
revoked token is presented again, the only honest explanation is a
retried request that never saw its own response; since the server
can't tell that apart from an attacker replaying a token they stole
before the legitimate rotation happened, it assumes the worse case —
every refresh token that user currently holds gets revoked, not just
this one request failing, forcing a real re-login everywhere.
Logout revokes the current refresh token the same way, closing the
"no server-side logout" gap D-02 originally flagged — the access
token already issued keeps working until it naturally expires either
way. See `tests/refreshToken.test.ts` for all of this proved against a
real database (login → refresh → replay-the-old-token →
confirm-the-new-one-got-burned-too), not just asserted.

## Security (Oct 6 review — D-27; Oct 9 — D-30)

Every route carries `requireAuth` plus the correct scoped
authorization check (`getProjectMembership` or `getIssueById`,
depending on whether the route is project- or issue-scoped) — audited
route by route, not assumed. `/admin/users` and `/auth/login` are
rate-limited (`src/middleware/authRateLimit.ts`, 20 requests/15min per
IP), disabled in the test environment so this suite's own rapid
login/account-creation traffic doesn't trip it. `requireAdmin`
(`src/middleware/requireAdmin.ts`) re-reads the caller's role from the
database on every admin-gated request rather than trusting a JWT
claim — the JWT payload is deliberately minimal (just `sub`, see
`src/lib/jwt.ts`) specifically so nothing in it can go stale; a
demoted admin's still-valid token shouldn't keep working for up to
`JWT_EXPIRES_IN`. CORS (both REST and the Socket.IO
handshake) is locked to `ALLOWED_ORIGIN`, never a wildcard — verified
live (a configured origin gets `Access-Control-Allow-Origin` echoed
back, an arbitrary one doesn't) and covered by `tests/cors.test.ts`.
Error responses never leak a stack trace or internal message in
production. All ids are `cuid()` — not sequential, not practically
guessable. Request logging (`src/lib/logger.ts`) redacts
`Authorization`/`Cookie` headers — found live (Oct 9) that every
authenticated request was writing its full bearer JWT to stdout in
plain text via `pino-http`'s default header logging, with nothing
telling it not to; see DECISIONS.md D-30 and `tests/logger.test.ts`.

## Local setup

Requires Node.js 20+ and Docker (for local Postgres).

```bash
# 1. Start a local Postgres instance
docker compose -f ../docker-compose.yml up -d

# 2. Install dependencies
npm install

# 3. Configure environment
cp .env.example .env
# edit .env: set a real JWT_SECRET, and set ADMIN_EMAIL/ADMIN_PASSWORD
# to whatever you want your own admin login to be

# 4. Set up both local databases (dev + test), safe to re-run any time
npm run setup:db

# 5. Run the dev server (auto-restarts on change)
npm run dev
```

There's no signup — log in with whatever `ADMIN_EMAIL`/`ADMIN_PASSWORD`
you set in step 3 (the server creates that account automatically the
first time it starts against a fresh database; see D-32). From there,
the admin provisions every other account via `POST /api/v1/admin/users`
(or the client's `/admin` page).

`setup:db` runs `scripts/setup-local-db.sh` — creates the `issueflow` and
`issueflow_test` databases if they don't exist, fixes schema permissions
(a real Postgres 15+ gotcha - see Troubleshooting), applies migrations to
both, and fails fast with a clear message on the exact step that broke,
instead of a confusing error three commands later. Idempotent: run it
again any time something seems off with your local database and it'll
just confirm what's already correct.

Verify it's working:

```bash
curl http://localhost:4000/health          # liveness — process is up
curl http://localhost:4000/api/v1/status   # readiness — process AND database are up
```

## Troubleshooting

A few real gotchas hit during development, worth knowing before you hit them too:

- **`Invalid environment configuration` on startup.** `.env` is
  `.gitignore`d on purpose (it holds secrets) — a fresh clone, or a
  `git reset --hard`, never brings it back. Redo step 3 above
  (`cp .env.example .env`, then set a real `JWT_SECRET`).
- **Editor shows a TypeScript error that the terminal doesn't.** VS
  Code's TS server caches diagnostics and doesn't always notice
  `npm install` finishing or files changing on disk. Try
  `Cmd/Ctrl+Shift+P` → "Developer: Reload Window" first. If errors
  about a _specific package_ ("Cannot find module 'x'") persist after
  that, confirm dependencies are actually installed — see the next point.
- **`npx tsc` offers to install a package called `tsc@x.x.x`.** That's
  not the real TypeScript compiler — it means npm can't find
  `typescript` installed locally, almost always because `npm install`
  was run from the repo root instead of from inside `server/`. Cancel
  it, `cd server`, confirm `node_modules/` actually exists here
  (`ls`), and re-run `npm install` if it doesn't.
- **A dependency install command run from the wrong folder.** Always
  run `npm install`/`npm install <pkg>` from _inside_ `server/`, never
  from the repo root — there's no Node project at the root, and
  running it there creates a stray, unwanted `package.json` there
  instead.
- **`prisma migrate dev` fails with `P3014` / "permission denied to
  create database".** The local Postgres role needs `CREATEDB` to
  create its temporary shadow database — see "Database migrations"
  below for the one-time fix.
- **`PrismaClientInitializationError: Can't reach database server at
localhost:5432`.** Different from every error above — this one
  means the Prisma Client itself is fine, it's Postgres that isn't
  running. Start it (`docker compose -f ../docker-compose.yml up -d`,
  or `pg_lsclusters` / `sudo service postgresql start` if using a
  local install instead of Docker) and re-run.
- **`Cannot find module '.prisma/client'` / prisma-related errors
  right after cloning or pulling.** The generated Prisma Client lives
  in `node_modules`, which is gitignored — it never comes from git,
  only from running `npm install` (a `postinstall` script regenerates
  it automatically). If it's ever out of sync for some reason, force
  it manually: `npm run prisma:generate`.
- **A database that worked a minute ago now says "does not exist,"
  or a permission error you already fixed comes back.** If you have
  more than one thing capable of running Postgres (Homebrew's
  `postgresql` service, Postgres.app, Docker/`docker-compose.yml` all
  bind the same default port), whichever one happens to be running
  "wins" the connection at `localhost:5432` — silently, with no
  indication anything switched. Two databases with the same name on
  two different servers is a real trap. `npm run setup:db` recovers
  from this by re-checking/re-creating everything idempotently, but
  if it keeps recurring, figure out which single Postgres you actually
  want and stop the others.
- **`Error: Cannot find module '.../bcrypt/lib/binding/napi-v3/bcrypt_lib.node'`
  (`MODULE_NOT_FOUND`), only on some machines.** This means you ran
  `pnpm install` instead of `npm install`. `bcrypt` ships a native
  addon that has to be compiled on install via a `postinstall`
  script; pnpm (v9/v10+) blocks native postinstall scripts by default
  as a security measure, so the binding never gets built and the
  module is missing at require-time. This repo's install path is
  tested against npm — easiest fix is `rm -rf node_modules
  pnpm-lock.yaml && npm install`. To keep using pnpm instead, run
  `pnpm approve-builds`, approve `bcrypt` when prompted, then
  `pnpm rebuild bcrypt`.

## Environment variables

See `.env.example` for the full list with comments. Summary:

| Variable         | Purpose                                                  |
| ---------------- | -------------------------------------------------------- |
| `PORT`           | Port the HTTP server listens on                          |
| `DATABASE_URL`   | Postgres connection string (Prisma format)               |
| `JWT_SECRET`     | Signing secret for auth tokens (Phase 1)                 |
| `JWT_EXPIRES_IN` | Access token lifetime                                    |
| `REFRESH_TOKEN_EXPIRES_IN_DAYS` | Refresh token lifetime, in days (D-33)    |
| `ADMIN_EMAIL`    | Seeded admin account's email (D-32) — no public signup   |
| `ADMIN_PASSWORD` | Seeded admin account's initial password                  |
| `ALLOWED_ORIGIN` | Comma-separated list of frontend origins allowed by CORS |
| `LOG_LEVEL`      | pino log level                                           |

## Tests

```bash
npm test          # run once
npm run test:watch
```

Current coverage:

- `tests/health.test.ts` — liveness endpoint, and the 404 error envelope
- `tests/errorHandler.test.ts` — unit tests for `errorHandler`/`notFoundHandler`
  directly (AppError formatting, ZodError formatting, the generic 500
  fallback), since nothing yet throws these through a real route
- `tests/user.test.ts` — integration test against a real database (see
  "Test database" below): creates/reads a `User` and proves the unique
  email constraint from the migration is actually enforced
- `tests/auth.test.ts` — login through the real HTTP app: a real JWT
  comes back and decodes to the right user, wrong-password vs.
  unknown-email produce the exact same error (no account enumeration),
  a missing password is a validation error. Fixture accounts are
  created via `tests/helpers/createTestUser.ts` (direct Prisma insert),
  not HTTP — there's no public signup to call (D-32).
- `tests/adminUsers.test.ts` — `POST`/`GET /api/v1/admin/users` through
  the real HTTP app, as an actual admin: creates a user whose password
  is really bcrypt-hashed (verifies against the original) and never
  returned in any response, email gets normalized, a duplicate email is
  rejected with 409, invalid input is a 400. Also proves the
  authorization boundary that's new with D-32: an unauthenticated
  request is 401, and a real logged-in non-admin member's request is
  403 - account creation isn't just moved behind *a* login, it's
  genuinely admin-gated.
- `tests/refreshToken.test.ts` (D-33) — the actual rotation/reuse
  behavior proved against a real database, not just the endpoints'
  shapes: login returns a refresh token; exchanging it for a new pair
  works and the new access token is really valid (a genuine `GET /me`
  with it); the just-exchanged token is single-use (reusing it is
  401); presenting an *already-rotated* token burns every other
  refresh token that session currently holds too, not just this one
  request (the actual theft-detection property "rotation" is for);
  `POST /auth/logout` revokes a token server-side and is idempotent.
- `tests/authRateLimit.test.ts` — proves the Oct 6/D-27 rate limiter
  actually enforces its threshold (not just that it's configured):
  `createAuthRateLimit({ skip: false })` mounted on a throwaway Express
  app allows exactly 20 requests then 429s the 21st, with the
  `RATE_LIMITED` error envelope; a separate test confirms the default
  export (as wired into `/auth/*`) is correctly a no-op in the test
  environment - 25 requests through it all succeed, which is what
  keeps the rest of this suite from being flaky.
- `tests/logger.test.ts` — proves the Oct 9/D-30 log redaction against
  the *real* exported `LOG_REDACT_CONFIG` (not a hand-copied duplicate
  that could drift): a fake `Authorization` header's value is actually
  gone from the log output, replaced with `[REDACTED]`, not just
  masked in some cosmetic way; a `Cookie` header redacts the same way;
  an ordinary header (`user-agent`) is confirmed to survive untouched,
  proving this isn't just stripping all headers wholesale.
- `tests/cors.test.ts` — the configured origin gets
  `Access-Control-Allow-Origin` echoed back on a preflight request; an
  arbitrary origin does not (the header is absent, not an error
  response - that's the actual mechanism, enforced by the requesting
  browser); `Access-Control-Allow-Credentials` is sent, required for
  this app's Authorization-header auth model to work cross-origin at
  all.
- `tests/requireAuth.test.ts` — unit tests for the auth middleware
  directly: no header, wrong scheme, garbage token, expired token, and a
  token signed with the wrong secret are all rejected; a valid token
  attaches `req.userId` and lets the request through
- `tests/me.test.ts` — `GET /api/v1/me` through the real HTTP app with a
  genuine login token: returns the right user with no `passwordHash`,
  rejects a missing token and an invalid one
- `tests/project.test.ts` — Prisma-level: creates a project + owner
  membership together, proves the composite key rejects a duplicate
  membership, proves deleting a project cascades to its memberships
- `tests/issue.test.ts` — Prisma-level: creates an issue + board
  placement together via the same atomic counter increment the real
  create-issue endpoint will use, proves the project+number unique
  constraint rejects a duplicate, and proves both cascades (issue →
  its placement, project → its issues)
- `tests/issues.test.ts` — the issues surface through the real HTTP
  app: create, list, and detail all covered with genuinely separate
  accounts. Create: any member (not just the owner) can create one;
  per-project numbers actually increment sequentially (1, 2, ...); an
  explicit status and a valid assignee are both accepted; an assignee
  who isn't a current project member is rejected (ASN-02); a missing
  title fails validation. List: only the requested project's issues
  come back, in number order, never another project's. Detail: full
  issue including its board placement for a member, 404 for someone
  with no membership in that issue's project, 404 for an id that
  doesn't exist at all - proving GET /issues/:issueId's
  authorization (which runs backwards from every other route in this
  module) actually works. Edit (PATCH): a member can edit the title
  without disturbing other fields; a valid member can be assigned; an
  explicit `null` unassigns; an explicit `""` clears the description;
  an invalid/non-member assignee is rejected (ASN-02); an empty title
  and a wholly empty patch are both rejected; a non-member gets 404
  (D-06); unauthenticated gets 401. Close/reopen (ISS-05): closes sets
  status to `DONE`, reopen sets it back to `BACKLOG`, both proven
  idempotent (repeating either is a 200 no-op), D-06 and 401 covered.
  Pagination (ISS-07): default page/pageSize and accurate metadata,
  explicit page/pageSize actually slices the right rows, an invalid
  page and an over-cap pageSize are both rejected. Every route's D-06
  split (404 for a non-member) is exercised, not just asserted.
- `tests/comments.test.ts` — the comments surface through the real HTTP
  app. Create: a member can post a top-level comment and gets back both
  the raw Markdown and its rendered `bodyHtml`; an empty body is
  rejected; a non-member gets 404 (D-06); unauthenticated gets 401.
  Threading (D-16): a reply resolves via `parentId`; a nonexistent
  parentId and a parentId belonging to a _different_ issue are both
  rejected. XSS (D-15): a raw `<script>` tag, an `onerror` handler on
  an `<img>`, and a `javascript:` URL in a Markdown link are all
  confirmed absent from the stored `bodyHtml`, an `<iframe>` is
  stripped entirely, and a plain `https://` link is confirmed to
  survive intact (sanitization isn't just "strip everything"). Mentions
  (D-17): a token matching a current project member's email
  local-part resolves to a real `CommentMention` row; an unmatched
  token is silently dropped; a token matching someone _outside_ the
  project does not resolve (the D-06 boundary extended to mentions).
  List: oldest-first ordering, D-06, and 401 all covered.
- `tests/labels.test.ts` — labels through the real HTTP app. Project
  CRUD (LBL-01): a member can create a label, an invalid hex color and
  a duplicate name (within the same project) are both rejected, list
  and delete both work, a non-member gets 404, deleting an id that
  isn't actually in this project is 404. Issue attachment (LBL-02): a
  label from the issue's own project attaches cleanly; a label
  belonging to a _different_ project is rejected (the Phase 3 exit
  gate's "cross-project references are rejected," proven the same way
  ASN-02 and COM-03 are); attaching the same label twice is 409; list
  and detach both work; detaching something not currently attached is
  404; D-06 and 401 covered.
- `tests/board.test.ts` — the board endpoint through the real HTTP app:
  issues actually land in the right status column; three BACKLOG cards
  created in order come back in that same order (D-19's "new cards
  rank after the last one in their column"); a card created straight
  into TODO proves columns rank independently of each other; each
  card's `boardPlacement` (rank, version) comes through; D-06 and 401
  covered. Phase 6: search and a status filter both narrow the board
  while keeping it grouped by column - proof the board endpoint
  actually reuses `buildIssueWhere`, not a second, possibly-diverging
  implementation.
- Move card (D-20, `tests/issues.test.ts`): reordering within a column
  actually changes the board's returned order (verified via the board
  endpoint, not just the move response); moving to a different column
  updates status and position together; a stale `version` is rejected
  with 409, and — the point of doing this in one transaction — a
  rejected move leaves status completely untouched even when the
  request also asked to change it; a neighbor card from a different
  project is a 400; D-06 and 401 covered.
- `tests/realtime.test.ts` — the Socket.IO layer, against a *real*
  listening HTTP server (not `createApp()` via Supertest alone — see
  the comment at the top of the file for why that distinction matters
  here specifically). A connection with no token, and one with an
  invalid token, are both rejected at the handshake; a valid token
  connects; a member can join their project's room, a non-member
  cannot (D-06 applied to the realtime channel); creating a real issue
  via a normal REST call causes `project:changed` to actually arrive
  on a socket that joined that project's room — and, just as
  important, does *not* arrive on a socket that never joined, proving
  `join` is a real authorization gate and not decoration.
- `tests/issues-search.test.ts` — keyword search and filters (SRC-01..03)
  through the real HTTP app, against seeded data chosen specifically
  to prove both accuracy and project-scoping (a *second* project with
  a same-titled issue is the whole point of several tests here).
  Search: a title match and a description match are both found,
  case-insensitively; project-scoped (the other project's identically-
  titled issue never appears); no matches is a 200 with an empty list,
  not a 404; an empty search term is rejected. Filters: a single
  status, multiple statuses OR'd together within one param, an invalid
  status rejected; assignee; a single label and multiple labels OR'd
  together; different params AND'd together (status that matches AND
  assignee that matches); the specific "no shared issue" case proving
  that AND, not OR, governs across params; search combined with a
  filter; `pagination.total` reflects the *filtered* count, not the
  whole project's. D-06 holds even with search/filter params present.
- `tests/projects.test.ts` — the whole projects surface through the real
  HTTP app, with genuinely separate user accounts throughout: create
  confirms a real `ProjectMembership` row (not just the response shape);
  list proves one user's projects never include another's (PRJ-02); add
  member proves the full authorization matrix live - owner succeeds,
  the same pair twice is a 409, an unknown email is a 404, an outsider
  with zero membership gets 404, and a real member who isn't the owner
  gets 403 (D-06's two-way split, each branch actually exercised);
  remove member covers self-removal being blocked, the same D-06 split,
  a successful removal actually confirmed gone from the database, and
  removing an already-former member being a 404 not a silent success;
  update project covers a partial patch leaving the untouched field
  alone, an empty string genuinely clearing the description, an
  entirely empty patch being rejected, and the same owner-only check
  as everywhere else in this module; list members (PRJ-02b, added
  Phase 6 for the assignee filter) confirms every member including the
  owner comes back with no `passwordHash` leaking through, and that
  it's member-level, not owner-only - a non-owner member can list the
  roster too, unlike add/remove; remove member also unassigns (D-28,
  Oct 7) - an issue assigned to the removed member comes back with
  `assigneeId: null` afterward, `authorId` stays untouched on a
  different issue, and an issue assigned to someone *else* (the owner)
  is confirmed unaffected, proving the unassignment is scoped to the
  removed member specifically, not every issue in the project.
- `tests/rank.test.ts` — direct unit tests of `rankBetween` (D-19),
  added Oct 7 after noticing this foundational logic was only ever
  exercised indirectly through HTTP-level board/move assertions: a
  generated key sorts correctly between two given bounds; top-of-
  column and bottom-of-column (one bound null) both work; an empty
  column (both bounds null/undefined) produces a valid key; repeatedly
  inserting at the bottom (what every new card does) stays in creation
  order; repeatedly inserting into the same gap between two neighbors
  (what several cards dropped into the same spot would do) stays
  correctly ordered too.

## Database migrations

Schema lives in `prisma/schema.prisma`. Every change to it goes through a
migration — never edit tables by hand — so the schema is reproducible on
any machine (NFR-08).

```bash
npm run prisma:migrate   # create + apply a migration locally, from a schema change
npm run prisma:deploy    # apply existing migrations without generating a new one (used in production)
npm run prisma:studio    # browse the database with a GUI
```

`prisma:migrate` needs the local Postgres role to have `CREATEDB`
privilege (it creates a temporary "shadow" database to compute the
diff) — a one-time local setup step:

```sql
ALTER ROLE issueflow CREATEDB;
```

### Test database

Tests that touch Prisma (e.g. `tests/user.test.ts`) run against a
**separate** database, `issueflow_test`, kept isolated from your `issueflow`
dev data (`tests/setup.ts` points `DATABASE_URL` there by default).

`npm run setup:db` (see "Local setup" above) creates and migrates this
alongside the dev database in one step — that's the normal path. Re-run
it any time a new migration is added, or any time something about your
local database setup seems off; it's idempotent and will just confirm
whatever's already correct.

**Using a hosted database instead (e.g. Neon)** — if you'd rather not deal
with local Postgres at all (multiple Postgres installs fighting over port
5432 is a real, common failure mode - see Troubleshooting), copy
`.env.test.example` to `.env.test` and set `DATABASE_URL` there to a
_separate_ database/branch on your hosted provider. `tests/setup.ts`
loads it automatically if present, and falls back to the local default
above if not — nothing else changes. Two things specific to Neon:
connection strings need `?sslmode=require`, and migrations
(`prisma:deploy`/`prisma:migrate`) should run against Neon's **direct**
(non-pooled) connection string, not the pooled one — Prisma's migration
engine doesn't work reliably through a connection pooler.

## Linting & formatting

```bash
npm run lint
npm run format
```
