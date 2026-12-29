import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { apiBase, fetchCsrf, fetchSession } from "./AccountPages";
import { AdminAlert } from "./AdminAlert";

type WalletSummary = {
  wallets: { main: { balancePaise: number }; withdraw: { balancePaise: number } };
  pendingBonusPaise: number;
  availableBonusPaise: number;
  bonusEntries: {
    id: string;
    type: string;
    amountPaise: number;
    status: "PENDING" | "AVAILABLE" | "WASHED_OUT" | "CANCELLED";
    availableAt: string | null;
    createdAt: string;
    package: { level: number; name: string };
  }[];
  recentEntries: {
    id: string;
    wallet: "MAIN" | "WITHDRAW";
    direction: "CREDIT" | "DEBIT";
    amountPaise: number;
    type: string;
    createdAt: string;
  }[];
  topUps: {
    id: string;
    amountPaise: number;
    utr: string;
    status: "PENDING" | "APPROVED" | "REJECTED";
    rejectionReason: string | null;
    createdAt: string;
  }[];
};

type ActivationTarget = {
  userId: string;
  fullName: string;
  currentLevel: number;
  status: "ACTIVE" | "INACTIVE";
  nextPackage: {
    level: number;
    name: string;
    pricePaise: number;
    refundFeePaise: number;
    gstRate: number;
  };
};

type AdminTopUp = {
  id: string;
  amountPaise: number;
  utr: string;
  status: "PENDING" | "APPROVED" | "REJECTED";
  reviewReason: string | null;
  rejectionReason: string | null;
  createdAt: string;
  user: { userId: string; fullName: string };
  screenshotUrl: string;
};

type CompanyPaymentQr = {
  id: number;
  payeeName: string;
  upiId: string;
  contentType: string;
  imageUrl: string;
  downloadName: string;
};

type CompanyPaymentQrRevision = CompanyPaymentQr & {
  createdAt: string;
  changedBy: { name: string; loginId: string };
};

type MemberRefundSummary = {
  eligibleOrder: {
    id: string;
    packagePricePaise: number;
    feePaise: number;
    amountPaise: number;
    activatedAt: string;
    refundEligibleUntil: string;
    requestAvailableAt: string | null;
    canRequest: boolean;
    declineCount: number;
    package: { level: number; name: string };
  } | null;
  openRefund: {
    id: string;
    amountPaise: number;
    feePaise: number;
    createdAt: string;
    order: { package: { name: string; level: number } };
  } | null;
  refunds: {
    id: string;
    amountPaise: number;
    feePaise: number;
    status: string;
    declineReason: string | null;
    declinedAt: string | null;
    resolvedAt: string | null;
    createdAt: string;
    payerNotifiedAt: string | null;
    order: {
      package: { name: string; level: number };
      payer: { userId: string; fullName: string } | null;
    };
    creditNote: {
      creditNoteNo: string;
      recipientName: string;
      invoiceNo: string | null;
      amountPaise: number;
      feePaise: number;
      gstRate: string;
      issuedAt: string;
    } | null;
  }[];
};

type AdminRefund = {
  id: string;
  amountPaise: number;
  feePaise: number;
  status: string;
  declineReason: string | null;
  declinedAt: string | null;
  resolvedAt: string | null;
  declineCount: number;
  createdAt: string;
  payerNotifiedAt: string | null;
  payerNotificationStatus: string;
  order: {
    id: string;
    refundEligibleUntil: string | null;
    package: { name: string; level: number };
    user: { userId: string; fullName: string };
    payer: { userId: string; fullName: string } | null;
  };
  creditNote: {
    creditNoteNo: string;
    recipientName: string;
    invoiceNo: string | null;
    amountPaise: number;
    gstRate: string;
    issuedAt: string;
  } | null;
};

async function responseError(response: Response) {
  const result: unknown = await response.json();
  if (
    typeof result === "object" &&
    result !== null &&
    "error" in result &&
    typeof result.error === "object" &&
    result.error !== null &&
    "message" in result.error &&
    typeof result.error.message === "string"
  ) {
    return result.error.message;
  }
  return "The request could not be completed.";
}

function ProtectedImage({
  imageUrl,
  alt,
  className = "company-qr-preview",
  onError,
}: {
  imageUrl: string;
  alt: string;
  className?: string;
  onError?: (message: string) => void;
}) {
  const [objectUrl, setObjectUrl] = useState("");
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let createdUrl = "";
    setFailed(false);
    void fetch(`${apiBase()}${imageUrl}`, { credentials: "include" })
      .then(async (response) => {
        if (!response.ok) throw new Error(await responseError(response));
        return response.blob();
      })
      .then((image) => {
        createdUrl = URL.createObjectURL(image);
        if (active) setObjectUrl(createdUrl);
        else URL.revokeObjectURL(createdUrl);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [imageUrl]);

  useEffect(() => {
    if (failed && onError) onError("Could not load this protected image.");
  }, [failed, onError]);

  if (objectUrl) return <img className={className} src={objectUrl} alt={alt} />;
  if (failed) {
    return onError ? null : <p role="alert">Could not load this protected image.</p>;
  }
  return <p role="status">Loading image preview…</p>;
}

function paiseFromRupees(value: string) {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value.trim())) return null;
  const [whole = "0", fraction = ""] = value.trim().split(".");
  const paise = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(paise) && paise > 0 ? paise : null;
}

function formatPaise(amount: number) {
  return `Rs. ${(amount / 100).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatWalletBalance(amountPaise: number) {
  return `₹ ${(amountPaise / 100).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

type WalletCardAction = {
  label: string;
  to?: string;
  onClick?: () => void;
};

function WalletBalanceCard({
  name,
  balancePaise,
  detailsHref,
  actions,
}: {
  name: string;
  balancePaise: number;
  detailsHref: string;
  actions: WalletCardAction[];
}) {
  return (
    <article className="member-wallet-balance-card">
      <span className="member-wallet-glow member-wallet-glow--top" aria-hidden="true" />
      <span className="member-wallet-glow member-wallet-glow--bottom" aria-hidden="true" />
      <div className="member-wallet-balance-card__content">
        <span className="member-wallet-badge">
          <span aria-hidden="true" />
          {name}
        </span>
        <h2>{formatWalletBalance(balancePaise)}</h2>
        <div className="member-wallet-balance-details">
          <h3>Available Balance</h3>
          <Link to={detailsHref}>View Details</Link>
        </div>
        <hr />
        <h3 className="member-wallet-actions-title">What you can do</h3>
        <ul className="member-wallet-actions-list">
          {actions.map((action) => (
            <li key={action.label}>
              {action.to ? (
                <Link to={action.to}>• {action.label}</Link>
              ) : (
                <button onClick={action.onClick} type="button">
                  • {action.label}
                </button>
              )}
            </li>
          ))}
        </ul>
      </div>
    </article>
  );
}

function WalletModal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <div className="wallet-modal-backdrop">
      <section
        aria-labelledby="wallet-modal-title"
        aria-modal="true"
        className="wallet-modal"
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose();
        }}
        role="dialog"
        tabIndex={-1}
      >
        <div className="wallet-modal__header">
          <h2 id="wallet-modal-title">{title}</h2>
          <button className="wallet-modal__close" onClick={onClose} type="button">
            Close
          </button>
        </div>
        {children}
      </section>
    </div>
  );
}

export function AdminDashboardPage() {
  const [data, setData] = useState<{
    members: { total: number; active: number; inactive: number };
    tiers: { tier1: number; tier2: number; tier3: number; tier4: number };
    money: {
      inwardPaise: number;
      paidWithdrawalPaise: number;
      pendingWithdrawalPaise: number;
      balancePaise: number;
      washoutPaise: number;
      mainBalancePaise: number;
      withdrawBalancePaise: number;
      refundsCreditedPaise: number;
      bonusFeeCollectedPaise: number;
      withdrawalDeductionPaise: number;
    };
  } | null>(null);
  const [report, setReport] = useState<{
    rows: Record<string, unknown>[];
    page: number;
    totalPages: number;
    total: number;
  } | null>(null);
  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    fetch(`${apiBase()}/admin/wallets/dashboard`, { credentials: "include" })
      .then(async (response) => {
        if (!response.ok) throw new Error(await responseError(response));
        setData(await response.json());
      })
      .catch((requestError: unknown) =>
        setError(requestError instanceof Error ? requestError.message : "Unable to load dashboard"),
      );
  }, []);

  async function loadIncomeReport(page = 1) {
    setError("");
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: "10" });
      if (appliedSearch) params.set("search", appliedSearch);
      const response = await fetch(`${apiBase()}/admin/reports/income?${params}`, {
        credentials: "include",
      });
      if (!response.ok) throw new Error(await responseError(response));
      setReport(await response.json());
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "Unable to load member report",
      );
    }
  }

  useEffect(() => {
    void loadIncomeReport(1);
  }, [appliedSearch]);

  function formatCount(value: number) {
    return value.toLocaleString("en-IN");
  }

  const memberMetrics = data
    ? [
        { label: "Total members", value: formatCount(data.members.total) },
        { label: "Active members", value: formatCount(data.members.active) },
        { label: "Inactive members", value: formatCount(data.members.inactive) },
      ]
    : [];
  const tierMetrics = data
    ? [
        { label: "Tier 1 members", value: formatCount(data.tiers.tier1) },
        { label: "Tier 2 members", value: formatCount(data.tiers.tier2) },
        { label: "Tier 3 members", value: formatCount(data.tiers.tier3) },
        { label: "Tier 4 members", value: formatCount(data.tiers.tier4) },
      ]
    : [];
  const moneyMetrics: { label: string; value: string; detail?: string }[] = data
    ? [
        { label: "Total inward", value: formatPaise(data.money.inwardPaise) },
        {
          label: "Total withdrawn",
          value: `Paid: ${formatPaise(data.money.paidWithdrawalPaise)}`,
          detail: `Pending: ${formatPaise(data.money.pendingWithdrawalPaise)}`,
        },
        { label: "Balance", value: formatPaise(data.money.balancePaise) },
        { label: "Total washout", value: formatPaise(data.money.washoutPaise) },
      ]
    : [];
  const walletMetrics: { label: string; value: string; detail?: string }[] = data
    ? [
        { label: "Main wallet balances", value: formatPaise(data.money.mainBalancePaise) },
        { label: "Withdraw wallet balances", value: formatPaise(data.money.withdrawBalancePaise) },
        { label: "Refunds credited", value: formatPaise(data.money.refundsCreditedPaise) },
        {
          label: "Total fees",
          value: `10% platform fee: ${formatPaise(data.money.bonusFeeCollectedPaise)}`,
          detail: `5% withdrawal deductions: ${formatPaise(data.money.withdrawalDeductionPaise)}`,
        },
      ]
    : [];

  return (
    <main className="admin-dashboard">
      <header className="admin-dashboard-heading">
        <div>
          <h1>Dashboard</h1>
          <p>Overview of members, wallets and platform activity.</p>
        </div>
      </header>
      <AdminAlert error={error} />
      {!data ? <p role="status">Loading dashboard…</p> : null}
      {data ? (
        <>
          <section className="admin-kpi-grid admin-kpi-grid--three" aria-label="Member totals">
            {memberMetrics.map((metric) => (
              <article className="admin-kpi-card" key={metric.label}>
                <span className="admin-kpi-label">{metric.label}</span>
                <strong className="admin-kpi-value">{metric.value}</strong>
              </article>
            ))}
          </section>
          <section className="admin-kpi-grid" aria-label="Matrix tier members">
            {tierMetrics.map((metric) => (
              <article className="admin-kpi-card" key={metric.label}>
                <span className="admin-kpi-label">{metric.label}</span>
                <strong className="admin-kpi-value">{metric.value}</strong>
              </article>
            ))}
          </section>
          <section className="admin-kpi-grid" aria-label="Income and withdrawals">
            {moneyMetrics.map((metric) => (
              <article
                className={`admin-kpi-card${metric.detail ? " admin-kpi-card--detailed" : ""}`}
                key={metric.label}
              >
                <span className="admin-kpi-label">{metric.label}</span>
                <strong className="admin-kpi-value">{metric.value}</strong>
                {metric.detail ? <span className="admin-kpi-detail">{metric.detail}</span> : null}
              </article>
            ))}
          </section>
          <section className="admin-kpi-grid" aria-label="Wallet balances and fees">
            {walletMetrics.map((metric) => (
              <article
                className={`admin-kpi-card${metric.detail ? " admin-kpi-card--detailed" : ""}`}
                key={metric.label}
              >
                <span className="admin-kpi-label">{metric.label}</span>
                <strong className="admin-kpi-value">{metric.value}</strong>
                {metric.detail ? <span className="admin-kpi-detail">{metric.detail}</span> : null}
              </article>
            ))}
          </section>
        </>
      ) : null}
      <section className="admin-dashboard-report">
        <header className="admin-dashboard-report-header">
          <div>
            <h2>Member income report</h2>
            <p>Income and wallet balances from the latest member records.</p>
          </div>
          <a
            className="button button--secondary"
            href={`${apiBase()}/admin/reports/export/income${appliedSearch ? `?search=${encodeURIComponent(appliedSearch)}` : ""}`}
            target="_blank"
            rel="noreferrer"
          >
            Download CSV
          </a>
        </header>
        <div className="admin-report-toolbar">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              setAppliedSearch(search.trim());
            }}
          >
            <input
              aria-label="Search member income"
              className="form-control"
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search name, member ID or mobile"
              value={search}
            />
            <button className="button button--secondary" type="submit">
              Search
            </button>
          </form>
          {report ? <span>{formatCount(report.total)} members</span> : null}
        </div>
        <div className="admin-table-wrap">
          <table className="admin-data-table admin-dashboard-table">
            <thead>
              <tr>
                {[
                  "S.No",
                  "Member",
                  "ID",
                  "Starter",
                  "Intern",
                  "Explorer",
                  "Mastery",
                  "Gross income",
                  "10% fee",
                  "Net income",
                  "Paid withdrawals",
                  "Transfers",
                  "Main balance",
                  "Withdraw balance",
                ].map((column) => (
                  <th key={column}>{column}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {report?.rows.map((row, index) => (
                <tr key={String(row.id ?? index)}>
                  <td>{String(row.serial ?? index + 1)}</td>
                  <td>{String(row.name ?? "")}</td>
                  <td>{String(row.userId ?? "")}</td>
                  {[
                    "starter",
                    "intern",
                    "explorer",
                    "mastery",
                    "grossIncomePaise",
                    "feePaise",
                    "netIncomePaise",
                    "paidWithdrawalsPaise",
                    "transfersPaise",
                    "mainBalancePaise",
                    "withdrawBalancePaise",
                  ].map((key) => (
                    <td key={key}>{formatPaise(Number(row[key] ?? 0))}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {report?.rows.length === 0 ? <p role="status">No members match this search.</p> : null}
        {report ? (
          <div className="admin-table-pagination">
            <button
              className="button button--secondary"
              disabled={report.page <= 1}
              onClick={() => void loadIncomeReport(report.page - 1)}
              type="button"
            >
              Previous
            </button>
            <span>
              Page {report.page} of {Math.max(1, report.totalPages)}
            </span>
            <button
              className="button button--secondary"
              disabled={report.page >= report.totalPages}
              onClick={() => void loadIncomeReport(report.page + 1)}
              type="button"
            >
              Next
            </button>
          </div>
        ) : !error ? (
          <p role="status">Loading member report…</p>
        ) : null}
      </section>
    </main>
  );
}

export function AdminActivationPage() {
  const [targetUserId, setTargetUserId] = useState("");
  const [target, setTarget] = useState<ActivationTarget | null>(null);
  const [reference, setReference] = useState("");
  const [remarks, setRemarks] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  async function lookup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    try {
      const response = await fetch(
        `${apiBase()}/admin/wallets/activation-target/${encodeURIComponent(targetUserId.trim())}`,
        { credentials: "include" },
      );
      if (!response.ok) throw new Error(await responseError(response));
      setTarget((await response.json()) as ActivationTarget);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Lookup failed");
    }
  }
  async function activate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    try {
      await sendWalletRequest("/admin/wallets/activations", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": idempotencyKey() },
        body: JSON.stringify({
          recipientUserId: targetUserId.trim(),
          paymentReference: reference.trim(),
          remarks: remarks.trim(),
          password: password,
        }),
      });
      setMessage("Payment received and member activation completed.");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Activation failed");
    }
  }
  return (
    <main className="account-page section-shell content-page">
      <section className="account-card content-card">
        <p className="eyebrow">Admin</p>
        <h1>Member activation</h1>
        <AdminAlert error={error} success={message} />
        <form className="content-upload-form" onSubmit={lookup}>
          <label className="form-field">
            <span>User ID</span>
            <input
              className="form-control"
              value={targetUserId}
              maxLength={9}
              onChange={(event) => setTargetUserId(event.target.value)}
              required
            />
          </label>
          <button className="button button--secondary" type="submit">
            Look up member
          </button>
        </form>
        {target ? (
          <form className="content-upload-form" onSubmit={activate}>
            <p>
              {target.fullName} · Status lookup · Next {target.nextPackage.name} ·{" "}
              {formatPaise(target.nextPackage.pricePaise)}
            </p>
            <label className="form-field">
              <span>Payment reference</span>
              <input
                className="form-control"
                value={reference}
                minLength={12}
                maxLength={22}
                onChange={(event) => setReference(event.target.value)}
                required
              />
            </label>
            <label className="form-field">
              <span>Remarks</span>
              <textarea
                className="form-control"
                value={remarks}
                maxLength={500}
                onChange={(event) => setRemarks(event.target.value)}
                required
              />
            </label>
            <label className="form-field">
              <span>Admin password</span>
              <input
                className="form-control"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
              />
            </label>
            <button className="button button--primary" type="submit">
              Record received payment and activate
            </button>
          </form>
        ) : null}
      </section>
    </main>
  );
}

export function AdminWithdrawalsPage() {
  const [rows, setRows] = useState<Array<Record<string, unknown>>>([]);
  const [error, setError] = useState("");
  async function load() {
    const response = await fetch(`${apiBase()}/admin/wallets/withdrawals`, {
      credentials: "include",
    });
    if (!response.ok) throw new Error(await responseError(response));
    setRows((await response.json()) as Array<Record<string, unknown>>);
  }
  useEffect(() => {
    void load().catch((requestError) =>
      setError(requestError instanceof Error ? requestError.message : "Unable to load withdrawals"),
    );
  }, []);
  async function resolve(id: string, decision: "accept" | "decline") {
    try {
      await sendWalletRequest(`/admin/wallets/withdrawals/${encodeURIComponent(id)}/${decision}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          decision === "decline"
            ? { remarks: "Declined after admin review" }
            : { paymentMode: "Bank" },
        ),
      });
      await load();
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "Unable to process withdrawal",
      );
    }
  }
  return (
    <main className="account-page section-shell content-page">
      <section className="account-card content-card">
        <p className="eyebrow">Admin</p>
        <h1>Withdraw history</h1>
        <AdminAlert error={error} />
        {rows.map((row) => (
          <article className="member-package-card" key={String(row.id)}>
            <p>
              {String(row.status)} · {formatPaise(Number(row.amountPaise))} · deduction{" "}
              {formatPaise(Number(row.deductionPaise))}
            </p>
            {row.status === "requested" ? (
              <div className="content-actions">
                <button
                  className="button button--primary"
                  type="button"
                  onClick={() => void resolve(String(row.id), "accept")}
                >
                  Accept paid
                </button>
                <button
                  className="button button--secondary"
                  type="button"
                  onClick={() => void resolve(String(row.id), "decline")}
                >
                  Decline
                </button>
              </div>
            ) : null}
          </article>
        ))}
        {rows.length === 0 ? <p>No withdrawal requests.</p> : null}
      </section>
    </main>
  );
}

async function sendWalletRequest(path: string, options: RequestInit = {}) {
  const csrfToken = await fetchCsrf();
  const response = await fetch(`${apiBase()}${path}`, {
    ...options,
    credentials: "include",
    headers: {
      ...options.headers,
      "X-CSRF-Token": csrfToken,
    },
  });
  if (!response.ok) throw new Error(await responseError(response));
  return response;
}

function idempotencyKey() {
  return globalThis.crypto.randomUUID();
}

type MemberWalletView = "home" | "main-ledger" | "add-funds" | "activation" | "withdraw-ledger";

export function MemberWalletPage({ view = "home" }: { view?: MemberWalletView }) {
  const [summary, setSummary] = useState<WalletSummary | null>(null);
  const [refundSummary, setRefundSummary] = useState<MemberRefundSummary | null>(null);
  const [sessionId, setSessionId] = useState("");
  const [amount, setAmount] = useState("");
  const [utr, setUtr] = useState("");
  const [screenshot, setScreenshot] = useState<File | null>(null);
  const [companyQr, setCompanyQr] = useState<(CompanyPaymentQr & { objectUrl: string }) | null>(
    null,
  );
  const [transferAmount, setTransferAmount] = useState("");
  const [withdrawAmount, setWithdrawAmount] = useState("");
  const [targetUserId, setTargetUserId] = useState("");
  const [target, setTarget] = useState<ActivationTarget | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [showRefundConfirmation, setShowRefundConfirmation] = useState(false);
  const [showSelfUpgradeConfirmation, setShowSelfUpgradeConfirmation] = useState(false);
  const [showWithdrawModal, setShowWithdrawModal] = useState(false);
  const [showTransferModal, setShowTransferModal] = useState(false);
  const [selfUpgradeTarget, setSelfUpgradeTarget] = useState<ActivationTarget | null>(null);
  const [selfUpgradeError, setSelfUpgradeError] = useState("");
  const navigate = useNavigate();
  const operationKeys = useRef(new Map<string, { fingerprint: string; key: string }>());
  const companyQrObjectUrl = useRef<string | null>(null);

  function getOperationKey(operation: string, fingerprint: string) {
    const previous = operationKeys.current.get(operation);
    if (previous?.fingerprint === fingerprint) return previous.key;
    const key = idempotencyKey();
    operationKeys.current.set(operation, { fingerprint, key });
    return key;
  }

  function clearOperationKey(operation: string) {
    operationKeys.current.delete(operation);
  }

  async function loadSummary() {
    const response = await fetch(`${apiBase()}/wallets`, { credentials: "include" });
    if (!response.ok) throw new Error(await responseError(response));
    setSummary((await response.json()) as WalletSummary);
  }

  async function loadRefundSummary() {
    const response = await fetch(`${apiBase()}/refunds`, { credentials: "include" });
    if (!response.ok) throw new Error(await responseError(response));
    setRefundSummary((await response.json()) as MemberRefundSummary);
  }

  async function loadCompanyQr() {
    const response = await fetch(`${apiBase()}/wallets/company-qr`, { credentials: "include" });
    if (!response.ok) throw new Error(await responseError(response));
    const qr = (await response.json()) as CompanyPaymentQr | null;
    if (!qr) {
      if (companyQrObjectUrl.current) URL.revokeObjectURL(companyQrObjectUrl.current);
      companyQrObjectUrl.current = null;
      setCompanyQr(null);
      return;
    }
    const imageResponse = await fetch(`${apiBase()}${qr.imageUrl}`, { credentials: "include" });
    if (!imageResponse.ok) throw new Error(await responseError(imageResponse));
    const objectUrl = URL.createObjectURL(await imageResponse.blob());
    if (companyQrObjectUrl.current) URL.revokeObjectURL(companyQrObjectUrl.current);
    companyQrObjectUrl.current = objectUrl;
    setCompanyQr({ ...qr, objectUrl });
  }

  useEffect(() => {
    let active = true;
    void fetchSession()
      .then(async (session) => {
        if (!active) return;
        if (!session) {
          navigate("/login", { replace: true });
          return;
        }
        if (session.role !== "member") {
          navigate("/admin", { replace: true });
          return;
        }
        setSessionId(session.loginId);
        setTargetUserId(session.loginId);
        await Promise.all([loadSummary(), loadCompanyQr(), loadRefundSummary()]);
      })
      .catch((requestError: unknown) => {
        if (active)
          setError(requestError instanceof Error ? requestError.message : "Unable to load wallet");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      if (companyQrObjectUrl.current) URL.revokeObjectURL(companyQrObjectUrl.current);
    };
  }, [navigate]);

  async function perform(action: () => Promise<void>, successMessage: string) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await action();
      setMessage(successMessage);
      await loadSummary();
      return true;
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "The request failed");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function submitTopUp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const amountPaise = paiseFromRupees(amount);
    if (!companyQr) {
      setError("Payments are temporarily unavailable.");
      return;
    }
    if (!/^[A-Za-z0-9]{12,22}$/.test(utr)) {
      setError("Payment reference must contain 12 to 22 letters or digits.");
      return;
    }
    if (!amountPaise || !screenshot) {
      setError("Enter a valid amount and attach your payment screenshot.");
      return;
    }
    await perform(async () => {
      const body = new FormData();
      body.set("amountPaise", String(amountPaise));
      body.set("utr", utr);
      body.set("screenshot", screenshot);
      await sendWalletRequest("/wallets/qr-top-ups", { method: "POST", body });
      setUtr("");
      setScreenshot(null);
    }, "Top-up submitted for admin verification. The Main wallet is credited after approval.");
  }

  async function transfer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const amountPaise = paiseFromRupees(transferAmount);
    if (!amountPaise) return setError("Enter a valid transfer amount.");
    const key = getOperationKey("transfer", String(amountPaise));
    const succeeded = await perform(async () => {
      await sendWalletRequest("/wallets/transfers/withdraw-to-main", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": key },
        body: JSON.stringify({ amountPaise }),
      });
    }, "Funds transferred to your Main wallet.");
    if (succeeded) {
      setTransferAmount("");
      clearOperationKey("transfer");
      setShowTransferModal(false);
    }
  }

  async function withdraw(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const amountPaise = paiseFromRupees(withdrawAmount);
    if (!amountPaise) return setError("Enter a valid withdrawal amount.");
    const key = getOperationKey("withdrawal", String(amountPaise));
    const succeeded = await perform(async () => {
      await sendWalletRequest("/wallets/withdrawal-requests", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": key },
        body: JSON.stringify({ amountPaise }),
      });
    }, "Withdrawal request submitted. The requested funds are reserved.");
    if (succeeded) {
      setWithdrawAmount("");
      clearOperationKey("withdrawal");
      setShowWithdrawModal(false);
    }
  }

  async function fetchActivationTarget(userId: string) {
    const response = await fetch(
      `${apiBase()}/wallets/activation-target/${encodeURIComponent(userId.trim())}`,
      { credentials: "include" },
    );
    if (!response.ok) throw new Error(await responseError(response));
    return (await response.json()) as ActivationTarget;
  }

  async function lookupTarget(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    setTarget(null);
    try {
      setTarget(await fetchActivationTarget(targetUserId));
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Member lookup failed");
    } finally {
      setBusy(false);
    }
  }

  async function openSelfUpgrade() {
    if (!sessionId) return;
    setBusy(true);
    setError("");
    setSelfUpgradeError("");
    try {
      setSelfUpgradeTarget(await fetchActivationTarget(sessionId));
      setShowSelfUpgradeConfirmation(true);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Package lookup failed");
    } finally {
      setBusy(false);
    }
  }

  async function activate(activationTarget: ActivationTarget | null = target) {
    if (!activationTarget) return false;
    if (!summary || summary.wallets.main.balancePaise < activationTarget.nextPackage.pricePaise) {
      const insufficientBalance = "No sufficient balance available!";
      setError(insufficientBalance);
      setSelfUpgradeError(insufficientBalance);
      return false;
    }
    const key = getOperationKey(
      "activation",
      `${activationTarget.userId}:${activationTarget.nextPackage.level}`,
    );
    const succeeded = await perform(async () => {
      await sendWalletRequest("/wallets/activations", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": key },
        body: JSON.stringify({ recipientUserId: activationTarget.userId }),
      });
    }, "Package activated.");
    if (succeeded) {
      setTarget(null);
      setSelfUpgradeTarget(null);
      setTargetUserId(sessionId);
      clearOperationKey("activation");
      setSelfUpgradeError("");
    }
    return succeeded;
  }

  async function confirmSelfUpgrade() {
    if (!selfUpgradeTarget) return;
    setSelfUpgradeError("");
    const succeeded = await activate(selfUpgradeTarget);
    if (succeeded) setShowSelfUpgradeConfirmation(false);
  }

  async function requestRefund() {
    const order = refundSummary?.eligibleOrder;
    if (!order) return;
    const key = getOperationKey("refund", `${order.id}:${order.declineCount}`);
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await sendWalletRequest(`/refunds/${encodeURIComponent(order.id)}`, {
        method: "POST",
        headers: { "Idempotency-Key": key },
      });
      await response.json();
      setShowRefundConfirmation(false);
      clearOperationKey("refund");
      setMessage(
        "Refund request submitted. Your account stays active while it is pending; package access and upgrades are paused until the admin decides.",
      );
      await Promise.all([loadSummary(), loadRefundSummary()]);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Refund request failed");
    } finally {
      setBusy(false);
    }
  }

  const pageTitle = {
    home: "Wallet",
    "main-ledger": "Main wallet ledger",
    "add-funds": "Add funds",
    activation: "Team member activation",
    "withdraw-ledger": "Withdraw wallet ledger",
  }[view];

  return (
    <main className="member-page member-wallet-page">
      <header className="member-page-header">
        <Link
          to={view === "home" ? "/dashboard" : "/dashboard/wallet"}
          aria-label="Go back"
          className="member-back-button"
        >
          <img src="/assets/icons/arrow-left.svg" alt="" />
        </Link>
        <h1>{pageTitle}</h1>
        <span className="member-header-spacer" aria-hidden="true" />
      </header>
      {loading ? (
        <p className="member-wallet-notice" role="status">
          Loading wallets…
        </p>
      ) : null}
      {error ? (
        <p className="member-wallet-notice member-wallet-notice--error" role="alert">
          {error}
        </p>
      ) : null}
      {message ? (
        <p className="member-wallet-notice" role="status">
          {message}
        </p>
      ) : null}
      {summary ? (
        <>
          {view === "home" ? (
            <div className="member-wallet-balance-list">
              <WalletBalanceCard
                name="Main Wallet"
                balancePaise={summary.wallets.main.balancePaise}
                detailsHref="/dashboard/wallet/main-ledger"
                actions={[
                  { label: "Add Funds", to: "/dashboard/wallet/add-funds" },
                  { label: "Self Upgrade", onClick: () => void openSelfUpgrade() },
                  {
                    label: "Team Member Activation & Upgrade",
                    to: "/dashboard/wallet/activate-member",
                  },
                ]}
              />
              <WalletBalanceCard
                name="Withdraw Wallet"
                balancePaise={summary.wallets.withdraw.balancePaise}
                detailsHref="/dashboard/wallet/withdraw-ledger"
                actions={[
                  {
                    label: "Request Withdrawal",
                    onClick: () => setShowWithdrawModal(true),
                  },
                  {
                    label: "Transfer To Main Wallet",
                    onClick: () => setShowTransferModal(true),
                  },
                ]}
              />
            </div>
          ) : null}

          {view === "home" ? (
            <section className="wallet-section" id="package-refunds">
              <h2>Package refunds</h2>
              {refundSummary?.openRefund?.order.package.level === 1 ? (
                <article className="member-package-card">
                  <p className="eyebrow">Admin review pending</p>
                  <h3>
                    {refundSummary.openRefund.order.package.name} ·{" "}
                    {formatPaise(refundSummary.openRefund.amountPaise)} after fee
                  </h3>
                  <p>
                    Your account remains active. This package's downloads and playback and any
                    upgrade are paused until the admin accepts or declines. Bonuses are held, and
                    only this Starter placement waits; other eligible placements continue.
                  </p>
                  <p>
                    If accepted, {formatPaise(refundSummary.openRefund.amountPaise)} will be
                    credited to your Withdraw wallet;{" "}
                    {formatPaise(refundSummary.openRefund.feePaise)} is the separately recorded fee.
                    This is not a cash or gateway refund.
                  </p>
                </article>
              ) : null}
              {refundSummary?.eligibleOrder ? (
                <article className="member-package-card">
                  <p className="eyebrow">
                    {refundSummary.eligibleOrder.package.name} · Level{" "}
                    {refundSummary.eligibleOrder.package.level}
                  </p>
                  <h3>{formatPaise(refundSummary.eligibleOrder.amountPaise)} to Withdraw</h3>
                  <p>
                    Package price: {formatPaise(refundSummary.eligibleOrder.packagePricePaise)} ·
                    Refund fee: {formatPaise(refundSummary.eligibleOrder.feePaise)}
                  </p>
                  <p>
                    Requests are available until{" "}
                    {new Date(refundSummary.eligibleOrder.refundEligibleUntil).toLocaleString(
                      "en-IN",
                      { timeZone: "Asia/Kolkata" },
                    )}
                    , before any eBook download or video start from this Starter package.
                  </p>
                  <p>
                    Only you, as the activated member, may request. The admin may accept or decline
                    with a reason. While pending, your account stays active, but package access,
                    upgrades, related bonuses, and this placement are held. Acceptance returns you
                    to inactive status, removes access, cancels related pending bonuses and credits
                    Rs. 500 to Withdraw; the payer is notified. A released sponsor bonus qualified
                    only through this package blocks the request, including funds already withdrawn,
                    reserved, or transferred. Pending bonuses are held while your request is open
                    and cancelled if accepted. Washed-out and cancelled bonuses do not block.
                  </p>
                  {refundSummary.eligibleOrder.declineCount >= 3 ? (
                    <p>
                      This activation has already had three declines. A fourth request can only be
                      accepted.
                    </p>
                  ) : null}
                  {!refundSummary.eligibleOrder.canRequest &&
                  refundSummary.eligibleOrder.requestAvailableAt ? (
                    <p>
                      You can request again after{" "}
                      {new Date(refundSummary.eligibleOrder.requestAvailableAt).toLocaleString(
                        "en-IN",
                        { timeZone: "Asia/Kolkata" },
                      )}
                      .
                    </p>
                  ) : null}
                  <button
                    className="button button--secondary"
                    disabled={busy || !refundSummary.eligibleOrder.canRequest}
                    onClick={() => setShowRefundConfirmation(true)}
                    type="button"
                  >
                    Request package refund
                  </button>
                </article>
              ) : (
                <p>No Starter package is currently eligible for a refund.</p>
              )}
              {showRefundConfirmation && refundSummary?.eligibleOrder ? (
                <article
                  aria-labelledby="refund-confirmation-title"
                  aria-modal="true"
                  className="member-package-card wallet-confirm"
                  role="alertdialog"
                >
                  <h3 id="refund-confirmation-title">Confirm package refund</h3>
                  <p>
                    This submits a request for admin review; it does not immediately refund you. If
                    accepted, {formatPaise(refundSummary.eligibleOrder.amountPaise)} will be
                    credited to your Withdraw wallet after the{" "}
                    {formatPaise(refundSummary.eligibleOrder.feePaise)} fee is deducted. It is not a
                    cash or gateway refund.
                  </p>
                  <p>
                    Your account remains active while pending. This package's access and upgrades
                    will be paused. The payer will be notified after the admin's decision.
                  </p>
                  <button
                    className="button button--primary"
                    disabled={busy}
                    onClick={() => void requestRefund()}
                    type="button"
                  >
                    {busy ? "Submitting…" : "Submit refund request"}
                  </button>
                  <button
                    className="button button--ghost"
                    disabled={busy}
                    onClick={() => setShowRefundConfirmation(false)}
                    type="button"
                  >
                    Cancel
                  </button>
                </article>
              ) : null}
              <ul className="wallet-ledger">
                {(refundSummary?.refunds ?? []).map((refund) => (
                  <li key={refund.id}>
                    <span>
                      {refund.order.package.name} · {refund.status} ·{" "}
                      {new Date(refund.createdAt).toLocaleString("en-IN", {
                        timeZone: "Asia/Kolkata",
                      })}
                      {refund.creditNote && refund.order.package.level === 1
                        ? ` · Credit note ${refund.creditNote.creditNoteNo} · ${refund.creditNote.gstRate}% GST`
                        : ""}
                      {refund.declineReason ? ` · Reason: ${refund.declineReason}` : ""}
                    </span>
                    <strong>
                      {formatPaise(refund.amountPaise)}
                      {refund.order.package.level === 1
                        ? ` · fee ${formatPaise(refund.feePaise)}`
                        : ""}
                    </strong>
                  </li>
                ))}
                {refundSummary?.refunds.length === 0 ? <li>No package refunds yet.</li> : null}
              </ul>
            </section>
          ) : null}

          {view === "add-funds" ? (
            <section className="wallet-section" id="add-money">
              <h2>Add money</h2>
              <p>
                Scan the company QR, confirm the payee name before paying, then submit the UTR and
                screenshot.
              </p>
              <form className="content-upload-form" onSubmit={submitTopUp}>
                <label className="form-field">
                  <span className="form-field__label">Amount (Rs.)</span>
                  <input
                    className="form-control"
                    inputMode="decimal"
                    onChange={(event) => setAmount(event.target.value)}
                    required
                    value={amount}
                  />
                </label>
                {companyQr ? (
                  <div className="wallet-qr">
                    <img alt="Company Add money QR code" src={companyQr.objectUrl} />
                    <p>
                      <strong>Payee name:</strong> {companyQr.payeeName}
                    </p>
                    <p>
                      <strong>UPI ID:</strong> {companyQr.upiId}
                    </p>
                    <p className="wallet-payee-warning">
                      Check that the payee name matches before you pay.
                    </p>
                    <a
                      className="button button--secondary"
                      download={companyQr.downloadName}
                      href={companyQr.objectUrl}
                    >
                      Download QR
                    </a>
                  </div>
                ) : (
                  <p className="content-message" role="status">
                    Payments are temporarily unavailable.
                  </p>
                )}
                <label className="form-field">
                  <span className="form-field__label">UTR / transaction reference</span>
                  <input
                    className="form-control"
                    autoComplete="off"
                    inputMode="numeric"
                    maxLength={22}
                    minLength={12}
                    onChange={(event) => setUtr(event.target.value)}
                    pattern="[A-Za-z0-9]{12,22}"
                    required
                    title="Enter 12 to 22 letters or digits."
                    value={utr}
                  />
                </label>
                <label className="form-field">
                  <span className="form-field__label">
                    Payment screenshot (PNG, JPEG, or WebP; up to 10 MB)
                  </span>
                  <input
                    accept="image/png,image/jpeg,image/webp"
                    className="form-control"
                    onChange={(event) => setScreenshot(event.target.files?.[0] ?? null)}
                    required
                    type="file"
                  />
                </label>
                <button
                  className="button button--primary"
                  disabled={busy || !companyQr}
                  type="submit"
                >
                  Submit Add money request
                </button>
              </form>
            </section>
          ) : null}

          {view === "activation" ? (
            <section className="wallet-section" id="package-activation">
              <h2>Activate a package</h2>
              <p>
                Look up a member by User ID to see their activation status and next package. Payment
                comes from your Main wallet.
              </p>
              <form className="content-upload-form" onSubmit={lookupTarget}>
                <label className="form-field">
                  <span className="form-field__label">Recipient User ID</span>
                  <input
                    className="form-control"
                    maxLength={9}
                    onChange={(event) => setTargetUserId(event.target.value)}
                    required
                    value={targetUserId}
                  />
                </label>
                <button className="button button--secondary" disabled={busy} type="submit">
                  Show next package
                </button>
              </form>
              {target ? (
                <article className="member-package-card wallet-confirm">
                  <p>
                    {target.fullName} · {target.userId}
                  </p>
                  <p>
                    Current status: {target.status === "ACTIVE" ? "Active" : "Inactive"} · Current
                    level: {target.currentLevel}
                  </p>
                  <h3>
                    {target.nextPackage.name} (Level {target.nextPackage.level})
                  </h3>
                  <p>
                    {formatPaise(target.nextPackage.pricePaise)} including{" "}
                    {target.nextPackage.gstRate}% GST
                  </p>
                  <p>
                    Your Main wallet balance:{" "}
                    {formatWalletBalance(summary.wallets.main.balancePaise)}
                  </p>
                  {summary.wallets.main.balancePaise < target.nextPackage.pricePaise ? (
                    <p className="member-wallet-notice member-wallet-notice--error" role="alert">
                      No sufficient balance available!
                    </p>
                  ) : null}
                  {target.nextPackage.level === 1 ? (
                    <p>
                      Only the activated member may request a Starter refund within 24 hours and
                      before accessing its content. The admin decides with a reason. After a
                      decline, another request is available after two hours; the deadline extends
                      when needed. There can be at most three declines. If accepted, Rs. 99 is
                      deducted and Rs. 500 is credited to the activated member's Withdraw wallet. A
                      released sponsor bonus qualified only through this package blocks the request.
                    </p>
                  ) : (
                    <p>
                      {target.nextPackage.name} is not refundable. Eligible bonuses from this
                      activation, including the Rs. 250 Starter bonus, are released immediately.
                    </p>
                  )}
                  <button
                    className="button button--primary"
                    disabled={
                      busy || summary.wallets.main.balancePaise < target.nextPackage.pricePaise
                    }
                    onClick={() => void activate(target)}
                    type="button"
                  >
                    Proceed from Main wallet
                  </button>
                </article>
              ) : null}
            </section>
          ) : null}

          {view === "home" ? (
            <section className="wallet-section">
              <h2>Add money requests</h2>
              <ul className="wallet-ledger">
                {summary.topUps.map((topUp) => (
                  <li key={topUp.id}>
                    <span>
                      {formatPaise(topUp.amountPaise)} · UTR {topUp.utr}
                    </span>
                    <strong>
                      {topUp.status}
                      {topUp.rejectionReason ? ` — ${topUp.rejectionReason}` : ""}
                    </strong>
                  </li>
                ))}
                {summary.topUps.length === 0 ? <li>No top-up requests yet.</li> : null}
              </ul>
            </section>
          ) : null}

          {view === "home" ? (
            <section className="wallet-section">
              <h2>Referral bonus history</h2>
              <ul className="wallet-ledger">
                {summary.bonusEntries.map((entry) => (
                  <li key={entry.id}>
                    <span>
                      {entry.package.name} · {entry.type} ·{" "}
                      {new Date(entry.createdAt).toLocaleString("en-IN", {
                        timeZone: "Asia/Kolkata",
                      })}
                      {entry.status === "PENDING" && entry.availableAt
                        ? ` · available after ${new Date(entry.availableAt).toLocaleString(
                            "en-IN",
                            { timeZone: "Asia/Kolkata" },
                          )}`
                        : ""}
                    </span>
                    <strong>
                      {entry.status.replace("_", " ")} · {formatPaise(entry.amountPaise)}
                    </strong>
                  </li>
                ))}
                {summary.bonusEntries.length === 0 ? <li>No referral bonuses yet.</li> : null}
              </ul>
            </section>
          ) : null}

          {view === "main-ledger" ? (
            <section className="wallet-section" id="main-wallet-details">
              <h2>Main wallet ledger</h2>
              <p>Showing the latest wallet transactions.</p>
              <ul className="wallet-ledger">
                {summary.recentEntries
                  .filter((entry) => entry.wallet === "MAIN")
                  .map((entry) => (
                    <li key={entry.id}>
                      <span>
                        {entry.type} ·{" "}
                        {new Date(entry.createdAt).toLocaleString("en-IN", {
                          timeZone: "Asia/Kolkata",
                        })}
                      </span>
                      <strong>
                        {entry.direction === "CREDIT" ? "+" : "−"}
                        {formatPaise(entry.amountPaise)}
                      </strong>
                    </li>
                  ))}
                {summary.recentEntries.every((entry) => entry.wallet !== "MAIN") ? (
                  <li>No Main wallet transactions yet.</li>
                ) : null}
              </ul>
            </section>
          ) : null}

          {view === "withdraw-ledger" ? (
            <section className="wallet-section" id="withdraw-wallet-details">
              <h2>Withdraw wallet ledger</h2>
              <p>Showing the latest wallet transactions.</p>
              <ul className="wallet-ledger">
                {summary.recentEntries
                  .filter((entry) => entry.wallet === "WITHDRAW")
                  .map((entry) => (
                    <li key={entry.id}>
                      <span>
                        {entry.type} ·{" "}
                        {new Date(entry.createdAt).toLocaleString("en-IN", {
                          timeZone: "Asia/Kolkata",
                        })}
                      </span>
                      <strong>
                        {entry.direction === "CREDIT" ? "+" : "−"}
                        {formatPaise(entry.amountPaise)}
                      </strong>
                    </li>
                  ))}
                {summary.recentEntries.every((entry) => entry.wallet !== "WITHDRAW") ? (
                  <li>No Withdraw wallet transactions yet.</li>
                ) : null}
              </ul>
            </section>
          ) : null}

          {showSelfUpgradeConfirmation && selfUpgradeTarget ? (
            <WalletModal
              onClose={() => {
                setShowSelfUpgradeConfirmation(false);
                setSelfUpgradeError("");
              }}
              title="Confirm package upgrade"
            >
              <p>Did you need to upgrade to {selfUpgradeTarget.nextPackage.name}?</p>
              <p>
                Price: {formatPaise(selfUpgradeTarget.nextPackage.pricePaise)} · Main wallet
                balance: {formatWalletBalance(summary.wallets.main.balancePaise)}
              </p>
              {selfUpgradeError ||
              summary.wallets.main.balancePaise < selfUpgradeTarget.nextPackage.pricePaise ? (
                <p className="member-wallet-notice member-wallet-notice--error" role="alert">
                  {selfUpgradeError || "No sufficient balance available!"}
                </p>
              ) : null}
              <div className="wallet-modal__actions">
                <button
                  className="button button--primary"
                  disabled={
                    busy ||
                    summary.wallets.main.balancePaise < selfUpgradeTarget.nextPackage.pricePaise
                  }
                  onClick={() => void confirmSelfUpgrade()}
                  type="button"
                >
                  {busy ? "Processing…" : "OK"}
                </button>
                <button
                  className="button button--ghost"
                  disabled={busy}
                  onClick={() => setShowSelfUpgradeConfirmation(false)}
                  type="button"
                >
                  Cancel
                </button>
              </div>
            </WalletModal>
          ) : null}

          {showWithdrawModal ? (
            <WalletModal onClose={() => setShowWithdrawModal(false)} title="Request withdrawal">
              <p>
                Minimum Rs. 500, in Rs. 500 increments. Funds are reserved when the request is
                submitted; saved bank or UPI details are required.
              </p>
              <form className="wallet-modal__form" onSubmit={withdraw}>
                <label className="form-field">
                  <span className="form-field__label">Amount (Rs.)</span>
                  <input
                    className="form-control"
                    inputMode="numeric"
                    min="500"
                    onChange={(event) => setWithdrawAmount(event.target.value)}
                    required
                    step="500"
                    type="number"
                    value={withdrawAmount}
                  />
                </label>
                <button className="button button--primary" disabled={busy} type="submit">
                  {busy ? "Submitting…" : "Request withdrawal"}
                </button>
              </form>
            </WalletModal>
          ) : null}

          {showTransferModal ? (
            <WalletModal
              onClose={() => setShowTransferModal(false)}
              title="Transfer to Main wallet"
            >
              <p>Minimum Rs. 500, in Rs. 500 increments. No deduction applies.</p>
              <form className="wallet-modal__form" onSubmit={transfer}>
                <label className="form-field">
                  <span className="form-field__label">Amount (Rs.)</span>
                  <input
                    className="form-control"
                    inputMode="numeric"
                    min="500"
                    onChange={(event) => setTransferAmount(event.target.value)}
                    required
                    step="500"
                    type="number"
                    value={transferAmount}
                  />
                </label>
                <button className="button button--primary" disabled={busy} type="submit">
                  {busy ? "Transferring…" : "Transfer"}
                </button>
              </form>
            </WalletModal>
          ) : null}
        </>
      ) : null}
    </main>
  );
}

export function AdminQrTopUpsPage() {
  const [topUps, setTopUps] = useState<AdminTopUp[]>([]);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState("");
  const navigate = useNavigate();

  async function loadTopUps() {
    const response = await fetch(`${apiBase()}/admin/wallets`, { credentials: "include" });
    if (!response.ok) throw new Error(await responseError(response));
    setTopUps((await response.json()) as AdminTopUp[]);
  }

  useEffect(() => {
    let active = true;
    void fetchSession()
      .then(async (session) => {
        if (!active) return;
        if (!session) {
          navigate("/login", { replace: true });
          return;
        }
        if (session.role !== "admin") {
          navigate("/dashboard", { replace: true });
          return;
        }
        await loadTopUps();
      })
      .catch((requestError: unknown) => {
        if (active)
          setError(
            requestError instanceof Error ? requestError.message : "Unable to load requests",
          );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [navigate]);

  async function decide(id: string, decision: "approve" | "reject") {
    setBusyId(id);
    setError("");
    setMessage("");
    try {
      await sendWalletRequest(`/admin/wallets/qr-top-ups/${encodeURIComponent(id)}/${decision}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: reasons[id] ?? "" }),
      });
      await loadTopUps();
      setMessage(decision === "approve" ? "Top-up approved and credited." : "Top-up rejected.");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Review failed");
    } finally {
      setBusyId("");
    }
  }

  return (
    <main className="account-page section-shell content-page">
      <section className="account-card content-card">
        <p className="eyebrow">Admin</p>
        <h1>Add money review</h1>
        <p>
          Check each submitted UTR and private screenshot against the bank statement before
          approving.
        </p>
        {loading ? <p role="status">Loading top-up requests…</p> : null}
        <AdminAlert error={error} success={message} />
        <div className="wallet-admin-list">
          {topUps.map((topUp) => (
            <article className="member-package-card" key={topUp.id}>
              <div className="content-row">
                <div>
                  <p className="eyebrow">
                    {topUp.user.fullName} · {topUp.user.userId}
                  </p>
                  <h2>
                    {formatPaise(topUp.amountPaise)} · UTR {topUp.utr}
                  </h2>
                </div>
                <span className="package-status">{topUp.status}</span>
              </div>
              <p>
                Submitted{" "}
                {new Date(topUp.createdAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}
              </p>
              <ProtectedImage
                className="wallet-proof"
                alt={`Private payment screenshot for UTR ${topUp.utr}`}
                imageUrl={topUp.screenshotUrl}
                onError={setError}
              />
              {topUp.reviewReason ? <p>Review reason: {topUp.reviewReason}</p> : null}
              {topUp.status === "PENDING" ? (
                <div className="wallet-review-actions">
                  <button
                    className="button button--primary"
                    disabled={busyId === topUp.id || !(reasons[topUp.id] ?? "").trim()}
                    onClick={() => void decide(topUp.id, "approve")}
                    type="button"
                  >
                    Approve and credit
                  </button>
                  <label className="form-field">
                    <span className="form-field__label">Reason for decision</span>
                    <input
                      className="form-control"
                      maxLength={500}
                      onChange={(event) =>
                        setReasons((current) => ({ ...current, [topUp.id]: event.target.value }))
                      }
                      value={reasons[topUp.id] ?? ""}
                    />
                  </label>
                  <button
                    className="button button--secondary"
                    disabled={busyId === topUp.id || !(reasons[topUp.id] ?? "").trim()}
                    onClick={() => void decide(topUp.id, "reject")}
                    type="button"
                  >
                    Reject
                  </button>
                </div>
              ) : null}
            </article>
          ))}
          {!loading && topUps.length === 0 ? <p>No Add money requests.</p> : null}
        </div>
        <Link className="button button--secondary" to="/admin">
          Back to admin
        </Link>
      </section>
    </main>
  );
}

export function AdminPaymentSettingsPage() {
  const [history, setHistory] = useState<CompanyPaymentQrRevision[]>([]);
  const [payeeName, setPayeeName] = useState("");
  const [upiId, setUpiId] = useState("");
  const [bankName, setBankName] = useState("");
  const [bankAccountNumber, setBankAccountNumber] = useState("");
  const [bankIfsc, setBankIfsc] = useState("");
  const [password, setPassword] = useState("");
  const [image, setImage] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const qrFileInput = useRef<HTMLInputElement | null>(null);

  async function loadHistory() {
    const response = await fetch(`${apiBase()}/admin/wallets/company-qr`, {
      credentials: "include",
    });
    if (!response.ok) throw new Error(await responseError(response));
    setHistory((await response.json()) as CompanyPaymentQrRevision[]);
  }

  useEffect(() => {
    let active = true;
    void fetchSession()
      .then(async (session) => {
        if (!active) return;
        if (!session) {
          navigate("/login", { replace: true });
          return;
        }
        if (session.role !== "admin") {
          navigate("/dashboard", { replace: true });
          return;
        }
        await loadHistory();
      })
      .catch((requestError: unknown) => {
        if (active)
          setError(
            requestError instanceof Error
              ? requestError.message
              : "Unable to load payment settings",
          );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [navigate]);

  useEffect(
    () => () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    },
    [previewUrl],
  );

  async function saveCompanyQr(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    if (!image) {
      setError("Choose a company QR image.");
      return;
    }
    if (image.size > 2 * 1024 * 1024) {
      setError("Company QR image must be 2 MB or smaller.");
      return;
    }

    setBusy(true);
    try {
      const body = new FormData();
      body.set("payeeName", payeeName);
      body.set("upiId", upiId);
      body.set("bankName", bankName);
      body.set("bankAccountNumber", bankAccountNumber);
      body.set("bankIfsc", bankIfsc);
      body.set("password", password);
      body.set("qrImage", image);
      await sendWalletRequest("/admin/wallets/company-qr", { method: "POST", body });
      await loadHistory();
      setPassword("");
      setImage(null);
      setPreviewUrl("");
      if (qrFileInput.current) qrFileInput.current.value = "";
      setMessage("Company payment QR updated. Previous versions remain in the history.");
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "Could not update payment QR",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="account-page section-shell content-page">
      <section className="account-card content-card">
        <p className="eyebrow">Admin</p>
        <h1>Payment settings</h1>
        <p>Upload or replace the company Add money QR and confirm the payee details.</p>
        {loading ? <p role="status">Loading payment settings…</p> : null}
        <AdminAlert error={error} success={message} />

        <form className="content-upload-form" onSubmit={saveCompanyQr}>
          <label className="form-field">
            <span className="form-field__label">Payee name</span>
            <input
              autoComplete="organization"
              className="form-control"
              maxLength={160}
              onChange={(event) => setPayeeName(event.target.value)}
              required
              value={payeeName}
            />
          </label>
          <label className="form-field">
            <span className="form-field__label">UPI ID</span>
            <input
              autoComplete="off"
              className="form-control"
              maxLength={255}
              onChange={(event) => setUpiId(event.target.value)}
              required
              value={upiId}
            />
          </label>
          <label className="form-field">
            <span className="form-field__label">Bank name</span>
            <input
              className="form-control"
              maxLength={160}
              value={bankName}
              onChange={(event) => setBankName(event.target.value)}
            />
          </label>
          <label className="form-field">
            <span className="form-field__label">Bank account number</span>
            <input
              className="form-control"
              inputMode="numeric"
              maxLength={18}
              value={bankAccountNumber}
              onChange={(event) => setBankAccountNumber(event.target.value)}
            />
          </label>
          <label className="form-field">
            <span className="form-field__label">Bank IFSC</span>
            <input
              className="form-control"
              maxLength={11}
              value={bankIfsc}
              onChange={(event) => setBankIfsc(event.target.value)}
            />
          </label>
          <label className="form-field">
            <span className="form-field__label">
              Company QR image (PNG, JPEG, or WebP; max 2 MB)
            </span>
            <input
              accept="image/png,image/jpeg,image/webp"
              className="form-control"
              ref={qrFileInput}
              onChange={(event) => {
                const nextImage = event.target.files?.[0] ?? null;
                setImage(nextImage);
                setPreviewUrl(nextImage ? URL.createObjectURL(nextImage) : "");
              }}
              required
              type="file"
            />
          </label>
          {previewUrl ? (
            <div className="wallet-qr">
              <p className="form-field__label">Selected image preview</p>
              <img
                className="company-qr-preview"
                src={previewUrl}
                alt="Selected company QR preview"
              />
            </div>
          ) : null}
          <label className="form-field">
            <span className="form-field__label">Confirm with your admin password</span>
            <input
              autoComplete="current-password"
              className="form-control"
              onChange={(event) => setPassword(event.target.value)}
              required
              type="password"
              value={password}
            />
          </label>
          <button className="button button--primary" disabled={busy || loading} type="submit">
            {history.length ? "Replace company QR" : "Upload company QR"}
          </button>
        </form>

        <section className="wallet-section">
          <h2>QR history</h2>
          {history.length ? (
            <div className="company-qr-history">
              {history.map((revision) => (
                <article className="member-package-card" key={revision.id}>
                  <ProtectedImage
                    imageUrl={revision.imageUrl}
                    alt={`Company QR revision ${revision.id}`}
                    onError={setError}
                  />
                  <p>
                    <strong>{revision.payeeName}</strong> · {revision.upiId}
                  </p>
                  <p>
                    Changed by {revision.changedBy.name} ({revision.changedBy.loginId}) ·{" "}
                    {new Date(revision.createdAt).toLocaleString("en-IN", {
                      timeZone: "Asia/Kolkata",
                    })}
                  </p>
                  {revision.id === history[0]?.id ? <strong>Current QR</strong> : null}
                </article>
              ))}
            </div>
          ) : (
            <p>
              No company QR is configured. Add money submissions remain disabled until one is
              uploaded.
            </p>
          )}
        </section>
        <Link className="button button--secondary" to="/admin">
          Back to admin
        </Link>
      </section>
    </main>
  );
}

export function AdminRefundsPage() {
  const [refunds, setRefunds] = useState<AdminRefund[]>([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busyRefundId, setBusyRefundId] = useState("");
  const [declineReasons, setDeclineReasons] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const navigate = useNavigate();

  async function loadRefunds() {
    const response = await fetch(`${apiBase()}/admin/refunds`, { credentials: "include" });
    if (!response.ok) throw new Error(await responseError(response));
    setRefunds((await response.json()) as AdminRefund[]);
  }

  async function resolveRefund(refundId: string, decision: "accept" | "decline") {
    setBusyRefundId(refundId);
    setError("");
    setMessage("");
    try {
      const reason = declineReasons[refundId]?.trim();
      const response = await sendWalletRequest(
        `/admin/refunds/${encodeURIComponent(refundId)}/${decision}`,
        {
          method: "POST",
          ...(decision === "decline"
            ? {
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ reason }),
              }
            : {}),
        },
      );
      await response.json();
      setMessage(
        decision === "accept" ? "Refund accepted." : "Refund declined and member notified.",
      );
      await loadRefunds();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unable to resolve refund");
    } finally {
      setBusyRefundId("");
    }
  }

  useEffect(() => {
    let active = true;
    void fetchSession()
      .then(async (session) => {
        if (!active) return;
        if (!session) {
          navigate("/login", { replace: true });
          return;
        }
        if (session.role !== "admin") {
          navigate("/dashboard", { replace: true });
          return;
        }
        await loadRefunds();
      })
      .catch((requestError: unknown) => {
        if (active)
          setError(requestError instanceof Error ? requestError.message : "Unable to load refunds");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [navigate]);

  return (
    <main className="account-page section-shell content-page">
      <section className="account-card content-card">
        <p className="eyebrow">Admin</p>
        <h1>Package refunds</h1>
        {loading ? <p role="status">Loading refunds…</p> : null}
        <AdminAlert error={error} success={message} />
        <div className="wallet-admin-list">
          {refunds.map((refund) => (
            <article className="member-package-card" key={refund.id}>
              <div className="content-row">
                <div>
                  <p className="eyebrow">
                    {refund.order.user.fullName} · {refund.order.user.userId}
                  </p>
                  <h2>
                    {refund.order.package.name} · {formatPaise(refund.amountPaise)}
                    {refund.order.package.level === 1 ? " net" : ""}
                  </h2>
                </div>
                <span className="package-status">{refund.status}</span>
              </div>
              <p>
                Activated member: {refund.order.user.userId}. Payer:{" "}
                {refund.order.payer
                  ? `${refund.order.payer.fullName} · ${refund.order.payer.userId}`
                  : "Unavailable"}
              </p>
              {refund.order.package.level === 1 ? (
                <p>
                  Refund fee: {formatPaise(refund.feePaise)} · Declines for this activation:{" "}
                  {refund.declineCount} of 3
                </p>
              ) : null}
              {refund.status === "requested" && refund.order.package.level === 1 ? (
                <p>
                  Pending request. Access and upgrades are paused; related bonuses are held, and
                  this Starter placement waits while others continue.
                </p>
              ) : null}
              {refund.declineReason ? <p>Decline reason: {refund.declineReason}</p> : null}
              <p>
                Credit note: {refund.creditNote?.creditNoteNo ?? "Unavailable"} ·{" "}
                {refund.creditNote?.recipientName ?? "No recipient"} ·{" "}
                {refund.creditNote ? `${refund.creditNote.gstRate}% GST` : "GST rate unavailable"}
              </p>
              {refund.creditNote?.invoiceNo ? (
                <p>Original invoice: {refund.creditNote.invoiceNo}</p>
              ) : null}
              {refund.creditNote && refund.order.package.level === 1 ? (
                <p>
                  Credit note amount: {formatPaise(refund.creditNote.amountPaise)} net, fee recorded
                  separately.
                </p>
              ) : null}
              <p>
                Payer notification: {refund.payerNotificationStatus}
                {refund.payerNotifiedAt
                  ? ` · ${new Date(refund.payerNotifiedAt).toLocaleString("en-IN", {
                      timeZone: "Asia/Kolkata",
                    })}`
                  : ""}
              </p>
              <p>
                Requested{" "}
                {new Date(refund.createdAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}
                {refund.resolvedAt
                  ? ` · Resolved ${new Date(refund.resolvedAt).toLocaleString("en-IN", {
                      timeZone: "Asia/Kolkata",
                    })}`
                  : ""}
              </p>
              {refund.status === "requested" && refund.order.package.level === 1 ? (
                <div className="content-upload-form">
                  <button
                    className="button button--primary"
                    disabled={busyRefundId !== ""}
                    onClick={() => void resolveRefund(refund.id, "accept")}
                    type="button"
                  >
                    {busyRefundId === refund.id ? "Saving…" : "Accept refund"}
                  </button>
                  <label className="form-field">
                    <span className="form-field__label">Decline reason</span>
                    <textarea
                      className="form-control"
                      maxLength={500}
                      onChange={(event) =>
                        setDeclineReasons((current) => ({
                          ...current,
                          [refund.id]: event.target.value,
                        }))
                      }
                      required
                      value={declineReasons[refund.id] ?? ""}
                    />
                  </label>
                  <button
                    className="button button--secondary"
                    disabled={
                      busyRefundId !== "" ||
                      refund.declineCount >= 3 ||
                      !declineReasons[refund.id]?.trim()
                    }
                    onClick={() => void resolveRefund(refund.id, "decline")}
                    type="button"
                  >
                    Decline with reason
                  </button>
                </div>
              ) : null}
            </article>
          ))}
          {!loading && refunds.length === 0 ? <p>No package refunds.</p> : null}
        </div>
        <Link className="button button--secondary" to="/admin">
          Back to admin
        </Link>
      </section>
    </main>
  );
}
