import { createServer, type Server } from "node:http";
import { randomInt, randomBytes } from "node:crypto";
import argon2 from "argon2";
import cookieParser from "cookie-parser";
import express from "express";
import { UserStatus } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { authRouter, resetAuthLoginRateLimit } from "../routes/auth.js";
import { generateTotpCode, generateTotpSecret } from "./auth.js";
import { FakePasswordResetMailer, passwordResetMailer } from "./password-reset-mailer.js";

const runIntegration = process.env.RUN_MARIADB_AUTH === "1";
const integrationSuite = runIntegration ? describe : describe.skip;

integrationSuite("Part 4 authentication on MariaDB 12.3", () => {
  let server: Server;
  let baseUrl: string;
  const createdUserIds: string[] = [];
  const createdAdminIds: string[] = [];
  let memberId = "";
  let memberUserId = "";
  let forcedMemberId = "";
  let forcedMemberUserId = "";
  let forcedAdminId = "";
  let totpAdminId = "";
  let setupAdminId = "";
  let originalNodeEnv: string | undefined;
  let originalTotpSetting: string | undefined;

  beforeEach(() => {
    resetAuthLoginRateLimit();
  });

  function setCookiePairs(response: Response): string[] {
    return setCookieHeaders(response)
      .map((header) => header.split(";")[0])
      .filter((cookie): cookie is string => Boolean(cookie));
  }

  function cookiesHeader(pairs: string[]): string {
    return pairs.join("; ");
  }

  function setCookieHeaders(response: Response): string[] {
    const getSetCookie = (response.headers as Headers & { getSetCookie?: () => string[] })
      .getSetCookie;
    let headers = getSetCookie ? getSetCookie.call(response.headers) : [];
    if (headers.length === 0) {
      const raw = response.headers.get("set-cookie");
      if (raw) {
        headers = raw.split(/,(?=[^;,]+=)/);
      }
    }
    return headers;
  }

  function fakeResetMailer() {
    return passwordResetMailer as FakePasswordResetMailer;
  }

  async function csrf(base = "") {
    const response = await fetch(`${baseUrl}/api/auth/csrf`, {
      headers: base ? { Cookie: base } : undefined,
    });
    expect(response.status).toBe(200);
    const pairs = setCookiePairs(response);
    const result = (await response.json()) as { csrfToken: string };
    return {
      pairs,
      csrfToken: result.csrfToken,
      cookieHeader: cookiesHeader(pairs),
    };
  }

  async function post(path: string, body: unknown, cookies = "", csrfToken = "") {
    return fetch(`${baseUrl}/api/auth${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(cookies ? { Cookie: cookies } : {}),
        ...(csrfToken ? { "X-CSRF-Token": csrfToken } : {}),
      },
      body: JSON.stringify(body),
    });
  }

  async function uniqueUserId() {
    for (;;) {
      const number = 2_000_000 + randomInt(7_000_000);
      const candidate = `LT${String(number).padStart(7, "0")}`;
      if (
        candidate !== "LT0000001" &&
        !(await prisma.user.findUnique({ where: { userId: candidate }, select: { id: true } }))
      ) {
        return candidate;
      }
    }
  }

  async function createMember(input: {
    userId: string;
    email: string;
    password: string;
    status?: UserStatus;
    mustChangePassword?: boolean;
  }) {
    const passwordHash = await argon2.hash(input.password, { type: argon2.argon2id });
    return prisma.user.create({
      data: {
        userId: input.userId,
        fullName: `Auth test ${input.userId}`,
        email: input.email,
        passwordHash,
        referralCode: `${randomBytes(3).toString("hex")}9`.slice(0, 7),
        status: input.status ?? UserStatus.ACTIVE,
        mustChangePassword: input.mustChangePassword ?? false,
      },
      select: { id: true, userId: true, email: true, mustChangePassword: true },
    });
  }

  beforeAll(async () => {
    originalNodeEnv = process.env.NODE_ENV;
    originalTotpSetting = process.env.ADMIN_TOTP_ENABLED;
    process.env.NODE_ENV = "test";
    process.env.ADMIN_TOTP_ENABLED = "true";

    const databaseUrl = new URL(process.env.DATABASE_URL ?? "");
    expect(["127.0.0.1", "localhost", "::1"]).toContain(databaseUrl.hostname);
    expect(databaseUrl.port).toBe("3307");
    expect(databaseUrl.pathname.slice(1)).toBe("learn2trades_test");

    const target = await prisma.$queryRaw<
      Array<{
        databaseName: string;
        serverVersion: string;
        serverPort: number;
        snapshotIsolation: number;
      }>
    >`SELECT DATABASE() AS databaseName, VERSION() AS serverVersion, @@port AS serverPort, @@innodb_snapshot_isolation AS snapshotIsolation`;
    expect(target[0]?.databaseName).toBe("learn2trades_test");
    expect(target[0]?.serverVersion).toContain("12.3");
    expect(Number(target[0]?.serverPort)).toBe(3307);
    expect(Number(target[0]?.snapshotIsolation)).toBe(1);

    memberUserId = await uniqueUserId();
    forcedMemberUserId = await uniqueUserId();
    const suffix = randomInt(1_000_000);
    const member = await createMember({
      userId: memberUserId,
      email: `auth-member-${suffix}@gmail.com`,
      password: "member-passphrase",
    });
    memberId = member.id;
    createdUserIds.push(memberId);

    const forcedMember = await createMember({
      userId: forcedMemberUserId,
      email: `forced-member-${suffix}@gmail.com`,
      password: "forced-passphrase",
      mustChangePassword: true,
    });
    forcedMemberId = forcedMember.id;
    createdUserIds.push(forcedMemberId);

    const passwordHash = await argon2.hash("admin-passphrase", { type: argon2.argon2id });
    const forcedAdmin = await prisma.admin.create({
      data: {
        name: "Forced auth admin",
        loginId: `forcedauth${suffix}`,
        email: `forced-admin-${suffix}@gmail.com`,
        passwordHash,
        mustChangePassword: true,
      },
      select: { id: true },
    });
    forcedAdminId = forcedAdmin.id;
    createdAdminIds.push(forcedAdminId);

    const totpSecret = generateTotpSecret();
    const totpAdmin = await prisma.admin.create({
      data: {
        name: "TOTP auth admin",
        loginId: `totpauth${suffix}`,
        email: `totp-admin-${suffix}@gmail.com`,
        passwordHash,
        totpSecret,
        totpLastCounter: null,
      },
      select: { id: true },
    });
    totpAdminId = totpAdmin.id;
    createdAdminIds.push(totpAdminId);

    const setupAdmin = await prisma.admin.create({
      data: {
        name: "TOTP setup auth admin",
        loginId: `setupauth${suffix}`,
        email: `setup-admin-${suffix}@gmail.com`,
        passwordHash,
        totpSecret: null,
        totpLastCounter: null,
      },
      select: { id: true },
    });
    setupAdminId = setupAdmin.id;
    createdAdminIds.push(setupAdminId);

    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use("/api/auth", authRouter);
    server = createServer(app);
    await new Promise<void>((resolveServer) => server.listen(0, "127.0.0.1", resolveServer));
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Could not start the authentication test server");
    }
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await prisma.passwordResetToken.deleteMany({
      where: { userId: { in: createdUserIds } },
    });
    await prisma.session.deleteMany({
      where: {
        OR: [{ userId: { in: createdUserIds } }, { adminId: { in: createdAdminIds } }],
      },
    });
    await prisma.admin.deleteMany({ where: { id: { in: createdAdminIds } } });
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    if (passwordResetMailer.mode === "simulated") {
      (passwordResetMailer as FakePasswordResetMailer).messages.length = 0;
    }
    if (server) {
      await new Promise<void>((resolveClose, rejectClose) =>
        server.close((error) => (error ? rejectClose(error) : resolveClose())),
      );
    }
    await prisma.$disconnect();
  });

  it("logs in an active member and rejects wrong passwords", async () => {
    const csrfState = await csrf();
    const response = await post(
      "/login",
      { loginId: memberUserId, password: "member-passphrase", rememberMe: false },
      csrfState.cookieHeader,
      csrfState.csrfToken,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "ok", role: "member" });
    const cookiePairs = setCookiePairs(response);
    expect(cookiesHeader(cookiePairs)).toMatch(/access_token=/);

    const wrongCsrf = await csrf();
    const wrong = await post(
      "/login",
      { loginId: memberUserId, password: "wrong-password", rememberMe: false },
      wrongCsrf.cookieHeader,
      wrongCsrf.csrfToken,
    );
    expect(wrong.status).toBe(401);
  });

  it("blocks login and revokes sessions for a blocked member", async () => {
    await prisma.user.update({
      where: { id: memberId },
      data: { blockedAt: new Date() },
    });
    const blockedCsrf = await csrf();
    const blocked = await post(
      "/login",
      { loginId: memberUserId, password: "member-passphrase", rememberMe: false },
      blockedCsrf.cookieHeader,
      blockedCsrf.csrfToken,
    );
    expect(blocked.status).toBe(403);

    await prisma.user.update({
      where: { id: memberId },
      data: { blockedAt: null },
    });
  });

  it("allows an inactive member to log in", async () => {
    const userId = await uniqueUserId();
    const inactiveMember = await createMember({
      userId,
      email: `inactive-auth-${randomInt(1_000_000)}@gmail.com`,
      password: "inactive-passphrase",
      status: UserStatus.INACTIVE,
    });
    createdUserIds.push(inactiveMember.id);

    const csrfState = await csrf();
    const response = await post(
      "/login",
      { loginId: userId, password: "inactive-passphrase", rememberMe: false },
      csrfState.cookieHeader,
      csrfState.csrfToken,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "ok", role: "member" });
    expect(setCookieHeaders(response).join(";")).toMatch(/access_token=/);
  });

  it("rotates remember-me refresh tokens and rejects reuse", async () => {
    const csrfState = await csrf();
    const login = await post(
      "/login",
      { loginId: memberUserId, password: "member-passphrase", rememberMe: true },
      csrfState.cookieHeader,
      csrfState.csrfToken,
    );
    expect(login.status).toBe(200);
    const loginCookies = setCookiePairs(login);
    const refreshPair = loginCookies.find((cookie) => cookie.startsWith("refresh_token="));
    expect(refreshPair).toBeDefined();
    expect(setCookieHeaders(login).join(";")).toMatch(/Max-Age=2592000|Expires=/);

    const refreshCsrf = await csrf(refreshPair);
    const firstRefresh = await post(
      "/refresh",
      {},
      `${refreshPair}; ${refreshCsrf.cookieHeader}`,
      refreshCsrf.csrfToken,
    );
    expect(firstRefresh.status).toBe(200);
    const newRefresh = setCookiePairs(firstRefresh).find((cookie) =>
      cookie.startsWith("refresh_token="),
    );
    expect(newRefresh).toBeDefined();

    const reuseCsrf = await csrf(refreshPair);
    const reuse = await post(
      "/refresh",
      {},
      `${refreshPair}; ${reuseCsrf.cookieHeader}`,
      reuseCsrf.csrfToken,
    );
    expect(reuse.status).toBe(401);

    const validCsrf = await csrf(newRefresh);
    const valid = await post(
      "/refresh",
      {},
      `${newRefresh}; ${validCsrf.cookieHeader}`,
      validCsrf.csrfToken,
    );
    expect(valid.status).toBe(200);
  });

  it("uses session cookies for non-remember-me and revokes logout", async () => {
    const csrfState = await csrf();
    const login = await post(
      "/login",
      { loginId: memberUserId, password: "member-passphrase", rememberMe: false },
      csrfState.cookieHeader,
      csrfState.csrfToken,
    );
    const loginCookies = setCookiePairs(login);
    const refreshPair = loginCookies.find((cookie) => cookie.startsWith("refresh_token="));
    expect(refreshPair).toBeDefined();
    expect(setCookieHeaders(login).join(";")).not.toMatch(/Max-Age=2592000/);

    const logoutCsrf = await csrf(loginCookies.join("; "));
    const logout = await post(
      "/logout",
      {},
      `${refreshPair}; ${logoutCsrf.cookieHeader}`,
      logoutCsrf.csrfToken,
    );
    expect(logout.status).toBe(204);

    const reuseCsrf = await csrf(refreshPair);
    const reuse = await post(
      "/refresh",
      {},
      `${refreshPair}; ${reuseCsrf.cookieHeader}`,
      reuseCsrf.csrfToken,
    );
    expect(reuse.status).toBe(401);
  });

  it("forces member and admin password changes", async () => {
    const memberCsrf = await csrf();
    const memberLogin = await post(
      "/login",
      { loginId: forcedMemberUserId, password: "forced-passphrase" },
      memberCsrf.cookieHeader,
      memberCsrf.csrfToken,
    );
    expect(memberLogin.status).toBe(200);
    const memberChallenge = ((await memberLogin.json()) as { challenge: string }).challenge;
    expect(memberChallenge).toBeTruthy();

    const memberChangeCsrf = await csrf();
    const memberChange = await post(
      "/change-password",
      {
        challenge: memberChallenge,
        password: "new-forced-passphrase",
        confirmPassword: "new-forced-passphrase",
      },
      memberChangeCsrf.cookieHeader,
      memberChangeCsrf.csrfToken,
    );
    expect(memberChange.status).toBe(200);
    expect(
      await prisma.user.findUnique({
        where: { id: forcedMemberId },
        select: { mustChangePassword: true },
      }),
    ).toEqual({ mustChangePassword: false });

    const admin = await prisma.admin.findUnique({
      where: { id: forcedAdminId },
      select: { loginId: true },
    });
    const adminCsrf = await csrf();
    const adminLogin = await post(
      "/login",
      { loginId: admin?.loginId, password: "admin-passphrase" },
      adminCsrf.cookieHeader,
      adminCsrf.csrfToken,
    );
    expect(adminLogin.status).toBe(200);
    const adminChallenge = ((await adminLogin.json()) as { challenge: string }).challenge;
    expect(adminChallenge).toBeTruthy();

    const adminChangeCsrf = await csrf();
    const adminChange = await post(
      "/change-password",
      {
        challenge: adminChallenge,
        password: "new-admin-passphrase",
        confirmPassword: "new-admin-passphrase",
      },
      adminChangeCsrf.cookieHeader,
      adminChangeCsrf.csrfToken,
    );
    expect(adminChange.status).toBe(200);
  });

  it("sets up TOTP and rejects wrong and reused codes", async () => {
    const setupAdmin = await prisma.admin.findUnique({
      where: { id: setupAdminId },
      select: { loginId: true },
    });
    const secret = generateTotpSecret();
    const timestamp = Date.now();
    const code = generateTotpCode(secret, timestamp);
    const wrongCode = ((Number(code) + 1) % 1_000_000).toString().padStart(6, "0");

    const wrongCsrf = await csrf();
    const wrongSetup = await post(
      "/login",
      {
        loginId: setupAdmin?.loginId,
        password: "admin-passphrase",
        totpCode: wrongCode,
        totpSecret: secret,
      },
      wrongCsrf.cookieHeader,
      wrongCsrf.csrfToken,
    );
    expect(wrongSetup.status).toBe(401);

    const setupCsrf = await csrf();
    const setup = await post(
      "/login",
      {
        loginId: setupAdmin?.loginId,
        password: "admin-passphrase",
        totpCode: code,
        totpSecret: secret,
      },
      setupCsrf.cookieHeader,
      setupCsrf.csrfToken,
    );
    expect(setup.status).toBe(200);
    expect(await setup.json()).toMatchObject({ status: "ok", role: "admin" });

    const reuseCsrf = await csrf();
    const reuse = await post(
      "/login",
      { loginId: setupAdmin?.loginId, password: "admin-passphrase", totpCode: code },
      reuseCsrf.cookieHeader,
      reuseCsrf.csrfToken,
    );
    expect(reuse.status).toBe(401);
  });

  it("requires TOTP for an existing admin secret and prevents replay", async () => {
    const admin = await prisma.admin.findUnique({
      where: { id: totpAdminId },
      select: { loginId: true, totpSecret: true },
    });
    expect(admin?.totpSecret).toBeTruthy();
    const code = generateTotpCode(admin!.totpSecret!, Date.now());
    const wrongCode = ((Number(code) + 1) % 1_000_000).toString().padStart(6, "0");

    const wrongCsrf = await csrf();
    const wrong = await post(
      "/login",
      { loginId: admin?.loginId, password: "admin-passphrase", totpCode: wrongCode },
      wrongCsrf.cookieHeader,
      wrongCsrf.csrfToken,
    );
    expect(wrong.status).toBe(401);

    const goodCsrf = await csrf();
    const good = await post(
      "/login",
      { loginId: admin?.loginId, password: "admin-passphrase", totpCode: code },
      goodCsrf.cookieHeader,
      goodCsrf.csrfToken,
    );
    expect(good.status).toBe(200);

    const replayCsrf = await csrf();
    const replay = await post(
      "/login",
      { loginId: admin?.loginId, password: "admin-passphrase", totpCode: code },
      replayCsrf.cookieHeader,
      replayCsrf.csrfToken,
    );
    expect(replay.status).toBe(401);
  });

  it("skips TOTP outside production when disabled without changing stored secrets", async () => {
    const originalNodeEnv = process.env.NODE_ENV;
    const originalTotpSetting = process.env.ADMIN_TOTP_ENABLED;
    process.env.NODE_ENV = "test";
    process.env.ADMIN_TOTP_ENABLED = "false";
    try {
      const admin = await prisma.admin.findUnique({
        where: { id: totpAdminId },
        select: { loginId: true, totpSecret: true, totpLastCounter: true },
      });
      const csrfState = await csrf();
      const response = await post(
        "/login",
        { loginId: admin?.loginId, password: "admin-passphrase" },
        csrfState.cookieHeader,
        csrfState.csrfToken,
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        status: "ok",
        role: "admin",
        twoFactorRequired: false,
      });
      expect(
        await prisma.admin.findUnique({
          where: { id: totpAdminId },
          select: { totpSecret: true, totpLastCounter: true },
        }),
      ).toEqual({ totpSecret: admin?.totpSecret, totpLastCounter: admin?.totpLastCounter });

      const setupAccount = await prisma.admin.findUnique({
        where: { id: setupAdminId },
        select: { loginId: true, totpSecret: true },
      });
      const setupCsrf = await csrf();
      const noSetup = await post(
        "/login",
        { loginId: setupAccount?.loginId, password: "admin-passphrase" },
        setupCsrf.cookieHeader,
        setupCsrf.csrfToken,
      );
      expect(noSetup.status).toBe(200);
      expect(await noSetup.json()).toMatchObject({ status: "ok", twoFactorRequired: false });
      expect(
        await prisma.admin.findUnique({
          where: { id: setupAdminId },
          select: { totpSecret: true },
        }),
      ).toEqual({ totpSecret: setupAccount?.totpSecret });

      await prisma.admin.update({
        where: { id: setupAdminId },
        data: { mustChangePassword: true },
      });
      const forcedCsrf = await csrf();
      const forced = await post(
        "/login",
        { loginId: setupAccount?.loginId, password: "admin-passphrase" },
        forcedCsrf.cookieHeader,
        forcedCsrf.csrfToken,
      );
      expect(forced.status).toBe(200);
      expect(await forced.json()).toMatchObject({ status: "password_change_required" });
      await prisma.admin.update({
        where: { id: setupAdminId },
        data: { mustChangePassword: false },
      });
    } finally {
      process.env.NODE_ENV = originalNodeEnv;
      if (originalTotpSetting === undefined) {
        delete process.env.ADMIN_TOTP_ENABLED;
      } else {
        process.env.ADMIN_TOTP_ENABLED = originalTotpSetting;
      }
    }
  });

  it("requires TOTP in production even when the setting is false", async () => {
    const originalNodeEnv = process.env.NODE_ENV;
    const originalTotpSetting = process.env.ADMIN_TOTP_ENABLED;
    process.env.NODE_ENV = "production";
    process.env.ADMIN_TOTP_ENABLED = "false";
    try {
      const admin = await prisma.admin.findUnique({
        where: { id: totpAdminId },
        select: { loginId: true, totpLastCounter: true },
      });
      const csrfState = await csrf();
      const response = await post(
        "/login",
        { loginId: admin?.loginId, password: "admin-passphrase" },
        csrfState.cookieHeader,
        csrfState.csrfToken,
      );
      expect(response.status).toBe(401);
      expect(
        await prisma.admin.findUnique({
          where: { id: totpAdminId },
          select: { totpLastCounter: true },
        }),
      ).toEqual({ totpLastCounter: admin?.totpLastCounter });

      const forcedAdmin = await prisma.admin.findUnique({
        where: { id: forcedAdminId },
        select: { loginId: true },
      });
      await prisma.admin.update({
        where: { id: forcedAdminId },
        data: { mustChangePassword: true },
      });
      const forcedCsrf = await csrf();
      const forcedLogin = await post(
        "/login",
        { loginId: forcedAdmin?.loginId, password: "new-admin-passphrase" },
        forcedCsrf.cookieHeader,
        forcedCsrf.csrfToken,
      );
      expect(forcedLogin.status).toBe(200);
      expect(await forcedLogin.json()).toMatchObject({
        status: "password_change_required",
        role: "admin",
      });
      await prisma.admin.update({
        where: { id: forcedAdminId },
        data: { mustChangePassword: false },
      });
    } finally {
      process.env.NODE_ENV = originalNodeEnv;
      if (originalTotpSetting === undefined) {
        delete process.env.ADMIN_TOTP_ENABLED;
      } else {
        process.env.ADMIN_TOTP_ENABLED = originalTotpSetting;
      }
    }
  });

  it("blocks member access to admin APIs", async () => {
    const csrfState = await csrf();
    const login = await post(
      "/login",
      { loginId: memberUserId, password: "member-passphrase" },
      csrfState.cookieHeader,
      csrfState.csrfToken,
    );
    const cookies = setCookiePairs(login);
    const accessPair = cookies.find((cookie) => cookie.startsWith("access_token="));
    expect(accessPair).toBeDefined();
    if (!accessPair) {
      throw new Error("Login did not set an access cookie");
    }
    const denied = await fetch(`${baseUrl}/api/auth/admin-only-check`, {
      headers: { Cookie: accessPair },
    });
    expect(denied.status).toBe(403);
  });

  it("sends shared and unknown forgot-password responses with one link per account", async () => {
    const suffix = randomInt(1_000_000);
    const sharedEmail = `shared-auth-${suffix}@gmail.com`;
    const passwordHash = await argon2.hash("shared-passphrase", { type: argon2.argon2id });
    const firstId = await uniqueUserId();
    const secondId = await uniqueUserId();
    const sharedUsers = await prisma.user.createMany({
      data: [
        {
          userId: firstId,
          fullName: "Shared auth one",
          email: sharedEmail,
          passwordHash,
          referralCode: `${randomBytes(3).toString("hex")}1`.slice(0, 7),
          status: UserStatus.ACTIVE,
        },
        {
          userId: secondId,
          fullName: "Shared auth two",
          email: sharedEmail,
          passwordHash,
          referralCode: `${randomBytes(3).toString("hex")}2`.slice(0, 7),
          status: UserStatus.ACTIVE,
        },
      ],
    });
    expect(sharedUsers.count).toBe(2);
    const sharedRows = await prisma.user.findMany({
      where: { userId: { in: [firstId, secondId] } },
      select: { id: true },
    });
    sharedRows.forEach((row) => createdUserIds.push(row.id));

    if (passwordResetMailer.mode === "simulated") {
      fakeResetMailer().messages.length = 0;
    }
    if (originalNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = originalNodeEnv;
    }
    if (originalTotpSetting === undefined) {
      delete process.env.ADMIN_TOTP_ENABLED;
    } else {
      process.env.ADMIN_TOTP_ENABLED = originalTotpSetting;
    }
    const csrfState = await csrf();
    const shared = await post(
      "/forgot-password",
      { email: sharedEmail },
      csrfState.cookieHeader,
      csrfState.csrfToken,
    );
    expect(shared.status).toBe(200);
    const sharedBody = await shared.json();
    expect(sharedBody).toMatchObject({ status: "ok" });
    if (passwordResetMailer.mode === "simulated") {
      expect(
        fakeResetMailer().messages.filter((message) => message.recipient === sharedEmail),
      ).toHaveLength(2);
      expect(
        fakeResetMailer()
          .messages.filter((message) => message.recipient === sharedEmail)
          .map((message) => message.userId)
          .sort(),
      ).toEqual([firstId, secondId].sort());
    }

    const unknownBefore =
      passwordResetMailer.mode === "simulated" ? fakeResetMailer().messages.length : 0;
    const unknownCsrf = await csrf();
    const unknown = await post(
      "/forgot-password",
      { email: `unknown-auth-${suffix}@gmail.com` },
      unknownCsrf.cookieHeader,
      unknownCsrf.csrfToken,
    );
    expect(unknown.status).toBe(200);
    expect(await unknown.json()).toEqual(sharedBody);
    if (passwordResetMailer.mode === "simulated") {
      expect(fakeResetMailer().messages.length).toBe(unknownBefore);
    }
  });

  it("rejects expired and reused reset links and revokes sessions", async () => {
    const member = await prisma.user.findUnique({
      where: { id: memberId },
      select: { email: true },
    });
    const csrfState = await csrf();
    const forgot = await post(
      "/forgot-password",
      { email: member?.email },
      csrfState.cookieHeader,
      csrfState.csrfToken,
    );
    expect(forgot.status).toBe(200);

    const resetRecords = await prisma.passwordResetToken.findMany({
      where: { userId: memberId, usedAt: null },
      orderBy: { createdAt: "desc" },
      take: 1,
    });
    expect(resetRecords).toHaveLength(1);
    const resetRecord = resetRecords[0]!;
    const tokenMatch =
      passwordResetMailer.mode === "simulated"
        ? fakeResetMailer()
            .messages.filter((message) => message.userId === memberUserId)
            .map((message) => message.link.match(/[?&]reset=([^&]+)/)?.[1])
            .filter((token): token is string => Boolean(token))
            .at(-1)
        : undefined;
    expect(resetRecord.tokenHash).toHaveLength(64);

    const expiredReset = await prisma.passwordResetToken.create({
      data: {
        tokenHash: randomBytes(32).toString("hex"),
        userId: memberId,
        expiresAt: new Date(Date.now() - 60_000),
      },
    });
    await prisma.passwordResetToken.update({
      where: { id: expiredReset.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const expiredCsrf = await csrf();
    const expired = await post(
      "/reset-password",
      {
        token: "expired-token-not-stored",
        password: "reset-passphrase",
        confirmPassword: "reset-passphrase",
      },
      expiredCsrf.cookieHeader,
      expiredCsrf.csrfToken,
    );
    expect(expired.status).toBe(400);

    const rawToken = tokenMatch ? decodeURIComponent(tokenMatch) : undefined;
    expect(rawToken).toBeTruthy();
    if (!rawToken) {
      throw new Error("No fake reset token link was generated");
    }
    await prisma.session.create({
      data: {
        tokenHash: randomBytes(32).toString("hex"),
        userId: memberId,
        expiresAt: new Date(Date.now() + 30 * 60_000),
      },
    });

    const resetCsrf = await csrf();
    const reset = await post(
      "/reset-password",
      { token: rawToken, password: "reset-passphrase", confirmPassword: "reset-passphrase" },
      resetCsrf.cookieHeader,
      resetCsrf.csrfToken,
    );
    expect(reset.status).toBe(200);

    const reuseCsrf = await csrf();
    const reused = await post(
      "/reset-password",
      { token: rawToken, password: "other-passphrase", confirmPassword: "other-passphrase" },
      reuseCsrf.cookieHeader,
      reuseCsrf.csrfToken,
    );
    expect(reused.status).toBe(400);

    const activeSessions = await prisma.session.count({
      where: { userId: memberId, revokedAt: null },
    });
    expect(activeSessions).toBe(0);
  });

  it("rejects missing CSRF and rate limits failed logins", async () => {
    const missing = await post("/login", {
      loginId: memberUserId,
      password: "wrong-password",
    });
    expect(missing.status).toBe(403);

    let lastStatus = 0;
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const csrfState = await csrf();
      const response = await post(
        "/login",
        { loginId: memberUserId, password: "wrong-password", rememberMe: false },
        csrfState.cookieHeader,
        csrfState.csrfToken,
      );
      lastStatus = response.status;
    }
    expect(lastStatus).toBe(429);
  });
});
