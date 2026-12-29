# Learn 2 Trades

Learn 2 Trades is an npm-workspaces monorepo for a Next.js web app, NestJS REST API,
and shared TypeScript contracts. It targets Node.js 24 LTS, the supported LTS line
selected for Hostinger Node.js hosting.

## Requirements

- Node.js 24.x (`.nvmrc`)
- npm 11 or newer
- MariaDB 12.3 for database-backed API features (production reported as 12.3.4;
  Prisma's `mysql` provider)

## Local development

```powershell
npm ci
Copy-Item apps\api\.env.example apps\api\.env
Copy-Item apps\web\.env.example apps\web\.env.local
npm run dev
```

The web app is at `http://localhost:3000`. The API listens at
`http://localhost:4000`; its health endpoint is `http://localhost:4000/api/health`.
Set `DATABASE_URL`, `JWT_ACCESS_SECRET`, and `JWT_REFRESH_SECRET` in `apps/api/.env`.
The API validates these required variables at startup and identifies missing or
invalid variable names without printing secret values. The health endpoint does not
open a database connection.

Referral registration is available at `POST /api/auth/register`; first validate the
referral link with `GET /api/auth/referrals/:code`. The signup page appears only for an
active sponsor. Configure accepted e-mail domains with the comma-separated
`REGISTRATION_ALLOWED_EMAIL_DOMAINS` setting (defaults to Gmail, Yahoo, Hotmail and
Outlook). Development and test runs use a fake mailer; production sends the User ID
through SMTP. The in-process limits are 30 referral lookups per minute and 5 registration
submissions per 15 minutes per client address. Validate the integration against the configured test database with
`npm run test:mariadb-registration -w @learn2trades/api`. The test runner refuses to
write unless the database is the local `learn2trades_test` on port 3307.

Member and admin login is available at `POST /api/auth/login`. The UI obtains a
double-submit CSRF token from `GET /api/auth/csrf` before authentication state changes.
Login sets HttpOnly access and refresh cookies. The refresh endpoint rotates and
revokes sessions; logout revokes the current refresh session. Seeded accounts receive
a forced-password-change challenge, and admins complete TOTP setup or verification
before a successful login.
Admin TOTP is controlled by `ADMIN_TOTP_ENABLED` (defaults to `true`). Setting it to
`false` skips setup and verification only outside production; production always
requires TOTP. Existing TOTP code and secrets remain stored when disabled.

Part 4 database verification is available with:

```powershell
npm run test:mariadb-auth -w @learn2trades/api
npm run test:auth-migration-empty -w @learn2trades/api
```

Both commands are restricted to the local `learn2trades_test` database on port
`3307`. The empty-database migration command creates and removes only
`learn2trades_auth_empty`.

### Packages and content management

Members can view every package, its full GST-inclusive price, included material titles,
and their next eligible package at `/dashboard/packages`. Admins manage materials at
`/admin/content`; all management endpoints require an admin access token and CSRF
protection. eBooks must be valid PDFs up to 20 MB, and videos must be valid MP4 or WebM
files up to 500 MB. Each material can belong to only one package. Package eBook
allowances are Starter 3, Intern 6, Explorer 3, and Mastery 6; videos can only be
assigned to Explorer or Mastery.

Development and tests use local fake private-storage and video-provider adapters. They
store opaque keys/IDs and do not expose public URLs. Uploads are disabled in production
until real private S3-compatible and streaming-provider adapters are configured.
To run the MariaDB-backed content upload, assignment, authorization, and package
eligibility tests against the local `learn2trades_test` database:

```powershell
$env:RUN_MARIADB_CONTENT = "1"
npm run test:mariadb-content -w @learn2trades/api
Remove-Item Env:RUN_MARIADB_CONTENT
```

### Member library and protected access

Members can view materials from each package activated for their account at
`/dashboard/library`; access follows the activated member, not the payer. The member
API lists the library at `GET /api/library` and requests access through
`POST /api/library/:contentItemId/access`. During a Starter activation's open 24-hour
refund window, the UI asks for confirmation before access. Canceling does not record
access, close the refund right, release bonuses, or trigger placement. On confirmation,
the access record, Starter refund-right closure, and release of only that activation's
pending bonuses commit together; placement is triggered immediately after commit and
before issuing a five-minute signed link. Other package levels have no refund warning or
refund right.
Every download or playback request requires the same authenticated member and a current
package entitlement. eBook downloads are watermarked with the member's User ID; video
playback links are signed and expire after five minutes. Development and tests use the
private fake storage and video adapters. The seeded root account `LT0000001` has
Mastery-level library access across all package assignments without an activation or
refund right; its access audit rows have no order reference. Empty packages remain
empty until administrators assign real materials.

Run the MariaDB-backed seeded-root/no-order, activated-member ownership, payer denial,
cross-member content, warning/cancel, watermark, playback, expiry, and access-record
tests with:

```powershell
npm run test:mariadb-library -w @learn2trades/api
```

### Wallets, Add money, and package activation

Members can view Main and Withdraw balances at `/dashboard/wallet`. Main is funded by
admin-approved UPI QR top-ups or one-way transfers from the member's own Withdraw
wallet; it can only pay for package activations. Withdraw holds available bonuses and
supports a minimum Rs. 500 request (reserved from the balance) or a transfer to the
same member's Main wallet. Pending bonus ledger entries are displayed separately and
are not spendable.

Admins upload or replace the company UPI QR, payee name, and UPI ID at
`/admin/payment-settings`; each change requires the admin password again and is retained
in the settings history. Members must verify the payee name before paying. If no QR is
configured, Add money submissions are disabled. Members submit a unique 12-digit UTR
and a private PNG, JPEG, or WebP screenshot. Admins compare the submission with the
bank statement at `/admin/wallets`, then approve or reject it with a recorded reason.
Screenshot and company QR image files are stored outside the public web root in
`QR_TOPUP_STORAGE_DIR` (defaults to the operating system's temporary directory in
development and tests). Production requires this setting to point to a durable private
directory.

Package activation is available from the wallet page for the member or another member
by User ID. It uses the payer's Main wallet, activates only the recipient's next
package at full price, records payer and recipient, and queues GST invoice generation.
Only Starter records a 24-hour refund eligibility window; the next activation closes it.
Razorpay checkout is not used.

Referral bonuses are awarded to the activated member's sponsor, regardless of who paid.
Eligible Starter bonuses release to the sponsor's Withdraw wallet on the earliest of
confirmed first content access, 24 hours after activation via cron, or activation of the
next package. Eligible bonuses from Intern, Explorer, and Mastery activations release
immediately, including the Rs. 250 Starter bonus on upgrades. Upgrade-triggered Starter
releases share the transaction that closes the previous Starter refund right. Washed-out
and cancelled awards are never released, and each activation is released independently.
A pending Starter refund and its post-decline retry window hold related bonuses until the
refund right finally ends.
Configure a random `CRON_SECRET` of at least 32 characters in `apps/api/.env`, then
schedule authenticated `POST /jobs/release-bonuses` requests with
`Authorization: Bearer <CRON_SECRET>`.

### Package refunds

Only the activated member can request a refund for their latest Starter package from
`/dashboard/wallet`, within 24 hours of activation and before any eBook download or video
start from that package. Intern, Explorer, and Mastery activations are nonrefundable and
have no refund fee. The seeded root account `LT0000001` is excluded. The Starter fee is
Rs. 99, snapshotted at activation; accepting a Starter refund credits Rs. 500 to the
activated member's Withdraw wallet. A request goes to the admin queue at
`/admin/refunds`; it is not automatic. While pending, the member stays active, but access
to that package and upgrades are paused. Related pending sponsor and member bonuses and
that Starter placement are held. Other eligible placements continue. Only one request
may be open for a member.

An accepted request credits package price minus the fee to the activated member's
Withdraw wallet, even if another member paid. This is wallet credit, not cash or a
gateway refund. One retryable transaction returns the member to the previous level
(Starter becomes inactive, but the member can still log in and request withdrawal),
removes package access, cancels related pending bonuses and release jobs, records a GST
credit note in the member's name with net amount and fee
separately, and audits the decision. Top-ups are never refundable. A declined request
requires an admin reason, keeps the member active, and restores access. The member may
request again after two hours; if the refund deadline would expire before that wait ends,
the request window extends by two hours after the wait. There can be at most three
declines per activation; a fourth request can only be accepted.

Only an AVAILABLE sponsor bonus qualified through the Starter package blocks a request,
including funds withdrawn, reserved, or transferred. Pending bonuses do not block the
request, but are held during review and cancelled with the release jobs if accepted.
Washed-out and cancelled bonuses never block. Request/decision transactions serialize
against content access, package upgrades, and bonus release. Tier 1 placement for that
Starter waits for pending refund decisions and the remaining post-decline re-request
window.

The payer is notified by Hostinger SMTP after an admin decision. Notification work is
queued in the MariaDB jobs table and retried through the secret-protected
`POST /jobs/process-refund-notifications` cron endpoint; schedule it with the same
`CRON_SECRET` as the bonus release endpoint.

### Matrix placement and tree views

Matrix placement runs after the activation or transaction that ends a Starter refund
right commits, with secret-protected `POST /jobs/place-matrix` as retry. Placement is not
a bonus calculation. Each tier is serialized and retried through the shared transaction
helper. Tiers 2-4 place immediately in activation order. Tier 1 places as soon as the
Starter refund right ends by content access, upgrade, or 24 hours, unless the member has
a pending request or another request is still allowed after decline. There is no 24-hour
minimum, and a held member does not block later eligible placements. If an unplaced
sponsor's Starter right has ended, the sponsor is placed first; a sponsor who can still
refund holds the referral, and a refunded sponsor is skipped in favor of the nearest
placed upline. Existing nodes never move. Accepted refunds are skipped.

Admins can inspect the complete trees at `/admin/matrix-tree`; member views at
`/dashboard/matrix-tree` are scoped to each member's own subtree. The four admin tiers
are loaded on demand, with expand-all supported for trees up to 1,000 members. API
admin tree endpoints are protected by `requireAdmin`, and the Next.js admin route
verifies the session on the server.

The test data script defaults to 30 clearly labeled sample accounts, covers all
package levels, and uses the real placement service with test timestamps. It refuses
production and non-test databases. Run it only against a local test DB:

```powershell
npm run matrix:test-data -w @learn2trades/api
npm run matrix:test-data -w @learn2trades/api -- --count 30
npm run matrix:test-data -w @learn2trades/api -- --cleanup
```

To run the MariaDB wallet/refund and matrix integration tests, first confirm
`apps/api/.env` targets local MariaDB 12.3 `learn2trades_test` on port 3307:

```powershell
npm run test:mariadb-wallets -w @learn2trades/api
npm run test:mariadb-matrix -w @learn2trades/api
```

Each test script creates and drops its own isolated MariaDB database.

### Local database

Use an empty MariaDB 12.3 development/test database (not production). On Windows,
start MariaDB from the XAMPP Control Panel or Windows Services and verify
`SELECT VERSION()` reports MariaDB 12.3. Prisma's `mysql` provider and `mysql://`
connection URL are used for MariaDB as well. Create the database with `utf8mb4`, set
its connection string in `apps/api/.env`, and keep phpMyAdmin read-only for inspection:

```sql
CREATE DATABASE learn2trades_test CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
```

Then apply the Prisma migration and seed:

```powershell
npm run prisma:migrate -w @learn2trades/api
$env:SEED_ADMIN_PASSWORD = "your-local-test-password"
$env:SEED_ROOT_MEMBER_PASSWORD = "your-local-test-password"
npm run prisma:seed -w @learn2trades/api
```

Set `GST_RATE` in `apps/api/.env` to configure the seed package rate; it defaults to 18. The two seed password variables are required only by the seed, are hashed with
Argon2id, and are flagged for a forced change when the Part 4 login flow is built.
Do not put real passwords in source control or prompts.

Keep MariaDB 12.3's `innodb_snapshot_isolation` enabled; the application does not
change this server setting. To run the opt-in concurrency integration test against
the local `learn2trades_test` database configured in `apps/api/.env`:

```powershell
$env:RUN_MARIADB_CONCURRENCY = "1"
npm run test:mariadb-concurrency -w @learn2trades/api
Remove-Item Env:RUN_MARIADB_CONCURRENCY
```

## Checks

```powershell
npm run lint
npm run typecheck
npm test
npm run build
```

`npm run format` formats supported files with Prettier; `npm run format:check` checks
formatting without changing files.

## Workspaces

- `apps/web`: Next.js, TypeScript, existing Learn 2 Trades landing and account pages.
- `apps/api`: NestJS API, existing Express route modules, Prisma/MariaDB integration.
- `packages/shared`: shared schemas and TypeScript contracts.

The web app reads `NEXT_PUBLIC_API_URL` from `apps/web/.env.local`; the default points
to the local API. The API reads configuration from `apps/api/.env`, validates values
at startup, uses a consistent JSON error envelope, and logs request method, status,
and duration without logging paths, query strings, bodies, or personal data.

## Static HTML copy

`html/new.html` remains a separate framework-free copy of the landing page. Update it
manually when shared landing-page content changes.
