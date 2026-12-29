import { createServer, type Server } from "node:http";
import { randomInt } from "node:crypto";
import express from "express";
import { UserStatus } from "@prisma/client";
import {
  generateRegistrationReferralCode,
  generateRegistrationUserId,
  registerMember,
} from "./registration.js";
import { prisma } from "../lib/prisma.js";
import { authRouter } from "../routes/auth.js";

const runIntegration = process.env.RUN_MARIADB_REGISTRATION === "1";
const integrationSuite = runIntegration ? describe : describe.skip;

integrationSuite("referral registration on MariaDB 12.3", () => {
  let server: Server;
  let baseUrl: string;
  let rootSponsor: {
    id: string;
    userId: string;
    referralCode: string;
    fullName: string;
    email: string;
  };
  let inactiveReferralCode = "";
  const createdUserIds: string[] = [];

  async function uniqueUserId() {
    for (;;) {
      const candidate = generateRegistrationUserId();
      if (!(await prisma.user.findUnique({ where: { userId: candidate }, select: { id: true } }))) {
        return candidate;
      }
    }
  }

  async function uniqueReferralCode() {
    for (;;) {
      const candidate = generateRegistrationReferralCode();
      if (
        !(await prisma.user.findUnique({
          where: { referralCode: candidate },
          select: { id: true },
        }))
      ) {
        return candidate;
      }
    }
  }

  async function unknownReferralCode() {
    for (;;) {
      const candidate = generateRegistrationReferralCode();
      if (
        await prisma.user.findUnique({ where: { referralCode: candidate }, select: { id: true } })
      ) {
        continue;
      }
      return candidate;
    }
  }

  async function postRegistration(body: Record<string, unknown>) {
    return fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  beforeAll(async () => {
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

    const root = await prisma.user.findUnique({
      where: { userId: "LT0000001" },
      select: {
        id: true,
        userId: true,
        referralCode: true,
        fullName: true,
        email: true,
        status: true,
      },
    });
    expect(root).not.toBeNull();
    expect(root?.status).toBe(UserStatus.ACTIVE);
    if (!root) {
      throw new Error("MariaDB test database does not contain its seeded root member");
    }
    rootSponsor = root;

    const inactiveUserId = await uniqueUserId();
    inactiveReferralCode = await uniqueReferralCode();
    const inactiveSponsor = await prisma.user.create({
      data: {
        userId: inactiveUserId,
        fullName: "Inactive registration test sponsor",
        email: `inactive-${randomInt(1_000_000)}@gmail.com`,
        passwordHash: "integration-test-only",
        referralCode: inactiveReferralCode,
        status: UserStatus.INACTIVE,
      },
      select: { userId: true },
    });
    createdUserIds.push(inactiveSponsor.userId);

    const app = express();
    app.use(express.json());
    app.use("/api/auth", authRouter);
    server = createServer(app);
    await new Promise<void>((resolveServer) => server.listen(0, "127.0.0.1", resolveServer));
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Could not start the registration test server");
    }
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      const users = await prisma.user.findMany({
        where: { userId: { in: createdUserIds } },
        select: { id: true },
      });
      const ids = users.map((user) => user.id);
      if (ids.length > 0) {
        await prisma.consent.deleteMany({ where: { userId: { in: ids } } });
        await prisma.user.deleteMany({ where: { id: { in: ids } } });
      }
    }
    if (server) {
      await new Promise<void>((resolveClose, rejectClose) =>
        server.close((error) => (error ? rejectClose(error) : resolveClose())),
      );
    }
    await prisma.$disconnect();
  });

  it("verifies sponsors, creates inactive accounts transactionally, retries collisions, and rate-limits", async () => {
    const activeResponse = await fetch(`${baseUrl}/api/auth/referrals/${rootSponsor.referralCode}`);
    expect(activeResponse.status).toBe(200);
    expect(await activeResponse.json()).toMatchObject({
      fullName: rootSponsor.fullName,
      allowedEmailDomains: ["gmail.com", "yahoo.com", "hotmail.com", "outlook.com"],
    });

    const unknownResponse = await fetch(
      `${baseUrl}/api/auth/referrals/${await unknownReferralCode()}`,
    );
    expect(unknownResponse.status).toBe(404);
    const inactiveResponse = await fetch(`${baseUrl}/api/auth/referrals/${inactiveReferralCode}`);
    expect(inactiveResponse.status).toBe(404);

    const registration = {
      referralCode: rootSponsor.referralCode,
      fullName: "Registration integration test",
      mobile: "9876543210",
      email: `repeat-${randomInt(1_000_000)}@gmail.com`,
      password: "integration-passphrase",
      confirmPassword: "integration-passphrase",
      termsConsent: true,
    };

    const firstResponse = await postRegistration(registration);
    expect(firstResponse.status).toBe(201);
    const firstResult = (await firstResponse.json()) as {
      userId: string;
      emailDelivery: string;
    };
    createdUserIds.push(firstResult.userId);
    expect(firstResult.userId).toMatch(/^LT(?!0000001)\d{7}$/);
    expect(firstResult.emailDelivery).toBe("simulated");

    const registeredUser = await prisma.user.findUnique({
      where: { userId: firstResult.userId },
      select: { id: true, mobile: true, sponsorId: true, status: true },
    });
    expect(registeredUser).toMatchObject({
      mobile: `+91${registration.mobile}`,
      sponsorId: rootSponsor.id,
      status: UserStatus.INACTIVE,
    });
    expect(
      await prisma.consent.findFirst({
        where: { userId: registeredUser?.id },
        select: { consentType: true, version: true },
      }),
    ).toEqual({ consentType: "terms_and_privacy", version: "registration-v1" });

    const repeatedResponse = await postRegistration(registration);
    expect(repeatedResponse.status).toBe(201);
    const repeatedResult = (await repeatedResponse.json()) as { userId: string };
    createdUserIds.push(repeatedResult.userId);
    expect(repeatedResult.userId).not.toBe(firstResult.userId);
    expect(
      await prisma.user.count({
        where: { email: registration.email, mobile: `+91${registration.mobile}` },
      }),
    ).toBeGreaterThanOrEqual(2);

    const rootEmailCountBeforeSelfReferral = await prisma.user.count({
      where: { email: rootSponsor.email },
    });
    const selfReferralResponse = await postRegistration({
      ...registration,
      fullName: rootSponsor.fullName,
      email: rootSponsor.email,
    });
    expect(selfReferralResponse.status).toBe(201);
    const selfReferralResult = (await selfReferralResponse.json()) as { userId: string };
    createdUserIds.push(selfReferralResult.userId);
    expect(
      await prisma.user.count({
        where: { email: rootSponsor.email },
      }),
    ).toBe(rootEmailCountBeforeSelfReferral + 1);

    const collisionCode = await uniqueReferralCode();
    const collisionUserId = await uniqueUserId();
    let userIdCall = 0;
    let referralCodeCall = 0;
    const collisionResult = await registerMember(
      { ...registration, email: `collision-${randomInt(1_000_000)}@gmail.com` },
      {
        database: prisma,
        generateUserId: () =>
          [rootSponsor.userId, collisionUserId][userIdCall++] ?? collisionUserId,
        generateReferralCode: () =>
          [rootSponsor.referralCode, collisionCode][referralCodeCall++] ?? collisionCode,
      },
    );
    createdUserIds.push(collisionResult.userId);
    expect(userIdCall).toBe(2);
    expect(referralCodeCall).toBe(2);
    expect(collisionResult.userId).toBe(collisionUserId);
    expect(
      await prisma.user.findUnique({
        where: { userId: collisionResult.userId },
        select: { referralCode: true },
      }),
    ).toEqual({ referralCode: collisionCode });

    const invalidPayload = {
      ...registration,
      termsConsent: false,
    };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const invalidResponse = await postRegistration(invalidPayload);
      expect(invalidResponse.status).toBe(400);
    }
    const limitedRegistration = await postRegistration(invalidPayload);
    expect(limitedRegistration.status).toBe(429);

    let allowedReferralLookups = 0;
    for (let attempt = 0; attempt < 27; attempt += 1) {
      const lookup = await fetch(
        `${baseUrl}/api/auth/referrals/${rootSponsor.referralCode}?retry=${attempt}`,
      );
      if (lookup.status === 200) {
        allowedReferralLookups += 1;
      }
    }
    expect(allowedReferralLookups).toBe(27);
    expect(
      (await fetch(`${baseUrl}/api/auth/referrals/${rootSponsor.referralCode}?retry=last`)).status,
    ).toBe(429);
  });
});
