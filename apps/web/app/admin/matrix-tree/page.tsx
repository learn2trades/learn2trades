import { headers } from "next/headers";
import { redirect } from "next/navigation";
import ClientPage from "./ClientPage";

export const dynamic = "force-dynamic";

function isSession(value: unknown): value is { role: "member" | "admin" } {
  return (
    typeof value === "object" &&
    value !== null &&
    "role" in value &&
    (value.role === "member" || value.role === "admin")
  );
}

export default async function AdminMatrixTreeRoute() {
  const requestHeaders = await headers();
  const cookie = requestHeaders.get("cookie");
  if (!cookie) redirect("/login");

  const apiBase = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000/api").replace(
    /\/$/,
    "",
  );
  const sessionResponse = await fetch(`${apiBase}/auth/me`, {
    headers: { cookie },
    cache: "no-store",
  });
  if (sessionResponse.status === 401) redirect("/login");
  if (!sessionResponse.ok) {
    throw new Error(`Unable to verify admin access (${sessionResponse.status})`);
  }
  const session: unknown = await sessionResponse.json();
  if (!isSession(session)) {
    throw new Error("The authentication service returned an invalid session");
  }
  if (session.role !== "admin") redirect("/dashboard");

  return <ClientPage />;
}
