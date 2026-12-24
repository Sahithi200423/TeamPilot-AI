import { Router, type Request, type Response } from "express";
import { env } from "../config/env";

export const healthRouter = Router();

export interface HealthResponse {
  status: "ok";
  message: string;
  service: string;
  environment: string;
  timestamp: string;
  uptimeSeconds: number;
}

/**
 * GET /api/health
 * Used by the frontend dashboard and monitoring tools to verify the API is online.
 */
healthRouter.get("/health", (_req: Request, res: Response<HealthResponse>) => {
  res.status(200).json({
    status: "ok",
    message: "Backend Connected Successfully",
    service: "teampilot-ai-backend",
    environment: env.nodeEnv,
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.round(process.uptime() * 100) / 100,
  });
});
