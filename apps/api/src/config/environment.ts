import { z } from "zod";
import { parseRegistrationEmailDomains } from "@learn2trades/shared";

const environmentSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  FRONTEND_URL: z.url().default("http://localhost:3000"),
  REGISTRATION_ALLOWED_EMAIL_DOMAINS: z
    .string()
    .default("gmail.com,yahoo.com,hotmail.com,outlook.com")
    .refine((value) => {
      try {
        parseRegistrationEmailDomains(value);
        return true;
      } catch {
        return false;
      }
    }, "must be a comma-separated list of e-mail domains"),
  DATABASE_URL: z.string().min(1),
  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_REFRESH_SECRET: z.string().min(32),
});

export function validateEnvironment(environment: NodeJS.ProcessEnv) {
  const parsed = environmentSchema.safeParse(environment);
  if (!parsed.success) {
    const invalidKeys = parsed.error.issues.map((issue) => issue.path.join(".")).join(", ");
    throw new Error(`Invalid environment configuration: ${invalidKeys}`);
  }
  return parsed.data;
}
