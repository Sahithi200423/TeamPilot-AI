import type { HealthApiResponse } from "../types/navigation";

const rawBaseUrl = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:5000";

// Remove any trailing slash so endpoints always format cleanly as `${API_BASE_URL}/api/...`
export const API_BASE_URL = rawBaseUrl.replace(/\/+$/, "");

/**
 * Calls GET /api/health on the Express backend with a timeout.
 */
export async function fetchBackendHealth(): Promise<HealthApiResponse> {
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 6000);

  try {
    const response = await fetch(`${API_BASE_URL}/api/health`, {
      method: "GET",
      headers: {
        Accept: "application/json",
      },
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`Backend responded with HTTP ${response.status}`);
    }

    const data = (await response.json()) as Partial<HealthApiResponse>;
    if (data.status !== "ok" || typeof data.message !== "string") {
      throw new Error("Received an unexpected health response from the backend.");
    }

    return data as HealthApiResponse;
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw new Error("Connection timed out while contacting the backend API.");
    }
    if (err instanceof TypeError) {
      throw new Error(
        `Cannot reach backend at ${API_BASE_URL}. Make sure the Express server is running.`,
      );
    }
    throw err instanceof Error ? err : new Error("Unknown error contacting backend.");
  } finally {
    window.clearTimeout(timeoutId);
  }
}
