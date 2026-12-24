import cors from "cors";
import express, { type Express, type Request, type Response } from "express";
import { env } from "./config/env";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler";
import { healthRouter } from "./routes/health.routes";

export function createApp(): Express {
  const app = express();

  // Configure CORS so the React frontend can safely call this API
  app.use(
    cors({
      origin: (origin, callback) => {
        // Allow requests without an Origin header (e.g., curl, Postman, server-to-server)
        if (!origin || env.corsOrigins.includes(origin)) {
          callback(null, true);
          return;
        }
        const corsError = new Error(`Origin "${origin}" is not allowed by CORS`) as Error & {
          statusCode?: number;
        };
        corsError.statusCode = 403;
        callback(corsError);
      },
      credentials: true,
    }),
  );

  // Parse incoming JSON bodies
  app.use(express.json());

  // Basic root info route
  app.get("/", (_req: Request, res: Response) => {
    res.status(200).json({
      service: "teampilot-ai-backend",
      status: "ok",
      healthEndpoint: "/api/health",
    });
  });

  // REST API routes
  app.use("/api", healthRouter);

  // 404 & global error handling
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
