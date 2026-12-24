import { createApp } from "./app";
import { env } from "./config/env";

const app = createApp();

const server = app.listen(env.port, () => {
  console.log(
    `[TeamPilot AI Backend] Running on http://localhost:${env.port} (${env.nodeEnv})`,
  );
  console.log(`[TeamPilot AI Backend] Health check: http://localhost:${env.port}/api/health`);
  console.log(`[TeamPilot AI Backend] Allowed CORS origins: ${env.corsOrigins.join(", ")}`);
});

function shutdown(signal: string): void {
  console.log(`\n[TeamPilot AI Backend] Received ${signal}. Shutting down gracefully...`);
  server.close(() => {
    console.log("[TeamPilot AI Backend] Server closed.");
    process.exit(0);
  });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
