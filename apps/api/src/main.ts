import "reflect-metadata";
import cookieParser from "cookie-parser";
import express from "express";
import helmet from "helmet";
import { NestFactory } from "@nestjs/core";
import { ConfigService } from "@nestjs/config";
import { AppModule } from "./app.module";
import { HttpExceptionFilter } from "./filters/http-exception.filter";
import { authRouter } from "./routes/auth.js";
import { ebooksRouter } from "./routes/ebooks.js";
import { healthRouter } from "./routes/health.js";
import { jobsRouter } from "./routes/jobs.js";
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
  server.use("/jobs", jobsRouter);
  server.use("/ebooks", ebooksRouter);
  server.use(errorHandler);

  app.useGlobalFilters(new HttpExceptionFilter());
  await app.listen(config.get<number>("PORT", 4000), "0.0.0.0");
}

void bootstrap();
