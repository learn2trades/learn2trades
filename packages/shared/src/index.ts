import { z } from "zod";

export const healthResponseSchema = z.object({
  status: z.literal("ok"),
  service: z.string().min(1),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;

export const DEFAULT_REGISTRATION_EMAIL_DOMAINS = [
  "gmail.com",
  "yahoo.com",
  "hotmail.com",
  "outlook.com",
] as const;

export function parseRegistrationEmailDomains(value?: string): string[] {
  const domains =
    value === undefined
      ? [...DEFAULT_REGISTRATION_EMAIL_DOMAINS]
      : value.split(",").map((domain) => domain.trim().toLowerCase());
  if (
    domains.length === 0 ||
    domains.some((domain) => !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(domain))
  ) {
    throw new Error("REGISTRATION_ALLOWED_EMAIL_DOMAINS must be a comma-separated domain list");
  }
  return [...new Set(domains)];
}

export function createRegistrationSchema(
  allowedEmailDomains: readonly string[] = DEFAULT_REGISTRATION_EMAIL_DOMAINS,
) {
  return z
    .object({
      referralCode: z
        .string()
        .regex(
          /^(?=.*\d)[a-z0-9]{7}$/,
          "Referral code must be seven lowercase letters or digits and include a digit",
        ),
      fullName: z.string().trim().min(1, "Full Name is required").max(160, "Full Name is too long"),
      mobile: z
        .string()
        .regex(/^[6-9]\d{9}$/, "Enter a 10-digit Indian mobile number starting with 6–9"),
      email: z
        .string()
        .trim()
        .toLowerCase()
        .email("Enter a valid e-mail address")
        .max(254, "E-mail address is too long")
        .refine(
          (email) => allowedEmailDomains.includes(email.split("@").at(-1) ?? ""),
          `E-mail must use one of these domains: ${allowedEmailDomains.join(", ")}`,
        ),
      password: z.string().min(8, "Password must be at least 8 characters"),
      confirmPassword: z.string().min(1, "Confirm Password is required"),
      termsConsent: z.literal(true, { error: "You must consent to the Terms and Conditions" }),
    })
    .refine((fields) => fields.password === fields.confirmPassword, {
      path: ["confirmPassword"],
      message: "Passwords do not match",
    });
}

export const registrationSchema = createRegistrationSchema();
export type RegistrationInput = z.infer<typeof registrationSchema>;
