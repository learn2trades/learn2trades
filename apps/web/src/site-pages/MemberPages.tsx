import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Link, Outlet, useLocation, useNavigate } from "react-router-dom";
import { apiBase, fetchCsrf, fetchSession, type SessionResult } from "./AccountPages";

type MemberProfile = {
  member: {
    userId: string;
    fullName: string;
    email: string;
    mobile: string;
    status: string;
    level: number;
    referralCode: string | null;
    createdAt: string;
  };
  packages: Array<{
    name: string;
    level: number;
    pricePaise: number;
    owned: boolean;
    canPurchase: boolean;
  }>;
  purchases: Array<{
    id: string;
    pricePaise: number;
    activatedAt: string;
    package: { level: number; name: string };
    invoices: Array<{ id: string; invoiceNo: string; amountPaise: number; issuedAt: string }>;
    creditNotes: Array<{
      id: string;
      creditNoteNo: string;
      amountPaise: number;
      feePaise: number;
      issuedAt: string;
    }>;
  }>;
};

type TeamMember = {
  userId: string;
  fullName: string;
  package: { name: string; level: number } | null;
  status: string;
  joinedAt: string;
};

type TeamResult = { members: TeamMember[] };

type BonusType = "STARTER" | "INTERN" | "EXPLORER" | "MASTERY";
type ReferralBonusTotals = {
  pendingPaise: number;
  releasedPaise: number;
  washedOutPaise: number;
  memberCount: number;
};
type ReferralBonusSummary = {
  totals: Omit<ReferralBonusTotals, "entryCount">;
  byType: Record<BonusType, ReferralBonusTotals>;
  metrics: {
    totalEarnedPaise: number;
    totalTakenPaise: number;
    balancePaise: number;
  };
};
type KycProfile = {
  pan: string;
  accountHolderName: string;
  accountNumber: string;
  ifsc: string;
  upiNumber: string;
  upiId: string;
  updatedAt: string;
};
type KycResult = { profile: KycProfile | null };

const bonusTypes: { type: BonusType; label: string }[] = [
  { type: "STARTER", label: "Starter" },
  { type: "INTERN", label: "Intern" },
  { type: "EXPLORER", label: "Explorer" },
  { type: "MASTERY", label: "Mastery" },
];

const memberNav = [
  { label: "Home", to: "/dashboard", icon: "/assets/icons/home.svg" },
  { label: "Teams", to: "/dashboard/team", icon: "/assets/icons/user.svg" },
  { label: "Dashboard", to: "/dashboard/affiliate", icon: "/assets/icons/acadamic.svg" },
  { label: "Wallet", to: "/dashboard/wallet", icon: "/assets/icons/card.svg" },
  { label: "Profile", to: "/dashboard/profile", icon: "/assets/icons/user.svg" },
];

const DESIGN_PROGRESS_VALUE = 58;

const tierPages = [
  { title: "Builder", bonusLabel: "Builder", level: 1, to: "/dashboard/tier/builder" },
  { title: "Booster", bonusLabel: "Booster", level: 2, to: "/dashboard/tier/booster" },
  { title: "Leader", bonusLabel: "Leaders", level: 3, to: "/dashboard/tier/leader" },
  { title: "Legacy", bonusLabel: "Legacy", level: 4, to: "/dashboard/tier/legacy" },
];

function formatPaise(amount: number) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 2,
  }).format(amount / 100);
}

function responseMessage(body: unknown, fallback: string) {
  if (typeof body !== "object" || body === null) return fallback;
  if ("message" in body && typeof body.message === "string") return body.message;
  if (
    "error" in body &&
    typeof body.error === "object" &&
    body.error !== null &&
    "message" in body.error &&
    typeof body.error.message === "string"
  ) return body.error.message;
  return fallback;
}

function isKycResult(value: unknown): value is KycResult {
  if (typeof value !== "object" || value === null || !("profile" in value)) return false;
  if (value.profile === null) return true;
  return (
    typeof value.profile === "object" &&
    value.profile !== null &&
    "pan" in value.profile &&
    typeof value.profile.pan === "string" &&
    "accountHolderName" in value.profile &&
    typeof value.profile.accountHolderName === "string" &&
    "accountNumber" in value.profile &&
    typeof value.profile.accountNumber === "string" &&
    "ifsc" in value.profile &&
    typeof value.profile.ifsc === "string" &&
    "upiNumber" in value.profile &&
    typeof value.profile.upiNumber === "string" &&
    "upiId" in value.profile &&
    typeof value.profile.upiId === "string" &&
    "updatedAt" in value.profile &&
    typeof value.profile.updatedAt === "string"
  );
}

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(`${apiBase()}${path}`, { credentials: "include" });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(responseMessage(body, "The request could not be completed."));
  }
  return body as T;
}

function MemberError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="member-state member-state--error" role="alert">
      <p>{message}</p>
      {onRetry && <button className="member-button member-button--outline" onClick={onRetry}>Try again</button>}
    </div>
  );
}

function useMemberProfile() {
  const [profile, setProfile] = useState<MemberProfile | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let active = true;
    setError("");
    getJson<MemberProfile>("/member/profile")
      .then((result) => { if (active) setProfile(result); })
      .catch((cause: unknown) => { if (active) setError(cause instanceof Error ? cause.message : "Unable to load your profile."); });
    return () => { active = false; };
  }, [retry]);

  return { profile, error, retry: () => setRetry((value) => value + 1) };
}

export function MemberDashboardLayout() {
  const [authorized, setAuthorized] = useState(false);
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const location = useLocation();
  const navigate = useNavigate();
  const memberPath = location.pathname.replace(/\/+$/, "") || "/";
  const hideBottomNav = ["/dashboard/help", "/dashboard/support", "/dashboard/password"].includes(memberPath);

  useEffect(() => {
    let active = true;
    setChecking(true);
    setError("");
    fetchSession()
      .then((session: SessionResult | null) => {
        if (!active) return;
        if (!session) {
          navigate("/login", { replace: true });
          return;
        }
        if (session.role !== "member") {
          navigate(session.role === "admin" ? "/admin" : "/login", { replace: true });
          return;
        }
        setAuthorized(true);
      })
      .catch((cause: unknown) => {
        if (active) setError(cause instanceof Error ? cause.message : "Unable to verify your session.");
      })
      .finally(() => { if (active) setChecking(false); });
    return () => { active = false; };
  }, [navigate, retry]);

  if (checking) return <main className="member-shell"><div className="member-state">Loading your account…</div></main>;
  if (error) return <main className="member-shell"><MemberError message={error} onRetry={() => setRetry((value) => value + 1)} /></main>;
  if (!authorized) return null;

  return (
    <div className="member-shell">
      <Outlet />
      {!hideBottomNav && (
        <nav className="member-bottom-nav" aria-label="Member navigation">
          {memberNav.map((item) => {
            const active = item.to === "/dashboard"
              ? location.pathname === item.to
              : location.pathname === item.to || location.pathname.startsWith(`${item.to}/`);
            return (
              <Link className={active ? "member-nav-item is-active" : "member-nav-item"} to={item.to} key={item.label}>
                <img src={item.icon} alt="" />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>
      )}
    </div>
  );
}

function PageHeader({ title, backTo = "/dashboard", action }: { title: string; backTo?: string; action?: ReactNode }) {
  return (
    <header className="member-page-header">
      <Link to={backTo} aria-label="Go back" className="member-back-button">
        <img src="/assets/icons/arrow-left.svg" alt="" />
      </Link>
      <h1>{title}</h1>
      {action ?? <span className="member-header-spacer" aria-hidden="true" />}
    </header>
  );
}

function MemberLoading({ label = "Loading…" }: { label?: string }) {
  return <div className="member-state" role="status">{label}</div>;
}

function dateLabel(value: string) {
  return new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" }).format(new Date(value));
}

function MemberReferralBanner({ member }: { member: MemberProfile["member"] }) {
  const [referralLink, setReferralLink] = useState("");
  const [feedback, setFeedback] = useState("");

  useEffect(() => {
    if (member.referralCode && typeof window !== "undefined") {
      setReferralLink(`${window.location.origin}/${encodeURIComponent(member.referralCode)}`);
    } else {
      setReferralLink("");
    }
  }, [member.referralCode]);

  async function copyReferral() {
    if (!referralLink) return;
    try {
      await navigator.clipboard.writeText(referralLink);
      setFeedback("Referral link copied.");
    } catch {
      setFeedback("Could not copy the referral link. Check clipboard permissions and try again.");
    }
  }

  async function shareReferral() {
    if (!referralLink) return;
    if (navigator.share) {
      try {
        await navigator.share({ title: "Learn 2 Trades", text: "Join me on Learn 2 Trades.", url: referralLink });
      } catch (cause) {
        if (cause instanceof Error && cause.name !== "AbortError") {
          setFeedback("Could not open the share sheet. You can copy your referral link instead.");
        }
      }
      return;
    }
    await copyReferral();
  }

  return (
    <>
      <section className="member-promo" aria-label="Referral promotion">
        <div className="member-promo-copy">
          <strong>Get up to 50% Bonus on All Courses!</strong>
          <p>Upgrade your skills with Learn 2 Trades. Refer Your Friends and Earn Rewards.</p>
          {referralLink ? (
            <div className="member-promo-actions">
              <button type="button" className="member-button member-button--light" onClick={shareReferral}>Refer Now</button>
              <button type="button" className="member-button member-button--light" onClick={copyReferral}>Share Link</button>
            </div>
          ) : !member.referralCode ? <Link className="member-button member-button--light" to="/dashboard/wallet">Activate to get your referral link</Link> : null}
        </div>
        <img className="member-promo-image" src="/assets/images/image_offer_banner.png" alt="" />
      </section>
      {feedback && <p className="member-feedback" role="status">{feedback}</p>}
    </>
  );
}

export function MemberHomePage() {
  const { profile, error, retry } = useMemberProfile();

  const activePackages = profile?.packages.filter((item) => item.owned) ?? [];
  const nextPackage = profile?.packages.find((item) => item.canPurchase);

  if (error) return <main className="member-page"><MemberError message={error} onRetry={retry} /></main>;
  if (!profile) return <main className="member-page"><MemberLoading label="Loading your dashboard…" /></main>;

  return (
    <main className="member-page member-home">
      <div className="member-home-heading">
        <Link to="/dashboard/profile" aria-label="Open profile"><img className="member-brand-mark" src="/logo.svg" alt="Learn 2 Trades" /></Link>
        <div><h1>Welcome <span>{profile.member.fullName}</span></h1><p className="member-user-id">{profile.member.userId}</p></div>
        <Link className="member-icon-button" to="/dashboard/profile" aria-label="Open profile"><img src="/assets/icons/user.svg" alt="" /></Link>
      </div>

      <MemberReferralBanner member={profile.member} />

      <section className="member-section">
        <div className="member-section-heading"><h2>My Packages</h2><Link to="/dashboard/packages">View all</Link></div>
        {activePackages.length ? (
          <div className="member-package-grid">
            {activePackages.map((item) => (
              <article className="member-package-card" key={item.level}>
                <span className="member-package-level">LEVEL {item.level}</span>
                <h3>{item.name}</h3>
                <p>{formatPaise(item.pricePaise)}</p>
                <Link to="/dashboard/library" className="member-text-link">Open library <span aria-hidden="true">→</span></Link>
              </article>
            ))}
          </div>
        ) : <div className="member-empty-state"><p>No package activations yet.</p><Link className="member-button member-button--primary" to="/dashboard/wallet">Browse packages</Link></div>}
      </section>

      <section className="member-next-package">
        <div><p className="member-eyebrow">YOUR NEXT STEP</p><h2>{nextPackage ? `Upgrade to ${nextPackage.name}` : "You’re all caught up"}</h2>
          <p>{nextPackage ? `Package price: ${formatPaise(nextPackage.pricePaise)}` : "You already have the highest package available."}</p></div>
        {nextPackage && <Link className="member-button member-button--primary" to="/dashboard/wallet">Upgrade now</Link>}
      </section>
    </main>
  );
}

export function MemberTeamPage() {
  const profileState = useMemberProfile();
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<TeamResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    getJson<TeamResult>(`/member/team?search=${encodeURIComponent(query.trim())}`)
      .then((data) => { if (active) setResult(data); })
      .catch((cause: unknown) => { if (active) setError(cause instanceof Error ? cause.message : "Unable to load your team."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [query, retry]);

  return (
    <main className="member-page">
      <PageHeader title="My Team" />
      {profileState.error ? <MemberError message={profileState.error} onRetry={profileState.retry} /> : profileState.profile ? <MemberReferralBanner member={profileState.profile.member} /> : null}
      <p className="member-page-lede">Your direct referrals</p>
      <label className="member-search">
        <img src="/assets/icons/search.svg" alt="" />
        <input aria-label="Search direct referrals" placeholder="Search by name or User ID" value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>
      {error ? <MemberError message={error} onRetry={() => setRetry((value) => value + 1)} /> : loading ? <MemberLoading label="Loading direct referrals…" /> : result?.members.length ? (
        <section className="member-team-list" aria-label="Direct referrals">
          <p className="member-result-count">{result.members.length} direct {result.members.length === 1 ? "referral" : "referrals"}</p>
          {result.members.map((member) => (
            <article className="member-team-card" key={member.userId}>
              <div className="member-avatar" aria-hidden="true"><img src="/logo.svg" alt="" /></div>
              <div className="member-team-details"><h2>{member.fullName}</h2><p>{member.userId}</p><span>{member.package?.name ?? "No package"}</span></div>
              <div className="member-team-meta"><span className={`member-status member-status--${member.status.toLowerCase()}`}>{member.status}</span><time dateTime={member.joinedAt}>{dateLabel(member.joinedAt)}</time></div>
            </article>
          ))}
        </section>
      ) : <div className="member-empty-state"><img src="/assets/icons/acadamic.svg" alt="" /><h2>No direct referrals found</h2><p>{query ? "Try another name or User ID." : "Your direct referrals will appear here."}</p></div>}
    </main>
  );
}

export function MemberAffiliatePage() {
  const [summary, setSummary] = useState<ReferralBonusSummary | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    getJson<ReferralBonusSummary>("/member/bonuses")
      .then((data) => { if (active) setSummary(data); })
      .catch((cause: unknown) => { if (active) setError(cause instanceof Error ? cause.message : "Unable to load bonus balances."); });
    return () => { active = false; };
  }, [retry]);

  return (
    <main className="member-page">
      <PageHeader title="Affiliate Dashboard" />
      {error ? <MemberError message={error} onRetry={() => setRetry((value) => value + 1)} /> : !summary ? <MemberLoading label="Loading your bonus summary…" /> : (
        <>
          <section className="member-bonus-type-grid" aria-label="Referral bonuses by package">
            {bonusTypes.map(({ type, label }) => {
              const totals = summary.byType[type];
              return (
                <article className="member-bonus-type-card" key={type}>
                  <p>{label} Bonus</p>
                  <div><span aria-label={`${totals.memberCount} referred members`}>👥 {totals.memberCount}</span><strong>{formatPaise(totals.releasedPaise)}</strong></div>
                </article>
              );
            })}
          </section>
          <section className="member-tier-grid" aria-label="Tier bonus progress">
            {tierPages.map((tier) => (
              <Link className="member-tier-card" to={tier.to} key={tier.title}>
                <p>{tier.title} Bonus</p>
                <div><span aria-hidden="true" /><strong>{formatPaise(0)}</strong></div>
              </Link>
            ))}
          </section>
          <section className="member-bonus-metric-list" aria-label="Affiliate totals">
            <article><span>Total Earned</span><strong>{formatPaise(summary.metrics.totalEarnedPaise)}</strong></article>
            <article><span>Total Taken</span><strong>{formatPaise(summary.metrics.totalTakenPaise)}</strong></article>
            <article><span>Balance</span><strong>{formatPaise(summary.metrics.balancePaise)}</strong></article>
          </section>
        </>
      )}
    </main>
  );
}

export function MemberTierProgressPage() {
  const location = useLocation();
  const tierSlug = location.pathname.split("/").pop() ?? "builder";
  const tier = tierPages.find((item) => item.to.endsWith(tierSlug)) ?? tierPages[0];
  return (
    <main className="member-page member-tier-page">
      <PageHeader title={`Tier ${tier.level} - ${tier.bonusLabel} Bonus`} backTo="/dashboard/affiliate" />
      <article className="member-tier-static-bonus"><span>{tier.bonusLabel} Bonus</span><strong>{formatPaise(0)}</strong></article>
      <section className="member-progress-list" aria-label={`${tier.title} progress`}>
        <h2>Tier {tier.level} - {tier.bonusLabel} Bonus Progress</h2>
        {Array.from({ length: 5 }, (_, index) => (
          <div className="member-progress-row" key={index}>
            <div className="member-progress-label"><span>Completed</span><strong>{DESIGN_PROGRESS_VALUE}</strong></div>
            <div className="member-progress-track" role="progressbar" aria-label={`Progress ${index + 1}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={DESIGN_PROGRESS_VALUE}><span style={{ width: `${DESIGN_PROGRESS_VALUE}%` }} /></div>
          </div>
        ))}
      </section>
      <button className="member-button member-button--primary member-tier-continue" type="button">Continue</button>
    </main>
  );
}

export function MemberProfilePage() {
  const { profile, error, retry } = useMemberProfile();
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [logoutError, setLogoutError] = useState("");
  const navigate = useNavigate();

  async function logout() {
    setLogoutError("");
    try {
      const csrf = await fetchCsrf();
      const response = await fetch(`${apiBase()}/auth/logout`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
        body: JSON.stringify({}),
      });
      if (!response.ok) {
        const body: unknown = await response.json().catch(() => ({}));
        throw new Error(responseMessage(body, "Unable to log out."));
      }
      navigate("/login", { replace: true });
    } catch (cause) {
      setLogoutError(cause instanceof Error ? cause.message : "Unable to log out.");
    }
  }

  if (error) return <main className="member-page"><MemberError message={error} onRetry={retry} /></main>;
  if (!profile) return <main className="member-page"><MemberLoading label="Loading your profile…" /></main>;

  return (
    <main className="member-page">
      <PageHeader title="My Profile" />
      <section className="member-profile-card">
        <div className="member-profile-avatar" aria-hidden="true"><img src="/logo.svg" alt="" /></div>
        <h2>{profile.member.fullName}</h2><p>{profile.member.userId}</p>
        <span className={`member-status member-status--${profile.member.status.toLowerCase()}`}>{profile.member.status}</span>
      </section>
      <section className="member-profile-details">
        <h2>Personal details</h2>
        <dl><div><dt>Email</dt><dd>{profile.member.email}</dd></div><div><dt>Phone</dt><dd>{profile.member.mobile || "Not provided"}</dd></div><div><dt>Joined</dt><dd>{dateLabel(profile.member.createdAt)}</dd></div></dl>
      </section>
      <section className="member-profile-details">
        <h2>Packages</h2>
        {profile.packages.filter((item) => item.owned).length ? profile.packages.filter((item) => item.owned).map((item) => (
          <article className="member-profile-package" key={item.level}><span>{item.name}</span><strong>{formatPaise(item.pricePaise)}</strong></article>
        )) : <p className="member-muted">No package activations yet.</p>}
      </section>
      <section className="member-profile-details">
        <div className="member-section-heading"><h2>Purchase history</h2><span>{profile.purchases.length} purchases</span></div>
        {profile.purchases.length ? <div className="member-purchases">
          {profile.purchases.map((purchase) => (
            <article className="member-purchase" key={purchase.id}>
              <div><h3>{purchase.package.name}</h3><time dateTime={purchase.activatedAt}>{dateLabel(purchase.activatedAt)}</time></div><strong>{formatPaise(purchase.pricePaise)}</strong>
              <div className="member-document-links">
                {purchase.invoices.map((invoice) => <a key={invoice.invoiceNo} href={`${apiBase()}/member/documents/invoices/${invoice.id}/pdf`} target="_blank" rel="noreferrer">Invoice {invoice.invoiceNo} · {formatPaise(invoice.amountPaise)} · PDF</a>)}
                {purchase.creditNotes.map((note) => <a key={note.creditNoteNo} href={`${apiBase()}/member/documents/credit-notes/${note.id}/pdf`} target="_blank" rel="noreferrer">Credit note {note.creditNoteNo} · net {formatPaise(note.amountPaise)} · fee {formatPaise(note.feePaise)} · PDF</a>)}
              </div>
            </article>
          ))}
        </div> : <p className="member-muted">No purchases yet.</p>}
      </section>
      <section className="member-profile-links">
        <Link to="/dashboard/library"><img src="/assets/icons/subscription.svg" alt="" /><span>My Library</span><b>→</b></Link>
        <Link to="/dashboard/profile/kyc"><img src="/assets/icons/doc_file.svg" alt="" /><span>KYC Details</span><b>→</b></Link>
        <Link to="/dashboard/password"><img src="/assets/icons/key.svg" alt="" /><span>Change password</span><b>→</b></Link>
        <Link to="/dashboard/help"><img src="/assets/icons/doc_file.svg" alt="" /><span>Help Center</span><b>→</b></Link>
        <button type="button" onClick={() => setLogoutOpen(true)}><img src="/assets/icons/logout.svg" alt="" /><span>Sign Out</span><b>→</b></button>
      </section>
      {logoutOpen && (
        <div className="member-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setLogoutOpen(false); }}>
          <section className="member-modal" role="dialog" aria-modal="true" aria-labelledby="logout-title">
            <h2 id="logout-title">Are you sure you want to logout?</h2>
            {logoutError && <p className="member-form-error" role="alert">{logoutError}</p>}
            <div className="member-modal-actions"><button className="member-button member-button--outline" onClick={() => setLogoutOpen(false)}>Cancel</button><button className="member-button member-button--primary" onClick={logout}>Log Out</button></div>
          </section>
        </div>
      )}
    </main>
  );
}

export function MemberKycPage() {
  const [profile, setProfile] = useState<KycProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    getJson<KycResult>("/member/kyc")
      .then((result) => { if (active) setProfile(result.profile); })
      .catch((cause: unknown) => {
        if (active) setError(cause instanceof Error ? cause.message : "Unable to load KYC details.");
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [retry]);

  async function saveKyc(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    setError("");
    setMessage("");
    setSaving(true);
    const form = new FormData(event.currentTarget);
    try {
      const csrf = await fetchCsrf();
      const response = await fetch(`${apiBase()}/member/kyc`, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
        body: JSON.stringify({
          pan: form.get("pan"),
          accountHolderName: form.get("accountHolderName"),
          accountNumber: form.get("accountNumber"),
          ifsc: form.get("ifsc"),
          upiNumber: form.get("upiNumber"),
          upiId: form.get("upiId"),
        }),
      });
      const body: unknown = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(responseMessage(body, "Unable to save KYC details."));
      if (!isKycResult(body)) throw new Error("The KYC save response was invalid.");
      const result = body;
      setProfile(result.profile);
      setMessage("KYC details saved securely.");
      formElement.reset();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save KYC details.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="member-page">
      <PageHeader title="KYC Details" backTo="/dashboard/profile" />
      <p className="member-page-lede">Your PAN and bank details are encrypted at rest. Saved values are shown masked.</p>
      {error && <MemberError message={error} onRetry={() => setRetry((value) => value + 1)} />}
      {loading ? <MemberLoading label="Loading KYC details…" /> : (
        <>
          {profile && (
            <section className="member-kyc-saved" aria-label="Saved KYC details">
              <h2>Saved details</h2>
              <dl>
                <div><dt>PAN</dt><dd>{profile.pan}</dd></div>
                <div><dt>Account holder</dt><dd>{profile.accountHolderName}</dd></div>
                <div><dt>Account number</dt><dd>{profile.accountNumber}</dd></div>
                <div><dt>IFSC</dt><dd>{profile.ifsc}</dd></div>
                <div><dt>UPI number</dt><dd>{profile.upiNumber || "Not set"}</dd></div>
                <div><dt>UPI ID</dt><dd>{profile.upiId || "Not set"}</dd></div>
              </dl>
              <p>Updated {dateLabel(profile.updatedAt)}</p>
            </section>
          )}
          <form className="member-form member-kyc-form" onSubmit={saveKyc}>
            <label>PAN<input name="pan" autoComplete="off" maxLength={10} placeholder="ABCDE1234F" required /></label>
            <label>Account holder name<input name="accountHolderName" autoComplete="name" maxLength={120} required /></label>
            <label>Bank account number<input name="accountNumber" inputMode="numeric" autoComplete="off" maxLength={18} required /></label>
            <label>IFSC code<input name="ifsc" autoComplete="off" maxLength={11} placeholder="ABCD0123456" required /></label>
            <label>UPI number<input name="upiNumber" inputMode="numeric" maxLength={15} /></label>
            <label>UPI ID<input name="upiId" maxLength={255} /></label>
            {message && <p className="member-feedback" role="status">{message}</p>}
            <button className="member-button member-button--primary" disabled={saving}>{saving ? "Saving…" : profile ? "Replace KYC details" : "Save KYC details"}</button>
          </form>
        </>
      )}
    </main>
  );
}

export function MemberPasswordPage() {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage("");
    setError("");
    if (newPassword !== confirmation) { setError("New password and confirmation do not match."); return; }
    setSaving(true);
    try {
      const csrf = await fetchCsrf();
      const response = await fetch(`${apiBase()}/member/password`, {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
        body: JSON.stringify({ currentPassword, password: newPassword, confirmPassword: confirmation }),
      });
      const body: unknown = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(responseMessage(body, "Unable to change your password."));
      setMessage("Password updated. Please sign in again with your new password.");
      setCurrentPassword(""); setNewPassword(""); setConfirmation("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to change your password.");
    } finally { setSaving(false); }
  }

  return (
    <main className="member-page">
      <PageHeader title="Change Password" backTo="/dashboard/profile" />
      <p className="member-page-lede">Keep your account secure with a strong password.</p>
      <form className="member-form" onSubmit={submit}>
        <label>Current password<input type="password" autoComplete="current-password" required value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} /></label>
        <label>New password<input type="password" autoComplete="new-password" minLength={8} required value={newPassword} onChange={(event) => setNewPassword(event.target.value)} /></label>
        <label>Confirm new password<input type="password" autoComplete="new-password" minLength={8} required value={confirmation} onChange={(event) => setConfirmation(event.target.value)} /></label>
        {error && <p className="member-form-error" role="alert">{error}</p>}
        <button className="member-button member-button--primary" disabled={saving}>{saving ? "Updating…" : "Change Password"}</button>
      </form>
      {message && (
        <div className="member-modal-backdrop">
          <section className="member-modal member-password-success" role="dialog" aria-modal="true" aria-labelledby="password-success-title">
            <h2 id="password-success-title">Password updated</h2>
            <p>You can now log in with your new password.</p>
            <Link className="member-button member-button--primary" to="/login">Let&apos;s Started</Link>
          </section>
        </div>
      )}
    </main>
  );
}

const helpTopics = [
  { title: "Courses & Learning", description: "How to enroll, access, and complete your course." },
  { title: "Payments & Subscriptions", description: "Learn about billing, refunds, and plan upgrades." },
  { title: "Certificates & Progress", description: "How to download certificate or track course completion." },
  { title: "App Settings", description: "Manage notifications, profile, and preferences." },
  { title: "Contact Support", description: "Can't find what you're looking for? We're here to help!", contact: true },
  { title: "Have any questions?", description: "Can't find what you're looking for? We're here to help!", contact: true },
];

export function MemberHelpPage() {
  const [search, setSearch] = useState("");
  const [feedback, setFeedback] = useState("");
  const visibleTopics = useMemo(() => helpTopics.filter((topic) => `${topic.title} ${topic.description}`.toLowerCase().includes(search.toLowerCase())), [search]);
  return (
    <main className="member-page">
      <PageHeader title="Help Center" backTo="/dashboard/profile" />
      <label className="member-search"><img src="/assets/icons/search.svg" alt="" /><input aria-label="Search help topics" placeholder="Type your question here..." value={search} onChange={(event) => setSearch(event.target.value)} /></label>
      <section className="member-help-list">
        {visibleTopics.length ? visibleTopics.map((topic) => (
          <article className="member-help-topic" key={topic.title}>
            <h2>{topic.title}</h2><p>{topic.description}</p>
            {topic.contact && <Link to="/dashboard/support">Contact with Us <span aria-hidden="true">→</span></Link>}
          </article>
        )) : <div className="member-help-empty">No topics found.</div>}
      </section>
      <section className="member-contact-card"><h2>Need More Help?</h2><div className="member-contact-actions"><Link className="member-button member-button--outline" to="/dashboard/support">Chat with Support</Link><button className="member-button member-button--primary" type="button" onClick={() => setFeedback("Support email is not configured. Please use the support chat.")}>Email Us</button></div>{feedback && <p className="member-feedback" role="status">{feedback}</p>}</section>
    </main>
  );
}

export function MemberSupportPage() {
  const [message, setMessage] = useState("");
  const [feedback, setFeedback] = useState("");
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFeedback(message.trim() ? "Support messaging is not connected yet. Your message was not sent." : "Enter a message first.");
  }
  return (
    <main className="member-page member-support-page">
      <PageHeader title="Support" backTo="/dashboard/help" action={<button className="member-chat-more" type="button" aria-label="More support options" onClick={() => setFeedback("This support chat is a design preview; messaging and uploads are not connected.")}><img src="/assets/icons/more.svg" alt="" /></button>} />
      <section className="member-chat" aria-label="Support conversation">
        <p className="member-chat-preview-note">Design sample conversation — not a real support record.</p>
        <div className="member-chat-messages">
          <article className="member-chat-message member-chat-message--sent"><p>Hello, I was charged twice for the course &quot;Professional Web Development Course&quot;. Can you help me with a refund?</p><time>8:12 AM</time></article>
          <article className="member-chat-message member-chat-message--received"><p>Hi! Thanks for reaching out. Let me check your payment details. One moment, please.</p></article>
          <article className="member-chat-message member-chat-message--received"><p>I see that two payments were made for the same course on March 24, 2025. I&apos;ve initiated a refund for the duplicate charge.</p><time>8:12 AM</time></article>
          <article className="member-chat-message member-chat-message--sent"><p>Great, thank you! Will I get a confirmation email?</p><time>8:12 AM</time></article>
        </div>
        <form className="member-chat-form" onSubmit={submit}>
          <button type="button" className="member-chat-attach" aria-label="Attach file" title="File uploads are not connected" disabled><img src="/assets/icons/file.svg" alt="" /></button>
          <input aria-label="Your message" placeholder="Write a reply" value={message} onChange={(event) => setMessage(event.target.value)} />
          <button className="member-chat-send" aria-label="Send message"><img src="/assets/icons/send.svg" alt="" /></button>
        </form>
        {feedback && <p className="member-form-error" role="status">{feedback}</p>}
      </section>
    </main>
  );
}
