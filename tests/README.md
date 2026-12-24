# Tests

This folder holds verification scripts and future end-to-end / integration tests for TeamPilot AI.

## Current Verification Script
Run the backend health smoke test while the backend server is running:

```powershell
node tests/verify-health.mjs
```

It checks:
- `GET /api/health` returns HTTP `200` and `"Backend Connected Successfully"`.
- CORS header `Access-Control-Allow-Origin` allows the configured frontend origin.
- Unknown routes (e.g. `GET /api/does-not-exist`) return HTTP `404` JSON cleanly.
