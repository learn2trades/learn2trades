import {
  Banknote,
  BookOpen,
  ChevronLeft,
  CircleDollarSign,
  ClipboardList,
  FileClock,
  LayoutDashboard,
  LogOut,
  Menu,
  Network,
  Package,
  ReceiptText,
  Users,
  Wallet,
  X,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { apiBase, fetchCsrf, fetchSession } from "./AccountPages";
import { AdminAlert } from "./AdminAlert";

const navigation = [
  { label: "Dashboard", path: "/admin/dashboard", icon: LayoutDashboard },
  { label: "Member List", path: "/admin/members", icon: Users },
  { label: "Member Income", path: "/admin/member-income", icon: CircleDollarSign },
  { label: "Deposit History", path: "/admin/deposit-history", icon: Banknote },
  { label: "Withdraw History", path: "/admin/withdraw-history", icon: Wallet },
  { label: "Transfer History", path: "/admin/transfer-history", icon: ReceiptText },
  { label: "Upgrade History", path: "/admin/upgrade-history", icon: Package },
  { label: "Refund History", path: "/admin/refund-history", icon: FileClock },
  { label: "Washout History", path: "/admin/washout-history", icon: ClipboardList },
  { label: "Matrix Tree", path: "/admin/matrix-tree", icon: Network },
  { label: "Library Settings", path: "/admin/content", icon: BookOpen },
  { label: "Package Settings", path: "/admin/package-settings", icon: Package },
  { label: "Member Activation", path: "/admin/activation", icon: Users },
  { label: "Add Money Review", path: "/admin/wallets", icon: Banknote },
  { label: "Payment Settings", path: "/admin/payment-settings", icon: ReceiptText },
  { label: "Withdrawal Requests", path: "/admin/withdrawals", icon: Wallet },
  { label: "Main Ledger", path: "/admin/main-ledger", icon: ClipboardList },
  { label: "Withdraw Ledger", path: "/admin/withdraw-ledger", icon: ClipboardList },
  { label: "Audit Log", path: "/admin/audit-log", icon: FileClock },
];

function titleForPath(pathname: string) {
  return navigation.find((item) => pathname === item.path)?.label ?? "Dashboard";
}

export function AdminLayout({ children }: { children?: ReactNode }) {
  const [checking, setChecking] = useState(true);
  const [loginId, setLoginId] = useState("");
  const [mobileOpen, setMobileOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [logoutError, setLogoutError] = useState("");
  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    let active = true;
    void fetchSession()
      .then((session) => {
        if (!active) return;
        if (!session) navigate("/login", { replace: true });
        else if (session.role !== "admin") navigate("/dashboard", { replace: true });
        else setLoginId(session.loginId);
      })
      .catch(() => navigate("/login", { replace: true }))
      .finally(() => {
        if (active) setChecking(false);
      });
    return () => {
      active = false;
    };
  }, [navigate]);

  useEffect(() => setMobileOpen(false), [location.pathname]);

  async function logout() {
    const csrfToken = await fetchCsrf();
    const response = await fetch(`${apiBase()}/auth/logout`, {
      method: "POST",
      credentials: "include",
      headers: { "X-CSRF-Token": csrfToken },
    });
    if (!response.ok) throw new Error("Unable to log out");
    navigate("/login", { replace: true });
  }

  if (checking) {
    return (
      <main className="admin-checking" role="status">
        Checking admin session…
      </main>
    );
  }

  return (
    <div className={`admin-shell${collapsed ? " admin-shell--collapsed" : ""}`}>
      <button
        className="admin-mobile-scrim"
        type="button"
        aria-label="Close navigation"
        hidden={!mobileOpen}
        onClick={() => setMobileOpen(false)}
      />
      <aside className={`admin-sidebar${mobileOpen ? " admin-sidebar--open" : ""}`}>
        <div className="admin-brand-row">
          <NavLink
            className="admin-brand"
            to="/admin/dashboard"
            aria-label="Learn 2 Trades admin home"
          >
            <span className="admin-brand-mark">L2T</span>
            <span className="admin-brand-name">Learn 2 Trades</span>
          </NavLink>
          <button
            className="admin-collapse-button"
            type="button"
            aria-label={collapsed ? "Expand navigation" : "Collapse navigation"}
            onClick={() => setCollapsed((value) => !value)}
          >
            <ChevronLeft aria-hidden="true" />
          </button>
        </div>
        <nav className="admin-navigation" aria-label="Admin navigation">
          {navigation.map(({ label, path, icon: Icon }) => (
            <NavLink
              className={({ isActive }) => `admin-navigation-link${isActive ? " is-active" : ""}`}
              key={path}
              to={path}
              title={collapsed ? label : undefined}
              end
            >
              <Icon aria-hidden="true" />
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>
        <div className="admin-sidebar-footer">
          <AdminAlert error={logoutError} />
          <span className="admin-sidebar-user">{loginId}</span>
          <button
            className="admin-navigation-link admin-logout"
            onClick={() => {
              setLogoutError("");
              void logout().catch((error: unknown) =>
                setLogoutError(error instanceof Error ? error.message : "Unable to log out"),
              );
            }}
            type="button"
          >
            <LogOut aria-hidden="true" />
            <span>Log out</span>
          </button>
        </div>
      </aside>
      <div className="admin-main">
        <header className="admin-topbar">
          <button
            className="admin-menu-button"
            type="button"
            aria-label={mobileOpen ? "Close navigation" : "Open navigation"}
            onClick={() => setMobileOpen((value) => !value)}
          >
            {mobileOpen ? <X aria-hidden="true" /> : <Menu aria-hidden="true" />}
          </button>
          <div className="admin-topbar-title">
            <span>Learn 2 Trades</span>
            <span className="admin-topbar-divider">/</span>
            <strong>{titleForPath(location.pathname)}</strong>
          </div>
          <span className="admin-topbar-account">{loginId}</span>
        </header>
        <div className="admin-content">{children ?? <Outlet />}</div>
      </div>
    </div>
  );
}
