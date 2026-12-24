export type NavSectionId =
  | "dashboard"
  | "projects"
  | "tasks"
  | "ai-assistant"
  | "team"
  | "settings";

export interface NavItem {
  id: NavSectionId;
  label: string;
  description: string;
}

export interface HealthApiResponse {
  status: "ok";
  message: string;
  service: string;
  environment: string;
  timestamp: string;
  uptimeSeconds: number;
}

export type ConnectionState =
  | { status: "loading" }
  | { status: "connected"; data: HealthApiResponse }
  | { status: "error"; error: string };
