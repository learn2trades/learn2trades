import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { createRegistrationSchema } from "@learn2trades/shared";
import { FormField } from "../components/ui/FormField";
import { landingContent } from "../content/landing";

function PageShell({ eyebrow, title, detail }: { eyebrow: string; title: string; detail: string }) {
  return (
    <main className="account-page section-shell auth-page">
      <div className="account-card auth-card">
        <p className="eyebrow">{eyebrow}</p>
        <h1>{title}</h1>
        <p>{detail}</p>
        <Link className="button button--primary" to="/">
          {landingContent.accountHomeLabel}
        </Link>
      </div>
    </main>
  );
}

export type SessionResult = {
  role: "member" | "admin";
  loginId: string;
};

export function apiBase() {
  const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000/api";
  return apiUrl.replace(/\/$/, "");
}

export async function fetchCsrf() {
  const response = await fetch(`${apiBase()}/auth/csrf`, { credentials: "include" });
  const result: unknown = await response.json();
  if (
    !response.ok ||
    typeof result !== "object" ||
    result === null ||
    !("csrfToken" in result) ||
    typeof result.csrfToken !== "string"
  ) {
    throw new Error("Unable to prepare a secure request.");
  }
  return result.csrfToken;
}

export async function fetchSession(): Promise<SessionResult | null> {
  const meResponse = await fetch(`${apiBase()}/auth/me`, { credentials: "include" });
  if (meResponse.ok) {
    const result: unknown = await meResponse.json();
    if (
      typeof result === "object" &&
      result !== null &&
      "role" in result &&
      "loginId" in result &&
      (result.role === "member" || result.role === "admin") &&
      typeof result.loginId === "string"
    ) {
      return { role: result.role, loginId: result.loginId };
    }
  }

  const csrfToken = await fetchCsrf();
  const refreshResponse = await fetch(`${apiBase()}/auth/refresh`, {
    method: "POST",
    credentials: "include",
    headers: { "X-CSRF-Token": csrfToken },
  });
  if (!refreshResponse.ok) {
    return null;
  }
  const refreshedMe = await fetch(`${apiBase()}/auth/me`, { credentials: "include" });
  if (!refreshedMe.ok) {
    return null;
  }
  const result: unknown = await refreshedMe.json();
  if (
    typeof result === "object" &&
    result !== null &&
    "role" in result &&
    "loginId" in result &&
    (result.role === "member" || result.role === "admin") &&
    typeof result.loginId === "string"
  ) {
    return { role: result.role, loginId: result.loginId };
  }
  return null;
}

function PlaceholderPage({ requiredRole }: { requiredRole: "member" | "admin" }) {
  const navigate = useNavigate();
  const [session, setSession] = useState<SessionResult | null>(null);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    let active = true;
    void fetchSession()
      .then((result) => {
        if (!active) return;
        if (!result) {
          navigate("/login", { replace: true });
          return;
        }
        if (result.role !== requiredRole) {
          navigate(result.role === "member" ? "/dashboard" : "/admin", { replace: true });
          return;
        }
        setSession(result);
      })
      .finally(() => {
        if (active) setChecking(false);
      });
    return () => {
      active = false;
    };
  }, [navigate, requiredRole]);

  async function logout() {
    try {
      const csrfToken = await fetchCsrf();
      await fetch(`${apiBase()}/auth/logout`, {
        method: "POST",
        credentials: "include",
        headers: { "X-CSRF-Token": csrfToken },
      });
    } finally {
      navigate("/login", { replace: true });
    }
  }

  if (checking) {
    return (
      <main className="account-page section-shell">
        <section className="account-card" role="status">
          <p>Checking session…</p>
        </section>
      </main>
    );
  }

  if (!session) return null;
  return (
    <main className="account-page section-shell">
      <section className="account-card placeholder-card">
        <p className="eyebrow">Welcome</p>
        <h1>Welcome</h1>
        <p className="placeholder-login-id">Login ID: {session.loginId}</p>
        {requiredRole === "member" ? (
          <>
            <Link className="button button--secondary" to="/dashboard/wallet">
              Wallets and package activation
            </Link>
            <Link className="button button--secondary" to="/dashboard/packages">
              View packages
            </Link>
            <Link className="button button--secondary" to="/dashboard/library">
              Open library
            </Link>
            <Link className="button button--secondary" to="/dashboard/matrix-tree">
              View matrix trees
            </Link>
          </>
        ) : (
          <>
            <Link className="button button--secondary" to="/admin/dashboard">
              Dashboard
            </Link>
            <Link className="button button--secondary" to="/admin/activation">
              Member activation
            </Link>
            <Link className="button button--secondary" to="/admin/withdrawals">
              Withdraw history
            </Link>
            <Link className="button button--secondary" to="/admin/content">
              Library Settings
            </Link>
            <Link className="button button--secondary" to="/admin/package-settings">
              Package Settings
            </Link>
            <Link className="button button--secondary" to="/admin/members">
              Member List
            </Link>
            <Link className="button button--secondary" to="/admin/member-income">
              Member Income
            </Link>
            <Link className="button button--secondary" to="/admin/deposit-history">
              Deposit History
            </Link>
            <Link className="button button--secondary" to="/admin/withdraw-history">
              Withdraw History
            </Link>
            <Link className="button button--secondary" to="/admin/transfer-history">
              Transfer History
            </Link>
            <Link className="button button--secondary" to="/admin/upgrade-history">
              Upgrade History
            </Link>
            <Link className="button button--secondary" to="/admin/refund-history">
              Refund History
            </Link>
            <Link className="button button--secondary" to="/admin/washout-history">
              Washout History
            </Link>
            <Link className="button button--secondary" to="/admin/audit-log">
              Audit Log
            </Link>
            <Link className="button button--secondary" to="/admin/payment-settings">
              Payment settings
            </Link>
            <Link className="button button--secondary" to="/admin/wallets">
              Review Add money requests
            </Link>
            <Link className="button button--secondary" to="/admin/refunds">
              Review package refunds
            </Link>
            <Link className="button button--secondary" to="/admin/matrix-tree">
              View matrix trees
            </Link>
            <Link className="button button--secondary" to="/admin/matrix-tree">
              View matrix trees
            </Link>
          </>
        )}
        <button className="button button--primary" type="button" onClick={logout}>
          Logout
        </button>
      </section>
    </main>
  );
}

export function DashboardPlaceholderPage() {
  return <PlaceholderPage requiredRole="member" />;
}

export function AdminPlaceholderPage() {
  return <PlaceholderPage requiredRole="admin" />;
}

export function LoginPage() {
  return <LoginAndRecoveryPage />;
}

function LoginAndRecoveryPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const resetToken = searchParams.get("reset") ?? searchParams.get("token");
  const [mode, setMode] = useState<"login" | "forgot" | "totp" | "changePassword" | "reset">(
    resetToken ? "reset" : "login",
  );
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [challenge, setChallenge] = useState("");
  const [totpSecret, setTotpSecret] = useState("");
  const [totpUrl, setTotpUrl] = useState("");
  const [loginId, setLoginId] = useState("");
  const [password, setPassword] = useState("");
  const [rememberMe, setRememberMe] = useState(false);

  useEffect(() => {
    if (resetToken) return;
    let active = true;
    void fetchSession().then((session) => {
      if (!active || !session) return;
      navigate(session.role === "member" ? "/dashboard" : "/admin", { replace: true });
    });
    return () => {
      active = false;
    };
  }, [navigate, resetToken]);

  async function apiRequest(path: string, body: unknown) {
    const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000/api";
    const base = apiUrl.replace(/\/$/, "");
    const csrfResponse = await fetch(`${base}/auth/csrf`, { credentials: "include" });
    const csrfResult: unknown = await csrfResponse.json();
    if (
      !csrfResponse.ok ||
      typeof csrfResult !== "object" ||
      csrfResult === null ||
      !("csrfToken" in csrfResult) ||
      typeof csrfResult.csrfToken !== "string"
    ) {
      throw new Error("Unable to prepare a secure request.");
    }
    const response = await fetch(`${base}${path}`, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfResult.csrfToken,
      },
      body: JSON.stringify(body),
    });
    const result: unknown = await response.json();
    if (!response.ok) {
      throw new Error(getApiErrorMessage(result, "The request could not be completed."));
    }
    return result;
  }

  async function submitLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = (await apiRequest("/auth/login", {
        loginId,
        password,
        rememberMe,
      })) as {
        status: string;
        role?: "member" | "admin";
        challenge?: string;
        secret?: string;
        otpauthUrl?: string;
      };
      if (result.status === "password_change_required" && result.challenge) {
        setChallenge(result.challenge);
        setMode("changePassword");
      } else if (result.status === "totp_setup_required" && result.secret && result.otpauthUrl) {
        setTotpSecret(result.secret);
        setTotpUrl(result.otpauthUrl);
        setMode("totp");
      } else if (result.status === "totp_required") {
        setMode("totp");
      } else if (result.status === "ok") {
        navigate(result.role === "admin" ? "/admin" : "/dashboard", { replace: true });
      }
    } catch (error: unknown) {
      setError(error instanceof Error ? error.message : "Login failed.");
    } finally {
      setBusy(false);
    }
  }

  async function submitTotp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const form = new FormData(event.currentTarget);
    try {
      const result = (await apiRequest("/auth/login", {
        loginId,
        password,
        rememberMe,
        totpCode: form.get("totpCode"),
        totpSecret: totpSecret || undefined,
      })) as { status: string; role?: "member" | "admin" };
      if (result.status === "ok") {
        navigate(result.role === "admin" ? "/admin" : "/dashboard", { replace: true });
      }
    } catch (error: unknown) {
      setError(error instanceof Error ? error.message : "TOTP verification failed.");
    } finally {
      setBusy(false);
    }
  }

  async function submitPasswordChange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const form = new FormData(event.currentTarget);
    try {
      const result = (await apiRequest("/auth/change-password", {
        challenge,
        password: form.get("password"),
        confirmPassword: form.get("confirmPassword"),
      })) as { status: string; role?: "member" | "admin" };
      if (result.role === "member") {
        navigate("/dashboard", { replace: true });
        return;
      }
      setMode("login");
      setPassword("");
      setChallenge("");
      setMessage("Password changed. Please log in again.");
    } catch (error: unknown) {
      setError(error instanceof Error ? error.message : "Password change failed.");
    } finally {
      setBusy(false);
    }
  }

  async function submitForgot(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const form = new FormData(event.currentTarget);
    try {
      await apiRequest("/auth/forgot-password", { email: form.get("email") });
      setMessage("If the e-mail is registered, reset links have been sent.");
      setMode("login");
    } catch (error: unknown) {
      setError(error instanceof Error ? error.message : "Unable to send reset links.");
    } finally {
      setBusy(false);
    }
  }

  async function submitReset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!resetToken) return;
    setBusy(true);
    setError("");
    const form = new FormData(event.currentTarget);
    try {
      await apiRequest("/auth/reset-password", {
        token: resetToken,
        password: form.get("password"),
        confirmPassword: form.get("confirmPassword"),
      });
      setMode("login");
      setPassword("");
      setMessage("Password reset successfully. Please log in.");
    } catch (error: unknown) {
      setError(error instanceof Error ? error.message : "Password reset failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="account-page section-shell auth-page">
      <section className="account-card login-card auth-card">
        <p className="eyebrow">{landingContent.loginLabel}</p>
        <h1>
          {mode === "forgot"
            ? "Recover password"
            : mode === "totp"
              ? "Two-factor verification"
              : mode === "changePassword"
                ? "Change password"
                : mode === "reset"
                  ? "Set new password"
                  : landingContent.accountPages.loginTitle}
        </h1>
        {message ? (
          <p className="signup-success" role="status">
            {message}
          </p>
        ) : null}
        {error ? (
          <p className="signup-error" role="alert">
            {error}
          </p>
        ) : null}

        {mode === "login" ? (
          <form className="signup-form login-form" noValidate onSubmit={submitLogin}>
            <FormField id="loginId" label="Login ID">
              <input
                className="form-control"
                id="loginId"
                name="loginId"
                value={loginId}
                onChange={(event) => setLoginId(event.target.value)}
                autoComplete="username"
                required
              />
            </FormField>
            <FormField id="password" label="Password">
              <div className="password-control">
                <input
                  className="form-control"
                  id="password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  autoComplete="current-password"
                  required
                />
                <button
                  className="password-eye"
                  type="button"
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword((visible) => !visible)}
                >
                  {showPassword ? "Hide" : "Show"}
                </button>
              </div>
            </FormField>
            <label className="signup-consent">
              <input
                type="checkbox"
                checked={rememberMe}
                onChange={(event) => setRememberMe(event.target.checked)}
              />
              Remember me
            </label>
            <button className="button button--primary signup-submit" type="submit" disabled={busy}>
              {busy ? "Signing in…" : "Login"}
            </button>
            <button
              className="text-button"
              type="button"
              onClick={() => {
                setError("");
                setMessage("");
                setMode("forgot");
              }}
            >
              Forgot password?
            </button>
          </form>
        ) : null}

        {mode === "totp" ? (
          <form className="signup-form" noValidate onSubmit={submitTotp}>
            {totpUrl ? (
              <p className="login-help">
                Set up your authenticator with this secret: <code>{totpSecret}</code>
              </p>
            ) : null}
            <FormField id="totpCode" label="6-digit TOTP code">
              <input
                className="form-control"
                id="totpCode"
                name="totpCode"
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                autoComplete="one-time-code"
                required
              />
            </FormField>
            <button className="button button--primary signup-submit" type="submit" disabled={busy}>
              Verify
            </button>
          </form>
        ) : null}

        {mode === "changePassword" ? (
          <form className="signup-form" noValidate onSubmit={submitPasswordChange}>
            <FormField id="newPassword" label="New password">
              <input
                className="form-control"
                id="newPassword"
                name="password"
                type="password"
                minLength={8}
                autoComplete="new-password"
                required
              />
            </FormField>
            <FormField id="confirmNewPassword" label="Confirm new password">
              <input
                className="form-control"
                id="confirmNewPassword"
                name="confirmPassword"
                type="password"
                minLength={8}
                autoComplete="new-password"
                required
              />
            </FormField>
            <button className="button button--primary signup-submit" type="submit" disabled={busy}>
              Change password
            </button>
          </form>
        ) : null}

        {mode === "forgot" ? (
          <form className="signup-form" noValidate onSubmit={submitForgot}>
            <FormField id="recoveryEmail" label="Registered e-mail">
              <input
                className="form-control"
                id="recoveryEmail"
                name="email"
                type="email"
                autoComplete="email"
                required
              />
            </FormField>
            <button className="button button--primary signup-submit" type="submit" disabled={busy}>
              Send reset link
            </button>
            <button className="text-button" type="button" onClick={() => setMode("login")}>
              Back to login
            </button>
          </form>
        ) : null}

        {mode === "reset" ? (
          <form className="signup-form" noValidate onSubmit={submitReset}>
            <FormField id="resetPassword" label="New password">
              <input
                className="form-control"
                id="resetPassword"
                name="password"
                type="password"
                minLength={8}
                autoComplete="new-password"
                required
              />
            </FormField>
            <FormField id="resetConfirmPassword" label="Confirm new password">
              <input
                className="form-control"
                id="resetConfirmPassword"
                name="confirmPassword"
                type="password"
                minLength={8}
                autoComplete="new-password"
                required
              />
            </FormField>
            <button className="button button--primary signup-submit" type="submit" disabled={busy}>
              Reset password
            </button>
          </form>
        ) : null}
      </section>
    </main>
  );
}

export function SignupPage({ referralCode, plan }: { referralCode?: string; plan?: string }) {
  const packageName = landingContent.packages.items.find((item) => item.slug === plan)?.name;
  if (referralCode) {
    return <ReferralSignupPage referralCode={referralCode} />;
  }
  const detail = packageName
    ? `${landingContent.accountPages.selectedPackage} ${packageName}. Registration is available only through an active member's referral link.`
    : "Registration is available only through an active member's referral link.";
  return (
    <PageShell
      eyebrow={landingContent.signupLabel}
      title={landingContent.accountPages.signupTitle}
      detail={detail}
    />
  );
}

type ReferralState =
  | { status: "loading" }
  | { status: "invalid"; message: string }
  | { status: "ready"; sponsorName: string; allowedEmailDomains: string[] }
  | { status: "complete"; userId: string; emailDelivery: "sent" | "simulated" | "failed" };

function getApiErrorMessage(value: unknown, fallback: string): string {
  if (
    typeof value === "object" &&
    value !== null &&
    "error" in value &&
    typeof value.error === "object" &&
    value.error !== null &&
    "message" in value.error &&
    typeof value.error.message === "string"
  ) {
    return value.error.message;
  }
  return fallback;
}

function isReferralResponse(
  value: unknown,
): value is { fullName: string; allowedEmailDomains: string[] } {
  return (
    typeof value === "object" &&
    value !== null &&
    "fullName" in value &&
    typeof value.fullName === "string" &&
    "allowedEmailDomains" in value &&
    Array.isArray(value.allowedEmailDomains) &&
    value.allowedEmailDomains.every((domain) => typeof domain === "string")
  );
}

function ReferralSignupPage({ referralCode }: { referralCode: string }) {
  const [referral, setReferral] = useState<ReferralState>({ status: "loading" });
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const submittingRef = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000/api";
    fetch(`${apiUrl.replace(/\/$/, "")}/auth/referrals/${encodeURIComponent(referralCode)}`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        const result: unknown = await response.json();
        if (!response.ok) {
          throw new Error(getApiErrorMessage(result, "This referral link is invalid or inactive."));
        }
        if (!isReferralResponse(result)) {
          throw new Error("Unable to validate this referral link.");
        }
        return result;
      })
      .then((result) =>
        setReferral({
          status: "ready",
          sponsorName: result.fullName,
          allowedEmailDomains: result.allowedEmailDomains,
        }),
      )
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }
        setReferral({
          status: "invalid",
          message:
            error instanceof Error ? error.message : "Unable to validate this referral link.",
        });
      });

    return () => controller.abort();
  }, [referralCode]);

  async function submitRegistration(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current || referral.status !== "ready") {
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    setErrorMessage("");
    setFieldErrors({});

    const formData = new FormData(event.currentTarget);
    const input = {
      referralCode,
      fullName: formData.get("fullName"),
      mobile: formData.get("mobile"),
      email: formData.get("email"),
      password: formData.get("password"),
      confirmPassword: formData.get("confirmPassword"),
      termsConsent: formData.get("termsConsent") === "on",
    };
    const parsed = createRegistrationSchema(referral.allowedEmailDomains).safeParse(input);
    if (!parsed.success) {
      const errors: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const field = issue.path[0];
        if (typeof field === "string" && !errors[field]) {
          errors[field] = issue.message;
        }
      }
      setFieldErrors(errors);
      setSubmitting(false);
      submittingRef.current = false;
      return;
    }

    try {
      const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000/api";
      const response = await fetch(`${apiUrl.replace(/\/$/, "")}/auth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data),
      });
      const result: unknown = await response.json();
      if (!response.ok) {
        throw new Error(getApiErrorMessage(result, "Registration failed. Please try again."));
      }
      if (
        typeof result !== "object" ||
        result === null ||
        !("userId" in result) ||
        typeof result.userId !== "string" ||
        !("emailDelivery" in result) ||
        !["sent", "simulated", "failed"].includes(String(result.emailDelivery))
      ) {
        throw new Error("Registration completed but the confirmation response was invalid.");
      }
      const emailDelivery = result.emailDelivery;
      if (emailDelivery !== "sent" && emailDelivery !== "simulated" && emailDelivery !== "failed") {
        throw new Error("Registration completed but the confirmation response was invalid.");
      }
      setReferral({
        status: "complete",
        userId: result.userId,
        emailDelivery,
      });
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Registration failed. Please try again.",
      );
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <main className="account-page section-shell auth-page">
      <section className="account-card signup-card auth-card">
        <p className="eyebrow">{landingContent.signupLabel}</p>
        <h1>{landingContent.accountPages.signupTitle}</h1>
        {referral.status === "loading" ? <p role="status">Checking referral link…</p> : null}
        {referral.status === "invalid" ? (
          <p className="signup-error" role="alert">
            {referral.message}
          </p>
        ) : null}
        {referral.status === "ready" ? (
          <>
            <p className="signup-sponsor">Referred by {referral.sponsorName}</p>
            <form className="signup-form" noValidate onSubmit={submitRegistration}>
              <FormField id="fullName" label="Full Name" error={fieldErrors.fullName}>
                <input
                  className="form-control"
                  id="fullName"
                  name="fullName"
                  autoComplete="name"
                  required
                />
              </FormField>
              <FormField id="mobile" label="Mobile" error={fieldErrors.mobile}>
                <div className="signup-mobile">
                  <span aria-hidden="true">+91</span>
                  <input
                    className="form-control"
                    id="mobile"
                    name="mobile"
                    type="tel"
                    inputMode="numeric"
                    pattern="[6-9][0-9]{9}"
                    maxLength={10}
                    autoComplete="tel-national"
                    aria-label="10-digit Indian mobile number"
                    required
                  />
                </div>
              </FormField>
              <FormField id="email" label="E-mail" error={fieldErrors.email}>
                <input
                  className="form-control"
                  id="email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  required
                />
              </FormField>
              <FormField id="password" label="Password" error={fieldErrors.password}>
                <input
                  className="form-control"
                  id="password"
                  name="password"
                  type="password"
                  minLength={8}
                  autoComplete="new-password"
                  required
                />
              </FormField>
              <FormField
                id="confirmPassword"
                label="Confirm Password"
                error={fieldErrors.confirmPassword}
              >
                <input
                  className="form-control"
                  id="confirmPassword"
                  name="confirmPassword"
                  type="password"
                  minLength={8}
                  autoComplete="new-password"
                  required
                />
              </FormField>
              <div className="signup-consent">
                <input id="termsConsent" name="termsConsent" type="checkbox" required />
                <label htmlFor="termsConsent">
                  I agree to the Terms and Conditions and Privacy Policy.
                </label>
              </div>
              {fieldErrors.termsConsent ? (
                <p className="signup-error" role="alert">
                  {fieldErrors.termsConsent}
                </p>
              ) : null}
              {errorMessage ? (
                <p className="signup-error" role="alert">
                  {errorMessage}
                </p>
              ) : null}
              <button
                className="button button--primary signup-submit"
                type="submit"
                disabled={submitting}
              >
                {submitting ? "Creating account…" : "Sign Up"}
              </button>
            </form>
          </>
        ) : null}
        {referral.status === "complete" ? (
          <div className="signup-success" role="status">
            <p>Your registration is complete. Your User ID is:</p>
            <strong>{referral.userId}</strong>
            {referral.emailDelivery === "failed" ? (
              <p className="signup-error">We could not e-mail your User ID. Please save it now.</p>
            ) : referral.emailDelivery === "simulated" ? (
              <p>Development mode: e-mail delivery is simulated. Save your User ID.</p>
            ) : (
              <p>Your User ID was also e-mailed to you.</p>
            )}
          </div>
        ) : null}
        <Link className="button button--primary signup-home" to="/">
          {landingContent.accountHomeLabel}
        </Link>
      </section>
    </main>
  );
}

export function NotFoundPage() {
  return (
    <PageShell
      eyebrow={landingContent.accountPages.notFoundEyebrow}
      title={landingContent.accountPages.notFoundTitle}
      detail={landingContent.accountPages.notFoundDescription}
    />
  );
}
