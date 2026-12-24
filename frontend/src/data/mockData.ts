export interface SampleProject {
  id: string;
  name: string;
  description: string;
  status: "Active" | "Planning" | "Review";
  progress: number;
  members: number;
  updatedAt: string;
}

export interface SampleTask {
  id: string;
  title: string;
  project: string;
  priority: "High" | "Medium" | "Low";
  status: "In Progress" | "To Do" | "Completed";
  due: string;
}

export interface SampleMember {
  id: string;
  name: string;
  role: string;
  initials: string;
  status: "Online" | "Away";
}

export const SAMPLE_PROJECTS: SampleProject[] = [
  {
    id: "proj-1",
    name: "Core Workspace Platform",
    description: "Initial multi-tenant foundation connecting React frontend and Express API.",
    status: "Active",
    progress: 35,
    members: 3,
    updatedAt: "Today",
  },
  {
    id: "proj-2",
    name: "Knowledge Base & RAG",
    description: "Document ingestion and retrieval planned for the future FastAPI AI service.",
    status: "Planning",
    progress: 10,
    members: 2,
    updatedAt: "Placeholder",
  },
  {
    id: "proj-3",
    name: "Workflow Automation",
    description: "Automated task reminders and team notifications scheduled for a later phase.",
    status: "Review",
    progress: 15,
    members: 2,
    updatedAt: "Placeholder",
  },
];

export const SAMPLE_TASKS: SampleTask[] = [
  {
    id: "task-1",
    title: "Initialize React, TypeScript & Vite frontend",
    project: "Core Workspace Platform",
    priority: "High",
    status: "Completed",
    due: "Phase 1",
  },
  {
    id: "task-2",
    title: "Connect Express /api/health endpoint to Dashboard",
    project: "Core Workspace Platform",
    priority: "High",
    status: "In Progress",
    due: "Phase 1",
  },
  {
    id: "task-3",
    title: "Design PostgreSQL multi-tenant schema",
    project: "Core Workspace Platform",
    priority: "Medium",
    status: "To Do",
    due: "Phase 2",
  },
  {
    id: "task-4",
    title: "Initialize Python FastAPI service inside ai-service/",
    project: "Knowledge Base & RAG",
    priority: "Low",
    status: "To Do",
    due: "Phase 3",
  },
];

export const SAMPLE_MEMBERS: SampleMember[] = [
  { id: "m-1", name: "Alex Rivera", role: "Workspace Owner", initials: "AR", status: "Online" },
  { id: "m-2", name: "Maya Patel", role: "Full-Stack Developer", initials: "MP", status: "Online" },
  { id: "m-3", name: "Jordan Kim", role: "AI / ML Engineer", initials: "JK", status: "Away" },
];
