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

function parsePositiveInt(raw: string | undefined, fallback: number, max: number, name: string): number {
  if (!raw || raw.trim() === "") {
    return fallback;
  }

  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > max) {
    throw new Error(`Invalid ${name} value "${raw}". Expected an integer between 1 and ${max}.`);
  }

  return parsed;
}

export interface EnvConfig {
  nodeEnv: string;
  port: number;
  corsOrigins: string[];
  databaseUrl: string | undefined;
  jwtAccessExpiresIn: string;
  refreshTokenTtlDays: number;
  isProduction: boolean;
}

const nodeEnv = process.env.NODE_ENV ?? "development";

export const env: EnvConfig = {
  nodeEnv,
  port: parsePort(process.env.PORT, 5000),
  corsOrigins: parseOrigins(process.env.CORS_ORIGIN),
  databaseUrl: process.env.DATABASE_URL?.trim() || undefined,
  jwtAccessExpiresIn: process.env.JWT_ACCESS_EXPIRES_IN?.trim() || "15m",
  refreshTokenTtlDays: parsePositiveInt(
    process.env.REFRESH_TOKEN_TTL_DAYS,
    7,
    90,
    "REFRESH_TOKEN_TTL_DAYS",
  ),
  isProduction: nodeEnv === "production",
};

/**
 * Retrieve the JWT signing secret at runtime without storing it on exported
 * config objects or printing it anywhere. Fails fast if missing or too short.
 */
export function getJwtAccessSecret(): string {
  const secret = process.env.JWT_ACCESS_SECRET?.trim();
  if (!secret || secret.length < 32) {
    throw new Error(
      "JWT_ACCESS_SECRET is missing or shorter than 32 characters. Configure it in backend/.env.",
    );
  }
  return secret;
}
