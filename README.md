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
