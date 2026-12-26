import dotenv from "dotenv";

// Load variables from backend/.env if present (safe no-op if missing)
dotenv.config();

function parsePort(rawPort: string | undefined, fallback: number): number {
  if (!rawPort) {
    return fallback;
  }

  const parsed = Number(rawPort);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65535) {
    throw new Error(`Invalid PORT value "${rawPort}". Expected an integer between 1 and 65535.`);
  }

  return parsed;
}

function parseOrigins(rawOrigins: string | undefined): string[] {
  const defaultOrigins = ["http://localhost:5173"];
  if (!rawOrigins || rawOrigins.trim() === "") {
    return defaultOrigins;
  }

  return rawOrigins
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
}

export interface EnvConfig {
  nodeEnv: string;
  port: number;
  corsOrigins: string[];
  databaseUrl: string | undefined;
  isProduction: boolean;
}

const nodeEnv = process.env.NODE_ENV ?? "development";

export const env: EnvConfig = {
  nodeEnv,
  port: parsePort(process.env.PORT, 5000),
  corsOrigins: parseOrigins(process.env.CORS_ORIGIN),
  databaseUrl: process.env.DATABASE_URL?.trim() || undefined,
  isProduction: nodeEnv === "production",
};
