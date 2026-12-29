# Learn 2 Trades Copilot Instructions

## Project

Build "Learn 2 Trades", a website selling eBooks and pre-recorded videos on trading
and share markets. Work on one prompt part at a time, in order, and test that part
before moving to the next.

## Stack

- Monorepo: `apps/web` (Next.js and TypeScript member/admin UI), `apps/api` (NestJS
  REST API), and `packages/shared` (shared types and validation).
- MariaDB 12.3 with Prisma (use Prisma's `mysql` provider). phpMyAdmin is for viewing
  the database only.
- Background work uses a MariaDB jobs table processed through a cron-triggered
  endpoint.
  Do not use Redis or long-running workers.
- For Part 6 wallet funding, admins manage the company UPI QR and payee details in
  payment settings; manually verify bank statements before crediting top-ups. Do not
  use Razorpay unless a later task explicitly requests it.
- Members may activate any member by User ID. Only Starter is refundable, with a
  Rs. 99 fee snapshotted on activation; Intern, Explorer, and Mastery have no refund
  right and a zero configured fee. Only the activated member may request for their latest
  Starter package within 24 hours and before any eBook download or video start from that
  package. `LT0000001` has no refund right. A request remains pending for an admin
  decision; the member stays active, but package downloads/playback, upgrades, related
  bonus releases, and that Starter placement are held. Other eligible placements continue.
  One open request is allowed per member. Pending sponsor bonuses qualified by that
  package do not block a request, but an AVAILABLE qualifying sponsor bonus does,
  including funds withdrawn, reserved, or transferred. Washed-out and cancelled bonuses
  never block.
- An admin may accept or decline with a required reason. Acceptance is one idempotent
  retryable transaction: credit package price minus the configured fee to the activated
  member's Withdraw wallet (not cash or the payer's wallet), return the member to the
  previous level (Starter becomes inactive but can still log in and request withdrawal),
  remove access, cancel related pending
  sponsor/member bonuses and their release jobs, issue a GST credit note in the member's
  name with net amount and fee separately recorded, audit, and queue payer notification.
  Wallet top-ups are never refundable. A decline keeps the member active and restores
  access; the member may request again after two hours. If the refund deadline would
  expire before that wait ends, extend it by two hours after the wait. Allow no more
  than three declines per activation; a fourth request can only be accepted. Serialize
  request/accept/decline with content access, upgrades, and bonus release so only one
  outcome commits. Notify the payer outside the retried transaction. Do not invoke
  gateway refunds or chargebacks.
- Use Hostinger SMTP for email.
- Host on Hostinger Business web hosting. Node.js apps may stop when idle.
- Use private S3-compatible storage and a video streaming service for protected files
  and pre-recorded videos.
- Keep test credentials for the payment, email, storage, and video services in `.env`
  files. Keep `.env.example` current with placeholders; never put secrets in prompts
  or commit them.

## Rules

- Store money as integer paise. Store timestamps in UTC and display them in IST.
- Validate input on the server and check permissions on every endpoint.
- Never commit secrets. Keep `.env.example` current.
- Payment, bonus, and placement operations must be transactional and idempotent.
- Use the shared transaction helper for payment, bonus, refund, withdrawal, and
  placement transactions. Its callback may be retried, so keep external calls such as
  payments and email outside the callback. Keep MariaDB 12.3's
  `innodb_snapshot_isolation` enabled.
- Release Starter activation bonuses once when the Starter refund right ends: on confirmed
  first eBook/video access, 24 hours after activation via cron, or the next activation,
  whichever happens first. Access and upgrade releases share the transaction that closes
  the right and affect only that activation's bonuses. Eligible bonuses from Intern,
  Explorer, and Mastery activations release immediately, including the Rs. 250 Starter
  bonus on upgrades. Cancelling an access warning changes nothing; washed-out and
  cancelled bonuses are never released. A pending Starter refund or its post-decline
  retry window holds related bonuses until the right finally ends.
- Part 10 matrix placement is placement/viewing only; never calculate matrix bonuses.
  Keep four 2-matrix trees with LT0000001 at position 1 in every tier and one node per
  member per tier. Tiers 2-4 place immediately on activation in activation order. Tier 1
  places as soon as its Starter refund right ends (content access, upgrade, or 24 hours),
  unless a refund is pending or another request is still allowed after decline. There is
  no 24-hour minimum and a held member never blocks later eligible placements. If an
  unplaced sponsor's Starter right has ended, place that sponsor first; if they can still
  refund, the referral waits; if refunded, use the nearest placed upline. Existing nodes
  never move. Trigger placement after the transaction that ends the right or activates a
  package commits; keep secret-protected cron as retry. Tier 1 is breadth-first,
  left-to-right under the sponsor's node. Tiers 2-4 use the company-wide heap queue:
  parent=floor(n/2), even=left, odd=right. Serialize placement with database locks and
  the shared retry helper. Admin sees which individual Starter activation is waiting;
  tree endpoints scope member access to their own subtree and restrict company-wide
  views to admins.
- Write tests for business rules.
- Do not invent business rules; ask for clarification.
- Do not build matrix bonus amounts, triggers, depth limits, or re-entry.
- Do not build payout cycles, charges, or withdrawal processing beyond the Rs. 500
  minimum request.
- Matrix placement and tree views are in scope.

## Workflow

- During Part 0, create this instruction file and initialize an empty root `memory.txt`.
  Do not write application code as part of Part 0.
- Read `memory.txt` before every task.
- After each task, append a dated entry to `memory.txt` with these labeled fields:
  prompt provided, what was built/changed, files changed, tests carried out and
  results, decisions, and pending items.
- Keep changes within the active prompt, preserve existing behavior, and use existing
  project patterns and tooling.
