# Dashboard design review

## Scope and method

Reviewed all 15 HTML pages in [`html/`](../html/) in a browser at desktop (1440×1000) and
mobile (390×844) viewports. Each page returned HTTP 200 from the local static
preview. The 30 viewport captures are linked below and saved in
[`design-screenshots/`](./design-screenshots/). This is a review of the supplied
static design, not an implementation proposal.

The visible layout was inspected after styles and scripts loaded. Browser
console/network findings are called out separately; a successful page response
does not mean its linked assets or interactions work.

## 1. Page inventory

### [`index.html`](../html/index.html) — public landing page

- **Purpose and sections:** Public marketing page with brand/header navigation,
  hero and launch countdown, course/package cards, learning path, how-it-works,
  affiliate promotion, FAQ accordion, and footer/social links.
- **Forms, tables, popups, states:** No data-entry form or table. FAQ questions
  expand/collapse. No empty state.
- **Controls:** Brand/home, Courses, Learning Path, Affiliate, FAQ, Login,
  Sign Up, package-selection links, and section CTAs. Several auth/package and
  social destinations are placeholders rather than working flows.
- **Screenshots:** [desktop](./design-screenshots/index-desktop.png) ·
  [390px](./design-screenshots/index-mobile-390.png)

### [`user-home.html`](../html/user-home.html) — member home/dashboard mockup

- **Purpose and sections:** Greeting with `[user_name]` and `[user_id]`, referral
  promotion, active package carousel, and an Upcomings/upcoming-package card.
- **Forms, tables, popups, states:** No form or table. Package cards are
  sample content, not a loaded empty state. No modal.
- **Controls:** Refer Now, Share Link, package bookmark icons, carousel dots,
  and Upgrade Now. The referral/share affordances are not connected to the
  implemented member dashboard from this static page.
- **Screenshots:** [desktop](./design-screenshots/user-home-desktop.png) ·
  [390px](./design-screenshots/user-home-mobile-390.png)

### [`wallet.html`](../html/wallet.html) — wallet mockup

- **Purpose and sections:** Main Wallet and Withdraw Wallet cards, each with a
  displayed balance, View Details link, and a short “What you can do” action
  list.
- **Forms, tables, popups, states:** No forms, transactions table, confirmation
  dialog, or explicit no-transactions state. Both balances are static ₹0.00.
- **Controls:** Main Wallet lists Add Funds, Self Upgrade, and Team Member
  Activation & Upgrade. Withdraw Wallet lists Transfer To Bank Account and
  Transfer To Main Wallet. View Details links do not lead to a detail screen.
- **Screenshots:** [desktop](./design-screenshots/wallet-desktop.png) ·
  [390px](./design-screenshots/wallet-mobile-390.png)

### [`team.html`](../html/team.html) — team/referral overview mockup

- **Purpose and sections:** Referral banner, four tier/member-count summaries,
  member search, and a short member list.
- **Forms, tables, popups, states:** Search input; the member rows are cards,
  not a semantic table. A “No Team Members found” search state is present.
  No popup.
- **Controls:** Referral CTA/share controls and search. The displayed counts and
  two member rows are static. Search does not provide an actual backend team
  listing.
- **Screenshots:** [desktop](./design-screenshots/team-desktop.png) ·
  [390px](./design-screenshots/team-mobile-390.png)

### [`affiliate.html`](../html/affiliate.html) — affiliate/bonus overview mockup

- **Purpose and sections:** Sponsor/tier bonus summary metrics and four linked
  tier cards: Builder, Booster, Leader, and Legacy.
- **Forms, tables, popups, states:** No form, table, or popup. Metric values
  show zero; there is no explanatory empty state.
- **Controls:** Back navigation and links to `builder.html`, `booster.html`,
  `leader.html`, and `legacy.html`.
- **Screenshots:** [desktop](./design-screenshots/affiliate-desktop.png) ·
  [390px](./design-screenshots/affiliate-mobile-390.png)

### [`builder.html`](../html/builder.html) — Tier 1 bonus mockup

- **Purpose and sections:** Tier 1 Builder Bonus summary, five repeated
  Completed progress rows (each displays 58), and a Continue action.
- **Forms, tables, popups, states:** No form, table, popup, or empty state.
- **Controls:** Back and Continue. Continue points to `milstons.html`, which is
  not in the supplied page set.
- **Screenshots:** [desktop](./design-screenshots/builder-desktop.png) ·
  [390px](./design-screenshots/builder-mobile-390.png)

### [`booster.html`](../html/booster.html) — Tier 2 bonus mockup

- **Purpose and sections:** Tier 2 Booster Bonus summary and five repeated
  Completed progress rows, each displaying 58.
- **Forms, tables, popups, states:** No form, table, popup, or empty state.
- **Controls:** Back and Continue; Continue points to `#` and has no destination.
- **Screenshots:** [desktop](./design-screenshots/booster-desktop.png) ·
  [390px](./design-screenshots/booster-mobile-390.png)

### [`leader.html`](../html/leader.html) — Tier 3 bonus mockup

- **Purpose and sections:** Tier 3 Leader Bonus summary and five repeated
  Completed progress rows, each displaying 58.
- **Forms, tables, popups, states:** No form, table, popup, or empty state.
- **Controls:** Back and a Continue link to `#`.
- **Screenshots:** [desktop](./design-screenshots/leader-desktop.png) ·
  [390px](./design-screenshots/leader-mobile-390.png)

### [`legacy.html`](../html/legacy.html) — Tier 4 bonus mockup

- **Purpose and sections:** Tier 4 Legacy Bonus summary and five repeated
  Completed progress rows, each displaying 58.
- **Forms, tables, popups, states:** No form, table, popup, or empty state.
- **Controls:** Back and a Continue link to `#`.
- **Screenshots:** [desktop](./design-screenshots/legacy-desktop.png) ·
  [390px](./design-screenshots/legacy-mobile-390.png)

### [`profile.html`](../html/profile.html) — profile/settings menu mockup

- **Purpose and sections:** Placeholder member identity followed by menu rows
  for subscriptions, payment methods, purchase history, password, help, and
  sign out. A personal-information row is commented out in the HTML.
- **Forms, tables, popups, states:** No form or table. Sign out opens a
  confirmation dialog with Cancel and Log Out.
- **Controls:** Menu links target `subscription.html`, `add-new-card.html`,
  `not-yet.html`, `password.html`, and `help.html`; the first three targets
  are absent from this design set.
- **Screenshots:** [desktop](./design-screenshots/profile-desktop.png) ·
  [390px](./design-screenshots/profile-mobile-390.png)

### [`password.html`](../html/password.html) — password-change mockup

- **Purpose and sections:** Password change form.
- **Forms, tables, popups, states:** New Password and Confirm Password fields;
  Change Password button. A hidden success dialog has a “Let's Started” action.
  No table or empty state.
- **Controls:** Back; success action navigates to `sign-in.html`.
- **Screenshots:** [desktop](./design-screenshots/password-desktop.png) ·
  [390px](./design-screenshots/password-mobile-390.png)

### [`sign-in.html`](../html/sign-in.html) — sign-in mockup

- **Purpose and sections:** Email/password sign-in, remember-me option, forgot
  password link, and account-creation link.
- **Forms, tables, popups, states:** Email and Password fields; Remember me
  checkbox. A hidden sign-in success modal is present. Social-login buttons
  display a “Coming Soon” response. No table or explicit empty state.
- **Controls:** Sign in, forgot-password, sign-up, and social provider buttons.
  Forgot password points to missing `reset-password.html`.
- **Screenshots:** [desktop](./design-screenshots/sign-in-desktop.png) ·
  [390px](./design-screenshots/sign-in-mobile-390.png)

### [`sign-up.html`](../html/sign-up.html) — registration mockup

- **Purpose and sections:** New-account registration form and success state.
- **Forms, tables, popups, states:** Full Name, Phone (shown with a +1 prefix),
  Email, Password, and consent checkbox. Hidden success modal; no confirm
  password or sponsor/referral-code field. No table or empty state.
- **Controls:** Sign-up action, terms/privacy links, and sign-in link. Some
  policy/link targets are not present in the supplied pages.
- **Screenshots:** [desktop](./design-screenshots/sign-up-desktop.png) ·
  [390px](./design-screenshots/sign-up-mobile-390.png)

### [`help.html`](../html/help.html) — help-center mockup

- **Purpose and sections:** Search field, six topic/contact cards, and contact
  actions.
- **Forms, tables, popups, states:** Search input and a no-results message when
  no topics match. No table or modal.
- **Controls:** Topic cards, Chat with Support, and Email Us. The contact
  actions do not establish a connected support workflow in the static page.
- **Screenshots:** [desktop](./design-screenshots/help-desktop.png) ·
  [390px](./design-screenshots/help-mobile-390.png)

### [`support.html`](../html/support.html) — support-chat mockup

- **Purpose and sections:** Header with back/menu controls, hard-coded
  duplicate-charge conversation, and message composer.
- **Forms, tables, popups, states:** Reply text field, attachment icon, and
  send icon. No table, empty conversation state, or dialog; transcript and
  timestamps are static.
- **Controls:** Back, overflow menu, attach, and send. No ticket or message
  service is connected.
- **Screenshots:** [desktop](./design-screenshots/support-desktop.png) ·
  [390px](./design-screenshots/support-mobile-390.png)

## 2. Navigation and page flow

### Menus and destinations

- **Landing header order:** brand/home → Courses → Learning Path → Affiliate →
  FAQ → Login → Sign Up. The first four are page sections; Login and Sign Up
  are placeholders in the static design. Package CTAs also use placeholder or
  query-fragment URLs rather than opening a working checkout.
- **Member bottom navigation order** (where injected): Home →
  `user-home.html`; Teams → `team.html`; Dashboard → `affiliate.html`; Wallet →
  `wallet.html`; Profile → `profile.html`. It is fixed to the bottom of the
  viewport. Standalone auth and support screens use their own header/back
  controls rather than this menu.
- **Affiliate flow:** `affiliate.html` → each tier page. Builder Continue
  targets the missing `milstons.html`; the other tier Continue links target
  `#`.
- **Profile flow:** `profile.html` → password/help and placeholder
  subscription/payment/history destinations; Log Out opens a confirmation
  dialog.
- **Help flow:** `help.html` includes `support.html`; the support mockup has a
  back control. Sign-in's forgot-password target, `reset-password.html`, is
  absent.

### Text flow diagram

```text
Public visitor
  index.html
    ├─ Courses / Learning Path / Affiliate / FAQ → sections on index.html
    ├─ Login / Sign Up → placeholder links
    └─ package CTA → placeholder plan URL

Member mockup
  user-home.html ⇄ team.html
       ⇄ affiliate.html → builder.html / booster.html / leader.html / legacy.html
       ⇄ wallet.html
       ⇄ profile.html → password.html / help.html → support.html
  sign-in.html → sign-up.html
  sign-in.html → reset-password.html (missing)
```

The arrows describe intended/static links, not authenticated production
navigation. `#`, absent pages, and browser-history back controls do not imply
an implemented product flow.

## 3. Visual design and responsive behavior

- **Palette:** Near-black backgrounds (around `#050505`), dark cards/surfaces
  (including `#1c1c1c` and `#120d1f`), bright purple accents/buttons, gradient
  banners, white text, and muted gray secondary text.
- **Typography:** Roboto is the declared local typeface; larger bold headings
  are used on the landing page. Inner-page CSS falls back if its generated
  font URL fails.
- **Spacing and shape:** Compact 8px-ish controls, rounded cards around
  12–16px, purple borders/gradients, and generous vertical gaps between major
  cards. Landing content uses a wider marketing layout; older member pages
  use compact cards and fixed-width/side-by-side structures.
- **Icons and assets:** Local SVG icons, emoji, and raster illustrations;
  no external icon/UI framework was found. The landing uses its own branded
  logo treatment and CSS.
- **Navigation chrome:** The landing page has a top navigation. Most member
  mockups use a fixed five-item bottom bar plus a centered title/back control;
  no persistent sidebar is shown. Support and auth pages are standalone.
- **Libraries:** `output.css` is compiled Tailwind CSS 3.4.19; `custom-styles.css`
  and `new.css` add project-specific styles; local JavaScript handles page
  behavior. The landing page uses its own `new.css`/`new.js`. No external
  component library is evident in the supplied HTML.
- **Mobile findings:** The landing is responsive in broad strokes, but some
  hero text and horizontal CTAs/cards extend beyond the 390px viewport. Several
  legacy dashboard layouts visibly clip at the right edge, including Wallet
  cards/actions and the member home package carousel. The fixed bottom
  navigation also has little room at this width. Screenshots document the
  observed result; they are not claims that the mobile layouts are acceptable.
- **Observed asset/script failures:** Inner-page output CSS requests fonts at
  `/assets/assets/fonts/Roboto-*.woff2` (404), although `tokens.css` uses a
  different relative font path. Browser requests also failed for
  `/assets/assets/images/homeBg.png`, the landing `/assets/images/logo.png`
  (the available logo asset is SVG), and a sign-up flag asset. Several inner
  pages report a `welcomeCaorajol.js:58` TypeError when the script expects an
  element that is not present. These are findings from the supplied design,
  not changes made during this report.

## 4. Mapping to the current web UI and API

The current UI route map is in [`App.tsx`](../apps/web/src/App.tsx); the static
HTML pages are not wired to those routes. API paths below include the `/api`
mount prefix from [`main.ts`](../apps/api/src/main.ts).

| Design page | Closest existing UI route | Existing API / mapping |
|---|---|---|
| `index.html` | `/` (landing route) | Static landing copy has no direct API dependency. Authenticated package data is available at `GET /api/packages`, but the design's public cards are not the member package flow. |
| `user-home.html` | `/dashboard` (currently a dashboard placeholder) | `GET /api/auth/me` for session identity; `GET /api/packages` for package data. Referral lookup/registration exist at `/api/auth/referrals/:code` and `/api/auth/register`. No affiliate-bonus summary is exposed for this page. |
| `wallet.html` | `/dashboard/wallet` | Wallet summary, company QR/image, top-ups, Withdraw-to-Main transfer, withdrawal requests, activation target/activation, and Starter refund summary/request are implemented under `/api/wallets` and `/api/refunds`. There is no bank-transfer payout action; withdrawal is a request. |
| `team.html` | No direct team route | No direct-team/member roster endpoint was found. Referral-code lookup exists, and `/api/matrix/:tier` is for the placement tree, not the sponsor's direct team. |
| `affiliate.html` | No affiliate-bonus route | No sponsor/member bonus-reporting API or bonus payout screen was found. |
| `builder.html` | No bonus route | Matrix placement/tree is available at `/dashboard/matrix-tree` and `/api/matrix/:tier`; those endpoints expose tree placement/viewing, not tier bonus calculations. |
| `booster.html` | No bonus route | Same distinction as Builder: tree data only, no matrix bonus values/progress. |
| `leader.html` | No bonus route | Same distinction as Builder: tree data only, no matrix bonus values/progress. |
| `legacy.html` | No bonus route | Same distinction as Builder: tree data only, no matrix bonus values/progress. |
| `profile.html` | No member profile route | `GET /api/auth/me` and `POST /api/auth/logout` exist. No member profile-edit route is exposed by the current UI/API. |
| `password.html` | Password/recovery modes inside `/login`; no separate route | `POST /api/auth/change-password`, `/api/auth/forgot-password`, and `/api/auth/reset-password`, with CSRF/session handling. |
| `sign-in.html` | `/login` | `POST /api/auth/login`; session/refresh/logout and current-user routes are also present. The static social-login buttons have no matching provider flow. |
| `sign-up.html` | `/signup` or referral route `/:code` | `GET /api/auth/referrals/:code` and `POST /api/auth/register`. The static form omits the sponsor/referral code used by the referral registration path. |
| `help.html` | No help-center route | No help-topic/search API was found. |
| `support.html` | No support route | No support-ticket/chat/message API was found. |

Related implemented screens not represented as full design pages include
`/dashboard/packages`, `/dashboard/library`, `/dashboard/matrix-tree`,
`/admin/payment-settings`, `/admin/wallets`, `/admin/refunds`, and
`/admin/matrix-tree`. The matrix API supports summary, levels, on-demand
children, and User ID search; the admin response also reports a queue hold.

## 5. Gaps, rule conflicts, and sample content

### Implemented product features missing or underrepresented in the design

- The static Wallet page omits the actual manual company UPI QR top-up flow,
  amount/UTR/screenshot fields, pending top-up status, admin verification,
  withdrawal request minimum, activation by User ID, and the Starter refund
  request/admin decision flow.
- There is no designed package purchase/upgrade state or secure eBook/video
  library/access confirmation, despite current package and library routes.
- The member/admin matrix tree pages and their placement/search/level behavior
  have no corresponding tree visualization in these 15 files. The affiliate
  tier pages should not be mistaken for matrix-tree views.
- Direct-team roster, affiliate bonus ledger, profile editing, help content,
  support tickets, KYC, and payment-card management are not available as
  corresponding current member UI/API features.

### Design features without a matching backend flow

- Affiliate income/bonus summaries and the four tier bonus progress pages.
- Transfer to a bank account and payment-card management.
- Social-provider sign-in.
- Working member team search/counts, profile settings, support chat/ticket
  messaging, and help-topic search.
- Landing package-selection CTAs and the sign-up page's generic path are not
  connected to a complete purchase/activation flow from the static pages.

### Conflicts with project rules

- **Bonuses:** “Get up to 50% Bonus on All Courses,” referral rewards, and the
  Builder/Booster/Leader/Legacy bonus screens imply bonus amounts/qualification.
  Current scope is placement and tree viewing only; matrix bonus calculation,
  payout cycles, and income promises are out of scope. The landing FAQ does
  state that trading education is not investment advice and does not guarantee
  returns, but that disclaimer does not resolve the separate bonus claims.
- **Wallets and withdrawals:** “Transfer To Bank Account” conflicts with the
  current request-only withdrawal flow (minimum Rs. 500) and the permitted
  Withdraw-to-own-Main transfer. Wallet top-ups use the company UPI details and
  manual admin verification, not cards or a payment gateway.
- **Refunds:** The static support transcript presents a generic duplicate-charge
  refund. The actual rule is Starter-only with a Rs. 99 fee, eligibility and
  timing limits, admin accept/decline, and no refund for Intern, Explorer, or
  Mastery. Wallet top-ups are never refundable. The mockup gives no indication
  of these boundaries.
- **Activation/referral:** The registration mockup has no sponsor/referral
  field, while referral registration is part of the current flow. Package and
  referral buttons also do not state the actual member activation mechanics.

### Sample or placeholder data to replace/confirm

- `[user_name]`, `[user_id]`, the 4.5k/2.8k/950 package counts, 4.9 ratings,
  zero wallet/bonus metrics, and the repeated five “Completed 58” rows.
- Static team member rows and tier totals; these are not live team or placement
  data.
- Hard-coded course/package titles and course imagery.
- “Get up to 50% Bonus”/refer-and-earn copy.
- The launch countdown/date (1 Jan 2027), which needs confirmation before use.
- Support transcript: “Professional Web Development Course,” the duplicate
  charge and March 24, 2025 date, canned agent response, and 8:12 AM timestamps.
- “Learn 2 TradeX”/“Edavro” branding differences and the +1 phone prefix.

No explicit guaranteed trading-profit figure was found. The marketing copy
does include referral/bonus earning language; confirm whether it is approved
and substantiated before retaining it.

## 6. Questions for the product owner

1. Should the four bonus pages be removed, or replaced with the placement-only
   matrix tree? Are Team (referrals) and Matrix (placement) separate member
   destinations?
2. Which menu order and destinations are authoritative for the member
   dashboard? Should the five-item bottom menu remain?
3. Are referral-reward and “up to 50% bonus” statements approved and supported
   by a separately authorized business rule? If not, what copy should replace
   them?
4. Which package/course counts, ratings, member rows, and support conversation
   are real approved content versus sample data?
5. What is the approved brand spelling, phone country code, and launch date?
6. Should card payment and social sign-in be removed from the design, given the
   manual UPI top-up and current auth flows?
7. What support/help workflow, contact address, refund guidance, and response
   states should the design represent?
8. Should the profile menu expose subscriptions, purchase history, and personal
   information, and what are their intended destinations?

## Findings summary

The visual direction is consistent—dark surfaces, purple accents, compact
cards, Roboto, and a fixed bottom navigation—but the supplied member pages are
mostly static mockups. At 390px, several layouts clip horizontally. The largest
functional mismatches are the bonus/earnings presentation, bank-transfer/card
actions, missing Starter-only refund context, missing direct-team/support
backends, and the absence of the implemented package/library/matrix flows.
