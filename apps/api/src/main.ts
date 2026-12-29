import "reflect-metadata";
import cookieParser from "cookie-parser";
import express from "express";
import helmet from "helmet";
import { NestFactory } from "@nestjs/core";
import { ConfigService } from "@nestjs/config";
import { AppModule } from "./app.module";
import { HttpExceptionFilter } from "./filters/http-exception.filter";
import { authRouter } from "./routes/auth.js";
import { adminContentRouter, memberPackagesRouter } from "./routes/content.js";
import { ebooksRouter, videosRouter } from "./routes/ebooks.js";
import { memberLibraryRouter } from "./routes/library.js";
import { healthRouter } from "./routes/health.js";
import { jobsRouter } from "./routes/jobs.js";
import { adminWalletRouter, memberWalletRouter } from "./routes/wallets.js";
import { adminRefundRouter, memberRefundRouter } from "./routes/refunds.js";
import { adminMatrixRouter, memberMatrixRouter } from "./routes/matrix.js";
import { memberRouter } from "./routes/member.js";
import { adminReportsRouter, memberDocumentsRouter } from "./routes/admin-reports.js";
import { errorHandler } from "./middleware/error.js";

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const server = app.getHttpAdapter().getInstance();
  const config = app.get(ConfigService);

  app.use(helmet());
  app.enableCors({ origin: config.get<string>("FRONTEND_URL"), credentials: true });
  app.use((request: express.Request, response: express.Response, next: express.NextFunction) => {
    const startedAt = Date.now();
    response.once("finish", () => {
      console.info(
        JSON.stringify({
          event: "http_request",
          method: request.method,
          statusCode: response.statusCode,
          durationMs: Date.now() - startedAt,
        }),
      );
    });
    next();
  });
  app.use(express.json({ limit: "1mb" }));
  app.use(cookieParser());

  server.use("/health", healthRouter);
  server.use("/api/auth", authRouter);
  server.use("/auth", authRouter);
  server.use("/api/admin/content", adminContentRouter);
  server.use("/api/packages", memberPackagesRouter);
  server.use("/api/library", memberLibraryRouter);
  server.use("/api/wallets", memberWalletRouter);
  server.use("/api/admin/wallets", adminWalletRouter);
  server.use("/api/refunds", memberRefundRouter);
  server.use("/api/admin/refunds", adminRefundRouter);
  server.use("/api/matrix", memberMatrixRouter);
  server.use("/api/admin/matrix", adminMatrixRouter);
  server.use("/api/member", memberRouter);
  server.use("/api/admin/reports", adminReportsRouter);
  server.use("/api/member/documents", memberDocumentsRouter);
  server.use("/jobs", jobsRouter);
  server.use("/ebooks", ebooksRouter);
  server.use("/videos", videosRouter);
  server.use(errorHandler);

  app.useGlobalFilters(new HttpExceptionFilter());
  await app.listen(config.get<number>("PORT", 4000), "0.0.0.0");
}

void bootstrap();
