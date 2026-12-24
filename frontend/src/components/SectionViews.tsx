import { Bot, CheckCircle2, Clock, FolderKanban, Shield, Sparkles, Users } from "lucide-react";
import { SAMPLE_MEMBERS, SAMPLE_PROJECTS, SAMPLE_TASKS } from "../data/mockData";
import { API_BASE_URL } from "../services/api";
import type { ConnectionState } from "../types/navigation";

export function ProjectsView() {
  return (
    <div className="view-stack">
      <div className="section-heading">
        <div>
          <h1 className="page-title">Projects</h1>
          <p className="page-subtitle">
            Preview layout for workspace initiatives. Real CRUD endpoints will be added in a later phase.
          </p>
        </div>
        <span className="badge badge--planning">Sample Data</span>
      </div>

      <div className="cards-grid">
        {SAMPLE_PROJECTS.map((project) => (
          <article key={project.id} className="card project-card">
            <div className="project-card__top">
              <div className="project-icon">
                <FolderKanban size={18} />
              </div>
              <span className={`badge badge--${project.status.toLowerCase()}`}>
                {project.status}
              </span>
            </div>
            <h2 className="card-title">{project.name}</h2>
            <p className="card-subtitle">{project.description}</p>
            <div className="progress-block">
              <div className="progress-label">
                <span>Progress</span>
                <span>{project.progress}%</span>
              </div>
              <div className="progress-track">
                <div className="progress-fill" style={{ width: `${project.progress}%` }} />
              </div>
            </div>
            <div className="project-card__footer">
              <span>{project.members} members</span>
              <span>{project.updatedAt}</span>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}

export function TasksView() {
  return (
    <div className="view-stack">
      <div className="section-heading">
        <div>
          <h1 className="page-title">Tasks</h1>
          <p className="page-subtitle">
            Sample task board showing how TeamPilot AI organizes execution across projects.
          </p>
        </div>
        <span className="badge badge--planning">Sample Data</span>
      </div>

      <div className="card table-card">
        <table className="data-table">
          <thead>
            <tr>
              <th>Task</th>
              <th>Project</th>
              <th>Priority</th>
              <th>Status</th>
              <th>Milestone</th>
            </tr>
          </thead>
          <tbody>
            {SAMPLE_TASKS.map((task) => (
              <tr key={task.id}>
                <td className="td-strong">{task.title}</td>
                <td>{task.project}</td>
                <td>
                  <span className={`priority priority--${task.priority.toLowerCase()}`}>
                    {task.priority}
                  </span>
                </td>
                <td>
                  <span className="status-pill">
                    {task.status === "Completed" ? (
                      <CheckCircle2 size={14} />
                    ) : (
                      <Clock size={14} />
                    )}
                    {task.status}
                  </span>
                </td>
                <td>{task.due}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function AiAssistantView() {
  return (
    <div className="view-stack">
      <div className="section-heading">
        <div>
          <h1 className="page-title">AI Assistant</h1>
          <p className="page-subtitle">
            Workspace copilot interface reserved for the future Python FastAPI &amp; RAG service.
          </p>
        </div>
        <span className="badge badge--review">Planned Phase</span>
      </div>

      <div className="card ai-placeholder">
        <div className="ai-placeholder__icon">
          <Bot size={28} />
        </div>
        <h2 className="ai-placeholder__title">AI Service Not Connected Yet</h2>
        <p className="ai-placeholder__text">
          The <code>ai-service/</code> folder has been prepared as a clean placeholder for a future
          Python FastAPI service. No AI SDKs, LLMs, or RAG pipelines have been installed during the
          initial foundation.
        </p>
        <div className="ai-prompts">
          <div className="prompt-chip">
            <Sparkles size={14} />
            Summarize project blockers (future)
          </div>
          <div className="prompt-chip">
            <Sparkles size={14} />
            Search workspace docs with RAG (future)
          </div>
          <div className="prompt-chip">
            <Sparkles size={14} />
            Draft sprint tasks automatically (future)
          </div>
        </div>
      </div>
    </div>
  );
}

export function TeamView() {
  return (
    <div className="view-stack">
      <div className="section-heading">
        <div>
          <h1 className="page-title">Team</h1>
          <p className="page-subtitle">
            Preview of team roster and role structure for future multi-tenant access control.
          </p>
        </div>
        <span className="badge badge--planning">Sample Data</span>
      </div>

      <div className="cards-grid">
        {SAMPLE_MEMBERS.map((member) => (
          <article key={member.id} className="card member-card">
            <div className="avatar">{member.initials}</div>
            <div className="member-card__info">
              <div className="member-card__name">{member.name}</div>
              <div className="member-card__role">{member.role}</div>
            </div>
            <span className={`badge badge--${member.status === "Online" ? "active" : "planning"}`}>
              {member.status}
            </span>
          </article>
        ))}
      </div>

      <div className="card info-strip">
        <Users size={18} />
        <p>
          Invitations, authentication, and organization-level RBAC will be implemented in the next
          phase once you approve this foundation.
        </p>
      </div>
    </div>
  );
}

interface SettingsViewProps {
  connection: ConnectionState;
}

export function SettingsView({ connection }: SettingsViewProps) {
  return (
    <div className="view-stack">
      <div className="section-heading">
        <div>
          <h1 className="page-title">Settings</h1>
          <p className="page-subtitle">
            Safe runtime connection configuration for your local development environment.
          </p>
        </div>
      </div>

      <div className="content-grid">
        <article className="card">
          <h2 className="card-title">API Connection</h2>
          <p className="card-subtitle">
            Configured via <code>VITE_API_BASE_URL</code> in <code>frontend/.env</code> (no secrets
            exposed).
          </p>
          <dl className="kv-list">
            <div className="kv-row">
              <dt>Backend Base URL</dt>
              <dd>
                <code>{API_BASE_URL}</code>
              </dd>
            </div>
            <div className="kv-row">
              <dt>Health Endpoint</dt>
              <dd>
                <code>{API_BASE_URL}/api/health</code>
              </dd>
            </div>
            <div className="kv-row">
              <dt>Current Status</dt>
              <dd className="capitalize">{connection.status}</dd>
            </div>
          </dl>
        </article>

        <article className="card">
          <h2 className="card-title">Security Baseline</h2>
          <p className="card-subtitle">Built into the initial repository foundation.</p>
          <div className="security-list">
            <div className="security-item">
              <Shield size={16} />
              <span>Real <code>.env</code> files are excluded by <code>.gitignore</code>.</span>
            </div>
            <div className="security-item">
              <Shield size={16} />
              <span>CORS origins are configured through environment variables.</span>
            </div>
            <div className="security-item">
              <Shield size={16} />
              <span>No API keys or secrets are stored in frontend code.</span>
            </div>
          </div>
        </article>
      </div>
    </div>
  );
}
