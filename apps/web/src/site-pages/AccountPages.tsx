import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { createRegistrationSchema } from "@learn2trades/shared";
import { FormField } from "../components/ui/FormField";
import { landingContent } from "../content/landing";

function PageShell({ eyebrow, title, detail }: { eyebrow: string; title: string; detail: string }) {
  return (
    <main className="account-page section-shell">
      <div className="account-card">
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

export function LoginPage() {
  return (
    <PageShell
      eyebrow={landingContent.loginLabel}
      title={landingContent.accountPages.loginTitle}
      detail={landingContent.accountPages.loginDescription}
    />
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
    <main className="account-page section-shell">
      <section className="account-card signup-card">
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
