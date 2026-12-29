import {
  BrowserRouter,
  Route,
  Routes,
  useLocation,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { Footer } from "./components/Footer";
import { ApiHealth } from "./components/ApiHealth";
import { Navbar } from "./components/Navbar";
import { LandingPage } from "./site-pages/Landing";
import { MatrixTreePage } from "./site-pages/MatrixTreePages";
import { AdminLayout } from "./site-pages/AdminLayout";
import {
  AdminContentManagementPage,
  MemberLibraryPage,
  MemberPackagesPage,
} from "./site-pages/ContentPages";
import {
  AdminRefundsPage,
  AdminPaymentSettingsPage,
  AdminQrTopUpsPage,
  AdminDashboardPage,
  AdminActivationPage,
  AdminWithdrawalsPage,
  MemberWalletPage,
} from "./site-pages/WalletPages";
import { LoginPage, NotFoundPage, SignupPage } from "./site-pages/AccountPages";
import {
  MemberAffiliatePage,
  MemberDashboardLayout,
  MemberHelpPage,
  MemberKycPage,
  MemberHomePage,
  MemberPasswordPage,
  MemberProfilePage,
  MemberSupportPage,
  MemberTeamPage,
  MemberTierProgressPage,
} from "./site-pages/MemberPages";
import {
  AdminAuditLogPage,
  AdminDepositHistoryPage,
  AdminLedgerPage,
  AdminMemberIncomePage,
  AdminMemberEditPage,
  AdminMemberListPage,
  AdminPackageSettingsPage,
  AdminRefundHistoryPage,
  AdminTransferHistoryPage,
  AdminUpgradeHistoryPage,
  AdminWashoutHistoryPage,
  AdminWithdrawHistoryPage,
} from "./site-pages/AdminReports";

function ReferralRoute() {
  const { code = "" } = useParams();
  const validCode = /^(?=.*\d)[a-z0-9]{7}$/.test(code);
  return validCode ? <SignupPage referralCode={code} /> : <NotFoundPage />;
}

function SignupRoute() {
  const [searchParams] = useSearchParams();
  return <SignupPage plan={searchParams.get("plan") ?? undefined} />;
}

function AppLayout() {
  const { pathname } = useLocation();
  const isMatrixTreePage = ["/admin/matrix-tree", "/dashboard/matrix-tree"].includes(
    pathname.replace(/\/+$/, ""),
  );
  const isMemberDashboard = pathname.startsWith("/dashboard");
  const isAdminPage = pathname === "/admin" || pathname.startsWith("/admin/");
  const isReferralSignup = /^\/(?=.*\d)[a-z0-9]{7}$/i.test(pathname);
  const isAccountPage =
    isReferralSignup ||
    ["/login", "/reset-password", "/signup"].includes(pathname.replace(/\/+$/, ""));

  return (
    <>
      {!isMatrixTreePage && !isMemberDashboard && !isAdminPage && !isAccountPage ? (
        <Navbar />
      ) : null}
      <Routes>
        <Route path="/" element={<LandingPage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/reset-password" element={<LoginPage />} />
        <Route path="/signup" element={<SignupRoute />} />
        <Route element={<MemberDashboardLayout />}>
          <Route path="/dashboard" element={<MemberHomePage />} />
          <Route path="/dashboard/team" element={<MemberTeamPage />} />
          <Route path="/dashboard/affiliate" element={<MemberAffiliatePage />} />
          <Route path="/dashboard/tier/:tier" element={<MemberTierProgressPage />} />
          <Route path="/dashboard/profile" element={<MemberProfilePage />} />
          <Route path="/dashboard/profile/kyc" element={<MemberKycPage />} />
          <Route path="/dashboard/password" element={<MemberPasswordPage />} />
          <Route path="/dashboard/help" element={<MemberHelpPage />} />
          <Route path="/dashboard/support" element={<MemberSupportPage />} />
          <Route path="/dashboard/packages" element={<MemberPackagesPage />} />
          <Route path="/dashboard/library" element={<MemberLibraryPage />} />
          <Route path="/dashboard/wallet" element={<MemberWalletPage />} />
          <Route
            path="/dashboard/wallet/main-ledger"
            element={<MemberWalletPage view="main-ledger" />}
          />
          <Route
            path="/dashboard/wallet/add-funds"
            element={<MemberWalletPage view="add-funds" />}
          />
          <Route
            path="/dashboard/wallet/activate-member"
            element={<MemberWalletPage view="activation" />}
          />
          <Route
            path="/dashboard/wallet/withdraw-ledger"
            element={<MemberWalletPage view="withdraw-ledger" />}
          />
        </Route>
        <Route path="/dashboard/matrix-tree" element={<MatrixTreePage adminOnly={false} />} />
        <Route path="/admin" element={<AdminLayout />}>
          <Route index element={<AdminDashboardPage />} />
          <Route path="content" element={<AdminContentManagementPage />} />
          <Route path="payment-settings" element={<AdminPaymentSettingsPage />} />
          <Route path="wallets" element={<AdminQrTopUpsPage />} />
          <Route path="dashboard" element={<AdminDashboardPage />} />
          <Route path="activation" element={<AdminActivationPage />} />
          <Route path="withdrawals" element={<AdminWithdrawalsPage />} />
          <Route path="refunds" element={<AdminRefundsPage />} />
          <Route path="members" element={<AdminMemberListPage />} />
          <Route path="members/:id/edit" element={<AdminMemberEditPage />} />
          <Route path="package-settings" element={<AdminPackageSettingsPage />} />
          <Route path="member-income" element={<AdminMemberIncomePage />} />
          <Route path="deposit-history" element={<AdminDepositHistoryPage />} />
          <Route path="withdraw-history" element={<AdminWithdrawHistoryPage />} />
          <Route path="transfer-history" element={<AdminTransferHistoryPage />} />
          <Route path="upgrade-history" element={<AdminUpgradeHistoryPage />} />
          <Route path="refund-history" element={<AdminRefundHistoryPage />} />
          <Route path="washout-history" element={<AdminWashoutHistoryPage />} />
          <Route path="audit-log" element={<AdminAuditLogPage />} />
          <Route path="main-ledger" element={<AdminLedgerPage wallet="MAIN" />} />
          <Route path="withdraw-ledger" element={<AdminLedgerPage wallet="WITHDRAW" />} />
          <Route path="matrix-tree" element={<MatrixTreePage adminOnly />} />
        </Route>
        <Route path="/:code" element={<ReferralRoute />} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
      {!isMatrixTreePage && !isMemberDashboard && !isAdminPage && !isAccountPage ? (
        <Footer />
      ) : null}
      {!isMatrixTreePage && !isMemberDashboard && !isAdminPage && !isAccountPage ? (
        <ApiHealth />
      ) : null}
    </>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AppLayout />
    </BrowserRouter>
  );
}
