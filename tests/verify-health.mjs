/**
 * Simple smoke test for the TeamPilot AI backend API.
 * Uses only built-in Node.js APIs (Node 18+ fetch and assert).
 *
 * Usage (with backend running):
 *   node tests/verify-health.mjs
 */

import assert from "node:assert/strict";

const baseUrl = process.env.API_BASE_URL || "http://localhost:5000";
const frontendOrigin = process.env.FRONTEND_ORIGIN || "http://localhost:5173";

async function runChecks() {
  console.log(`Testing backend at ${baseUrl} ...`);

  // 1. Health endpoint
  const healthRes = await fetch(`${baseUrl}/api/health`, {
    headers: { Origin: frontendOrigin },
  });
  assert.equal(healthRes.status, 200, "Expected /api/health to return 200");

  const healthJson = await healthRes.json();
  assert.equal(healthJson.status, "ok", "Expected status to be 'ok'");
  assert.equal(
    healthJson.message,
    "Backend Connected Successfully",
    "Expected exact success message",
  );
  assert.equal(
    healthJson.service,
    "teampilot-ai-backend",
    "Expected service identifier",
  );
  assert.equal(
    healthRes.headers.get("access-control-allow-origin"),
    frontendOrigin,
    "Expected CORS Access-Control-Allow-Origin header to match frontend origin",
  );
  console.log("PASS: GET /api/health returned 200 with expected JSON and CORS header.");

  // 2. 404 error handling
  const missingRes = await fetch(`${baseUrl}/api/does-not-exist`);
  assert.equal(missingRes.status, 404, "Expected unknown route to return 404");

  const missingJson = await missingRes.json();
  assert.equal(missingJson.status, "error", "Expected error status for 404 response");
  console.log("PASS: Unknown route returned 404 JSON error response.");

  console.log("All backend smoke checks passed.");
}

runChecks().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
