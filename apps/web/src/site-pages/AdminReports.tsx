import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { apiBase, fetchCsrf, fetchSession } from "./AccountPages";
import { AdminAlert } from "./AdminAlert";

type Result = { rows: Record<string, unknown>[]; page: number; pageSize: number; totalPages: number; total: number };

async function readError(response: Response) {
  const body = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
  return body.error?.message ?? "Request failed";
}

async function adminGet(path: string) {
  const response = await fetch(`${apiBase()}${path}`, { credentials: "include" });
  if (!response.ok) throw new Error(await readError(response));
  return (await response.json()) as unknown;
}

async function adminAction(path: string, method = "POST", body?: unknown) {
  const csrf = await fetchCsrf();
  const response = await fetch(`${apiBase()}${path}`, {
    method,
    credentials: "include",
    headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error(await readError(response));
  return response;
}

function paise(value: unknown) {
  return `Rs. ${(Number(value || 0) / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}

function date(value: unknown) {
  return value ? new Date(String(value)).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) : "";
}

function useAdminGuard() {
  const navigate = useNavigate();
  useEffect(() => {
    void fetchSession().then((session) => {
      if (!session) navigate("/login", { replace: true });
      else if (session.role !== "admin") navigate("/dashboard", { replace: true });
    });
  }, [navigate]);
}

function ReportTable({
  title,
  endpoint,
  columns,
  exportKind,
}: {
  title: string;
  endpoint: string;
  columns: { key: string; label: string; format?: (value: unknown, row: Record<string, unknown>) => React.ReactNode }[];
  exportKind: string;
}) {
  useAdminGuard();
  const [search, setSearch] = useState("");
  const [applied, setApplied] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState("");
  async function load(page = 1) {
    setError("");
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: "20" });
      if (applied) params.set("search", applied);
      setResult((await adminGet(`${endpoint}?${params}`)) as Result);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unable to load report");
    }
  }
  useEffect(() => { void load(1); }, [applied, endpoint]);
  function submit(event: FormEvent) {
    event.preventDefault();
    setApplied(search.trim());
  }
  return (
    <main className="account-page section-shell content-page">
      <section className="account-card content-card">
        <p className="eyebrow">Admin</p><h1>{title}</h1>
        <AdminAlert error={error} />
        <form className="content-upload-form" onSubmit={submit}>
          <input className="form-control" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search..." />
          <button className="button button--secondary" type="submit">Search</button>
        </form>
        <a className="button button--secondary" href={`${apiBase()}/admin/reports/export/${exportKind}?${applied ? `search=${encodeURIComponent(applied)}` : ""}`} target="_blank" rel="noreferrer">Download CSV</a>
        <div className="admin-table-wrap admin-table-wrap--spaced">
          <table className="admin-data-table" style={{ minWidth: "900px" }}>
            <thead><tr><th>S.No</th>{columns.map((column) => <th key={column.key}>{column.label}</th>)}</tr></thead>
            <tbody>
              {result?.rows.map((row, index) => (
                <tr key={String(row.id ?? row.serial ?? index)}>
                  <td>{String(row.serial ?? index + 1)}</td>
                  {columns.map((column) => <td key={column.key}>{column.format ? column.format(row[column.key], row) : String(row[column.key] ?? "")}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {result?.rows.length === 0 ? <p>No records.</p> : null}
        {result ? (
          <div className="content-actions">
            <button className="button button--secondary" disabled={result.page <= 1} onClick={() => void load(result.page - 1)} type="button">Previous</button>
            <span>Page {result.page} of {result.totalPages}</span>
            <button className="button button--secondary" disabled={result.page >= result.totalPages} onClick={() => void load(result.page + 1)} type="button">Next</button>
          </div>
        ) : null}
        <Link className="button button--secondary" to="/admin">Back to admin</Link>
      </section>
    </main>
  );
}

export function AdminMemberListPage() {
  useAdminGuard();
  const [result, setResult] = useState<Result | null>(null);
  const [search, setSearch] = useState("");
  const [applied, setApplied] = useState("");
  const [error, setError] = useState("");
  async function load(page = 1) {
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: "20" });
      if (applied) params.set("search", applied);
      setResult((await adminGet(`/admin/reports/members?${params}`)) as Result);
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : "Unable to load members"); }
  }
  useEffect(() => { void load(1); }, [applied]);
  async function toggle(row: Record<string, unknown>, blocked: boolean) {
    try {
      await adminAction(`/admin/reports/members/${row.id}/block`, "POST", { blocked });
      await load(result?.page ?? 1);
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : "Unable to update member"); }
  }
  return (
    <main className="account-page section-shell content-page"><section className="account-card content-card">
      <p className="eyebrow">Admin</p><h1>Member List</h1>
      <AdminAlert error={error} />
      <form className="content-upload-form" onSubmit={(event) => { event.preventDefault(); setApplied(search.trim()); }}>
        <input className="form-control" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Name, ID, mobile or email" />
        <button className="button button--secondary" type="submit">Search</button>
      </form>
      <a className="button button--secondary" href={`${apiBase()}/admin/reports/export/members?${applied ? `search=${encodeURIComponent(applied)}` : ""}`} target="_blank" rel="noreferrer">Download CSV</a>
      <div className="admin-table-wrap">
        <table className="admin-data-table" style={{ minWidth: "1500px" }}>
          <thead><tr><th>S.No</th><th>Status</th><th>Package</th><th>Name</th><th>ID</th><th>Sponsor</th><th>Mobile</th><th>Email</th><th>Starter</th><th>Intern</th><th>Explorer</th><th>Mastery</th><th>Sign-up</th><th>Activation</th><th>Action</th></tr></thead>
          <tbody>{result?.rows.map((row) => (
            <tr key={String(row.id)}>
              <td>{String(row.serial)}</td><td>{String(row.status)}</td><td>{typeof row.package === "object" && row.package ? String((row.package as { name?: string }).name) : ""}</td>
              <td>{String(row.name)}</td><td>{String(row.userId)}</td><td>{`${String(row.sponsorName)} (${String(row.sponsorId)})`}</td>
              <td>{String(row.mobile)}</td><td>{String(row.email)}</td><td>{String(row.directStarter)}</td><td>{String(row.directIntern)}</td><td>{String(row.directExplorer)}</td><td>{String(row.directMastery)}</td>
              <td>{date(row.signUpDate)}</td><td>{date(row.activationDate)}</td>
              <td><Link className="button button--secondary" to={`/admin/members/${String(row.id)}/edit`}>Edit</Link>{" "}<button className="button button--secondary" type="button" onClick={() => void toggle(row, row.status !== "BLOCKED")}>{row.status === "BLOCKED" ? "Unblock" : "Block"}</button></td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      {result ? <div className="content-actions"><button className="button button--secondary" disabled={result.page <= 1} onClick={() => void load(result.page - 1)}>Previous</button><span>Page {result.page} of {result.totalPages}</span><button className="button button--secondary" disabled={result.page >= result.totalPages} onClick={() => void load(result.page + 1)}>Next</button></div> : null}
    </section></main>
  );
}

export function AdminMemberEditPage() {
  useAdminGuard();
  const { id } = useParams();
  const [member, setMember] = useState<Record<string, unknown> | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (!id) return;
    void adminGet(`/admin/reports/members/${id}`).then((value) => setMember(value as Record<string, unknown>)).catch((requestError) => setError(requestError instanceof Error ? requestError.message : "Unable to load"));
  }, [id]);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!id) return;
    const form = new FormData(event.currentTarget);
    try {
      await adminAction(`/admin/reports/members/${id}`, "PUT", {
        fullName: form.get("fullName"),
        mobile: form.get("mobile"),
        email: form.get("email"),
        passwordReset: form.get("passwordReset") === "on",
      });
      setMessage("Member saved.");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unable to save");
    }
  }
  return <main className="account-page section-shell content-page"><section className="account-card content-card"><p className="eyebrow">Admin</p><h1>Edit Member</h1><AdminAlert error={error} success={message} />{member ? <form className="content-upload-form" onSubmit={(event) => void save(event)}>
    <label className="form-field"><span>Name</span><input className="form-control" name="fullName" defaultValue={String(member.name)} required /></label>
    <label className="form-field"><span>Mobile</span><input className="form-control" name="mobile" defaultValue={String(member.mobile ?? "")} /></label>
    <label className="form-field"><span>Email</span><input className="form-control" type="email" name="email" defaultValue={String(member.email)} required /></label>
    <label className="form-field"><span><input type="checkbox" name="passwordReset" /> Force password change and end sessions</span></label>
    <button className="button button--primary" type="submit">Save</button>
  </form> : <p role="status">Loading member…</p>}<Link className="button button--secondary" to="/admin/members">Back</Link></section></main>;
}

export function AdminPackageSettingsPage() {
  useAdminGuard();
  const [packages, setPackages] = useState<Array<Record<string, unknown>>>([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  async function load() {
    setPackages((await adminGet("/admin/reports/packages")) as Array<Record<string, unknown>>);
  }
  useEffect(() => { void load().catch((requestError) => setError(requestError instanceof Error ? requestError.message : "Unable to load")); }, []);
  async function save(event: FormEvent<HTMLFormElement>, item: Record<string, unknown>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      await adminAction(`/admin/reports/packages/${item.id}`, "PUT", {
        name: form.get("name"),
        pricePaise: Math.round(Number(form.get("priceRupees")) * 100),
        refundFeePaise: Math.round(Number(form.get("refundRupees")) * 100),
        gstRate: Number(form.get("gstRate")),
        hsnSacCode: form.get("hsnSacCode"),
      });
      setMessage("Package settings saved for future activations.");
      await load();
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : "Unable to save"); }
  }
  return <main className="account-page section-shell content-page"><section className="account-card content-card"><p className="eyebrow">Admin</p><h1>Package Settings</h1><AdminAlert error={error} success={message} />{packages.map((item) => (
    <form className="content-upload-form" key={String(item.id)} onSubmit={(event) => void save(event, item)}>
      <h2>{String(item.level)} · {String(item.name)}</h2>
      <label className="form-field"><span>Name</span><input className="form-control" name="name" defaultValue={String(item.name)} required /></label>
      <label className="form-field"><span>Price (Rs.)</span><input className="form-control" name="priceRupees" type="number" step="0.01" defaultValue={Number(item.pricePaise) / 100} required /></label>
      <label className="form-field"><span>Starter refund fee (Rs.)</span><input className="form-control" name="refundRupees" type="number" step="0.01" defaultValue={Number(item.refundFeePaise) / 100} disabled={Number(item.level) !== 1} /></label>
      <label className="form-field"><span>GST %</span><input className="form-control" name="gstRate" type="number" step="0.01" defaultValue={String(item.gstRate)} required /></label>
      <label className="form-field"><span>HSN/SAC</span><input className="form-control" name="hsnSacCode" defaultValue={String(item.hsnSacCode)} required /></label>
      <button className="button button--primary" type="submit">Save</button>
    </form>
  ))}</section></main>;
}

export function AdminMemberIncomePage() {
  return <ReportTable title="Member Income" endpoint="/admin/reports/income" exportKind="income" columns={[
    { key: "name", label: "Name" }, { key: "userId", label: "ID" },
    { key: "starter", label: "Starter", format: paise }, { key: "intern", label: "Intern", format: paise },
    { key: "explorer", label: "Explorer", format: paise }, { key: "mastery", label: "Mastery", format: paise },
    { key: "builder", label: "Builder", format: paise }, { key: "booster", label: "Booster", format: paise },
    { key: "leader", label: "Leader", format: paise }, { key: "legacy", label: "Legacy", format: paise },
    { key: "grossIncomePaise", label: "Gross income", format: paise }, { key: "feePaise", label: "10% fee", format: paise },
    { key: "netIncomePaise", label: "Net income", format: paise },
    { key: "paidWithdrawalsPaise", label: "Paid withdrawals", format: paise },
    { key: "transfersPaise", label: "Transfers", format: paise },
    { key: "mainBalancePaise", label: "Main balance", format: paise }, { key: "withdrawBalancePaise", label: "Withdraw balance", format: paise },
  ]} />;
}

export function AdminDepositHistoryPage() { return <ReportTable title="Deposit History" endpoint="/admin/reports/deposit-history" exportKind="deposits" columns={[{key:"name",label:"Name"},{key:"userId",label:"ID"},{key:"requested",label:"Requested",format:date},{key:"amountPaise",label:"Amount",format:paise},{key:"utr",label:"UTR"},{key:"remarks",label:"Remarks"},{key:"status",label:"Status"},{key:"processed",label:"Processed",format:date}]} />; }
export function AdminWithdrawHistoryPage() { return <ReportTable title="Withdraw History" endpoint="/admin/reports/withdraw-history" exportKind="withdrawals" columns={[{key:"name",label:"Name"},{key:"userId",label:"ID"},{key:"requested",label:"Requested",format:date},{key:"amountPaise",label:"Requested amount",format:paise},{key:"deductionPaise",label:"5%",format:paise},{key:"adjustPaise",label:"Adjust",format:paise},{key:"netPaise",label:"Net",format:paise},{key:"mode",label:"Mode"},{key:"remarks",label:"Remarks"},{key:"status",label:"Status"},{key:"processed",label:"Processed",format:date}]} />; }
export function AdminTransferHistoryPage() { return <ReportTable title="Transfer History" endpoint="/admin/reports/transfer-history" exportKind="transfers" columns={[{key:"name",label:"Name"},{key:"userId",label:"ID"},{key:"date",label:"Date",format:date},{key:"amountPaise",label:"Amount",format:paise}]} />; }
export function AdminUpgradeHistoryPage() { return <ReportTable title="Upgrade History" endpoint="/admin/reports/upgrade-history" exportKind="upgrades" columns={[{key:"name",label:"Name"},{key:"userId",label:"ID"},{key:"package",label:"Package",format:(value) => typeof value === "object" && value ? String((value as {name?:string}).name ?? "") : ""},{key:"date",label:"Date",format:date},{key:"activatedByName",label:"Activated by"},{key:"activatedById",label:"Activated-by ID"}]} />; }
export function AdminRefundHistoryPage() { return <ReportTable title="Refund History" endpoint="/admin/reports/refund-history" exportKind="refunds" columns={[{key:"name",label:"Name"},{key:"userId",label:"ID"},{key:"sponsorName",label:"Sponsor"},{key:"sponsorId",label:"Sponsor ID"},{key:"activated",label:"Activated",format:date},{key:"requested",label:"Requested",format:date},{key:"status",label:"Status"}]} />; }
export function AdminWashoutHistoryPage() { return <ReportTable title="Washout History" endpoint="/admin/reports/washout-history" exportKind="washouts" columns={[{key:"date",label:"Date",format:date},{key:"name",label:"Name"},{key:"userId",label:"ID"},{key:"type",label:"Type"},{key:"amountPaise",label:"Amount",format:paise},{key:"status",label:"Status"}]} />; }
export function AdminAuditLogPage() { return <ReportTable title="Audit Log" endpoint="/admin/reports/audit-log" exportKind="audit" columns={[{key:"date",label:"Date",format:date},{key:"actor",label:"Actor"},{key:"action",label:"Action"},{key:"entityType",label:"Entity"},{key:"entityId",label:"Entity ID"},{key:"metadata",label:"Metadata",format:(value) => typeof value === "object" ? JSON.stringify(value) : String(value ?? "")}]} />; }
export function AdminLedgerPage({ wallet }: { wallet: "MAIN" | "WITHDRAW" }) { return <ReportTable title={`${wallet === "MAIN" ? "Main" : "Withdraw"} Ledger`} endpoint={`/admin/reports/ledger/${wallet}`} exportKind={wallet === "MAIN" ? "mainledger" : "withdrawledger"} columns={[{key:"date",label:"Date",format:date},{key:"name",label:"Name"},{key:"userId",label:"ID"},{key:"direction",label:"Direction"},{key:"amountPaise",label:"Amount",format:paise},{key:"type",label:"Type"},{key:"referenceType",label:"Reference"}]} />; }
