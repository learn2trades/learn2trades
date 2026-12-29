import { Router } from "express";
import { z } from "zod";
import { requireAuth, requireAdmin, type AuthRequest } from "../middleware/auth.js";
import { requireCsrf } from "../middleware/csrf.js";
import { sendApiError } from "../middleware/error.js";
import {
  AdminReportError,
  csvEscape,
  listAdminLedger,
  listAdminMembers,
  listAdminPackages,
  listAuditLog,
  listDepositHistory,
  listMemberIncome,
  listRefundHistory,
  listTransferHistory,
  listUpgradeHistory,
  listWashoutHistory,
  listWithdrawalHistory,
  setAdminMemberBlocked,
  updateAdminMember,
  updateAdminPackage,
} from "../services/admin-reports.js";
import { generateCreditNotePdf, generateInvoicePdf, DocumentError } from "../services/documents.js";
import { prisma } from "../lib/prisma.js";

export const adminReportsRouter = Router();
export const memberDocumentsRouter = Router();

function adminError(error: unknown, next: (error: unknown) => void) {
  return error;
}

function sendRowsCsv(response: import("express").Response, columns: string[], rows: Record<string, unknown>[]) {
  const header = columns.map((column) => csvEscape(column)).join(",");
  const body = rows.map((row) =>
    columns.map((column) => csvEscape(row[column])).join(","),
  ).join("\n");
  response
    .set("Content-Type", "text/csv; charset=utf-8")
    .set("Content-Disposition", 'attachment; filename="learn2trades-report.csv"')
    .send(`\uFEFF${header}\n${body}`);
}

const querySchema = z.object({
  search: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});

adminReportsRouter.get("/members", requireAuth, requireAdmin, async (request, response, next) => {
  try {
    response.json(await listAdminMembers(querySchema.parse(request.query)));
  } catch (error) {
    if (error instanceof AdminReportError) sendApiError(response, error.status, error.message);
    else next(error);
  }
});

adminReportsRouter.get("/members/:id", requireAuth, requireAdmin, async (request, response, next) => {
  try {
    const member = await prisma.user.findUnique({
      where: { id: z.string().min(1).max(30).parse(request.params.id) },
      include: { sponsor: { select: { fullName: true, userId: true } } },
    });
    if (!member) {
      sendApiError(response, 404, "Member not found");
      return;
    }
    response.json({
      id: member.id,
      name: member.fullName,
      userId: member.userId,
      mobile: member.mobile,
      email: member.email,
      status: member.status,
      blocked: !!member.blockedAt,
      sponsor: member.sponsor,
    });
  } catch (error) {
    next(error);
  }
});

adminReportsRouter.put(
  "/members/:id",
  requireAuth,
  requireAdmin,
  requireCsrf,
  async (request, response, next) => {
    try {
      const adminRequest = request as AuthRequest;
      const input = z
        .object({
          fullName: z.string().trim().min(2).max(160).optional(),
          mobile: z.string().trim().regex(/^\+91[0-9]{10}$/).or(z.literal("")).optional(),
          email: z.string().trim().email().max(254).optional(),
          passwordReset: z.boolean().optional(),
        })
        .parse(request.body);
      response.json(
        await updateAdminMember(
          adminRequest.adminId!,
          z.string().min(1).max(30).parse(request.params.id),
          input.mobile === "" ? { ...input, mobile: null } : input,
        ),
      );
    } catch (error) {
      if (error instanceof AdminReportError) sendApiError(response, error.status, error.message);
      else next(error);
    }
  },
);

adminReportsRouter.post(
  "/members/:id/block",
  requireAuth,
  requireAdmin,
  requireCsrf,
  async (request, response, next) => {
    try {
      const adminRequest = request as AuthRequest;
      const blocked = z.object({ blocked: z.boolean() }).parse(request.body).blocked;
      const id = z.string().min(1).max(30).parse(request.params.id);
      await setAdminMemberBlocked(adminRequest.adminId!, id, blocked);
      response.status(204).send();
    } catch (error) {
      if (error instanceof AdminReportError) sendApiError(response, error.status, error.message);
      else next(error);
    }
  },
);

adminReportsRouter.get("/packages", requireAuth, requireAdmin, async (_request, response, next) => {
  try {
    response.json(await listAdminPackages());
  } catch (error) {
    next(error);
  }
});

adminReportsRouter.put(
  "/packages/:id",
  requireAuth,
  requireAdmin,
  requireCsrf,
  async (request, response, next) => {
    try {
      const adminRequest = request as AuthRequest;
      const input = z
        .object({
          name: z.string().trim().min(1).max(80),
          pricePaise: z.coerce.number().int().positive(),
          refundFeePaise: z.coerce.number().int().min(0),
          gstRate: z.coerce.number().min(0).max(100),
          hsnSacCode: z.string().trim().min(1).max(20),
        })
        .parse(request.body);
      response.json(
        await updateAdminPackage(
          adminRequest.adminId!,
          z.string().min(1).max(30).parse(request.params.id),
          input,
        ),
      );
    } catch (error) {
      if (error instanceof AdminReportError) sendApiError(response, error.status, error.message);
      else next(error);
    }
  },
);

adminReportsRouter.get("/income", requireAuth, requireAdmin, async (request, response, next) => {
  try {
    response.json(await listMemberIncome(querySchema.parse(request.query)));
  } catch (error) {
    next(error);
  }
});

adminReportsRouter.get("/ledger/:wallet", requireAuth, requireAdmin, async (request, response, next) => {
  try {
    const wallet = z.enum(["MAIN", "WITHDRAW"]).parse(request.params.wallet);
    response.json(await listAdminLedger(wallet, querySchema.parse(request.query)));
  } catch (error) {
    next(error);
  }
});

adminReportsRouter.get("/deposit-history", requireAuth, requireAdmin, async (request, response, next) => {
  try {
    response.json(await listDepositHistory(querySchema.parse(request.query)));
  } catch (error) {
    next(error);
  }
});

adminReportsRouter.get("/withdraw-history", requireAuth, requireAdmin, async (request, response, next) => {
  try {
    response.json(await listWithdrawalHistory(querySchema.parse(request.query)));
  } catch (error) {
    next(error);
  }
});

adminReportsRouter.get("/transfer-history", requireAuth, requireAdmin, async (request, response, next) => {
  try {
    response.json(await listTransferHistory(querySchema.parse(request.query)));
  } catch (error) {
    next(error);
  }
});

adminReportsRouter.get("/upgrade-history", requireAuth, requireAdmin, async (request, response, next) => {
  try {
    response.json(await listUpgradeHistory(querySchema.parse(request.query)));
  } catch (error) {
    next(error);
  }
});

adminReportsRouter.get("/refund-history", requireAuth, requireAdmin, async (request, response, next) => {
  try {
    response.json(await listRefundHistory(querySchema.parse(request.query)));
  } catch (error) {
    next(error);
  }
});

adminReportsRouter.get("/washout-history", requireAuth, requireAdmin, async (request, response, next) => {
  try {
    response.json(await listWashoutHistory(querySchema.parse(request.query)));
  } catch (error) {
    next(error);
  }
});

adminReportsRouter.get("/audit-log", requireAuth, requireAdmin, async (request, response, next) => {
  try {
    response.json(await listAuditLog(querySchema.parse(request.query)));
  } catch (error) {
    next(error);
  }
});

adminReportsRouter.get("/export/:kind", requireAuth, requireAdmin, async (request, response, next) => {
  try {
    const kind = z.enum([
      "members",
      "income",
      "deposits",
      "withdrawals",
      "transfers",
      "upgrades",
      "refunds",
      "washouts",
      "audit",
      "mainledger",
      "withdrawledger",
    ]).parse(request.params.kind);
    const query = { ...querySchema.parse(request.query), page: 1, pageSize: 100 };
    let result: { rows: Record<string, unknown>[] };
    let columns: string[] = [];
    if (kind === "members") {
      result = await listAdminMembers(query);
      columns = ["serial","status","package","name","userId","sponsorName","sponsorId","mobile","email","directStarter","directIntern","directExplorer","directMastery","signUpDate","activationDate"];
    } else if (kind === "income") {
      result = await listMemberIncome(query);
      columns = ["serial","name","userId","starter","intern","explorer","mastery","builder","booster","leader","legacy","grossIncomePaise","feePaise","netIncomePaise","paidWithdrawalsPaise","transfersPaise","mainBalancePaise","withdrawBalancePaise"];
    } else if (kind === "mainledger" || kind === "withdrawledger") {
      result = await listAdminLedger(kind === "mainledger" ? "MAIN" : "WITHDRAW", query);
      columns = ["serial","date","name","userId","direction","amountPaise","type","referenceType"];
    } else if (kind === "deposits") {
      result = await listDepositHistory(query);
      columns = ["serial","name","userId","requested","amountPaise","utr","remarks","status","processed"];
    } else if (kind === "withdrawals") {
      result = await listWithdrawalHistory(query);
      columns = ["serial","name","userId","requested","amountPaise","deductionPaise","adjustPaise","netPaise","mode","remarks","status","processed"];
    } else if (kind === "transfers") {
      result = await listTransferHistory(query);
      columns = ["serial","name","userId","date","amountPaise"];
    } else if (kind === "upgrades") {
      result = await listUpgradeHistory(query);
      columns = ["serial","name","userId","package","date","activatedByName","activatedById"];
    } else if (kind === "refunds") {
      result = await listRefundHistory(query);
      columns = ["serial","name","userId","sponsorName","sponsorId","activated","requested","status"];
    } else if (kind === "washouts") {
      result = await listWashoutHistory(query);
      columns = ["serial","date","name","userId","type","amountPaise","status"];
    } else {
      result = await listAuditLog(query);
      columns = ["serial","date","actor","action","entityType","entityId","metadata"];
    }
    for (const row of result.rows) {
      if (typeof row.package === "object" && row.package) row.package = (row.package as { name?: string }).name ?? "";
      if (row.metadata && typeof row.metadata === "object") row.metadata = JSON.stringify(row.metadata);
    }
    sendRowsCsv(response, columns, result.rows);
  } catch (error) {
    next(error);
  }
});

adminReportsRouter.get("/invoices/:id/pdf", requireAuth, requireAdmin, async (request, response, next) => {
  try {
    const bytes = await generateInvoicePdf(z.string().min(1).max(30).parse(request.params.id));
    response.type("application/pdf").send(Buffer.from(bytes));
  } catch (error) {
    if (error instanceof DocumentError) sendApiError(response, error.status, error.message);
    else next(error);
  }
});

adminReportsRouter.get("/credit-notes/:id/pdf", requireAuth, requireAdmin, async (request, response, next) => {
  try {
    const bytes = await generateCreditNotePdf(z.string().min(1).max(30).parse(request.params.id));
    response.type("application/pdf").send(Buffer.from(bytes));
  } catch (error) {
    if (error instanceof DocumentError) sendApiError(response, error.status, error.message);
    else next(error);
  }
});

memberDocumentsRouter.get("/invoices/:id/pdf", requireAuth, async (request, response, next) => {
  try {
    const authRequest = request as AuthRequest;
    if (authRequest.role !== "member" || !authRequest.userId) {
      sendApiError(response, 403, "Member access required");
      return;
    }
    const invoice = await prisma.invoice.findUnique({
      where: { id: z.string().min(1).max(30).parse(request.params.id) },
      select: { id: true, order: { select: { userId: true } } },
    });
    if (!invoice || invoice.order.userId !== authRequest.userId) {
      sendApiError(response, 403, "Invoice access denied");
      return;
    }
    const bytes = await generateInvoicePdf(invoice.id, authRequest.userId);
    response.type("application/pdf").send(Buffer.from(bytes));
  } catch (error) {
    next(error);
  }
});

memberDocumentsRouter.get("/credit-notes/:id/pdf", requireAuth, async (request, response, next) => {
  try {
    const authRequest = request as AuthRequest;
    if (authRequest.role !== "member" || !authRequest.userId) {
      sendApiError(response, 403, "Member access required");
      return;
    }
    const credit = await prisma.creditNote.findUnique({
      where: { id: z.string().min(1).max(30).parse(request.params.id) },
      select: { recipientUserId: true, id: true },
    });
    if (!credit || credit.recipientUserId !== authRequest.userId) {
      sendApiError(response, 403, "Credit note access denied");
      return;
    }
    const bytes = await generateCreditNotePdf(credit.id, authRequest.userId);
    response.type("application/pdf").send(Buffer.from(bytes));
  } catch (error) {
    next(error);
  }
});
