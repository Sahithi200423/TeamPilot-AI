import {
  Activity,
  AlertCircle,
  ArrowUpRight,
  Bot,
  CheckCircle2,
  FolderKanban,
  Loader2,
  RefreshCw,
  Server,
  Users,
} from "lucide-react";
import { SAMPLE_PROJECTS, SAMPLE_TASKS } from "../data/mockData";
import { API_BASE_URL } from "../services/api";
import type { ConnectionState, NavSectionId } from "../types/navigation";

interface DashboardViewProps {
  connection: ConnectionState;
  onRetry: () => void;
  onNavigate: (section: NavSectionId) => void;
}

export function DashboardView({ connection, onRetry, onNavigate }: DashboardViewProps) {
  const completedCount = SAMPLE_TASKS.filter((task) => task.status === "Completed").length;

  return (
    <div className="view-stack">
      <section className="hero-banner">
        <div>
          <span className="eyebrow">Initial Foundation</span>
          <h1 className="hero-title">Welcome to TeamPilot AI</h1>
          <p className="hero-subtitle">
            Your modular workspace starter for multi-tenant project collaboration, AI assistance,
            and workflow automation.
          </p>
        </div>
        <div className="hero-actions">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => onNavigate("projects")}
          >
            View Projects
            <ArrowUpRight size={16} />
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={onRetry}
            disabled={connection.status === "loading"}
          >
            <RefreshCw size={15} className={connection.status === "loading" ? "spin" : ""} />
            Check API
          </button>
        </div>
      </section>

      {/* Live Backend Connection Status Card */}
      <section
        className={`card status-card status-card--${connection.status}`}
        aria-live="polite"
      >
        <div className="status-card__main">
          <div className="status-card__icon">
            {connection.status === "loading" && <Loader2 size={22} className="spin" />}
            {connection.status === "connected" && <CheckCircle2 size={22} />}
            {connection.status === "error" && <AlertCircle size={22} />}
          </div>
          <div className="status-card__body">
            <div className="status-card__label">Backend API Status</div>
            {connection.status === "loading" && (
              <>
                <h2 className="status-card__title">Connecting to Express backend...</h2>
                <p className="status-card__desc">Checking {API_BASE_URL}/api/health</p>
              </>
            )}
            {connection.status === "connected" && (
              <>
                <h2 className="status-card__title">{connection.data.message}</h2>
                <p className="status-card__desc">
                  Service <code>{connection.data.service}</code> responded from{" "}
                  <code>{API_BASE_URL}/api/health</code> in{" "}
                  <strong>{connection.data.environment}</strong> mode.
                </p>
              </>
            )}
            {connection.status === "error" && (
              <>
                <h2 className="status-card__title">Backend Connection Failed</h2>
                <p className="status-card__desc">{connection.error}</p>
              </>
            )}
          </div>
        </div>

        <div className="status-card__meta">
          {connection.status === "connected" && (
            <>
              <div className="meta-chip">
                <Server size={14} />
                <span>HTTP 200 OK</span>
              </div>
              <div className="meta-chip">
                <Activity size={14} />
                <span>Uptime {connection.data.uptimeSeconds}s</span>
              </div>
            </>
          )}
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={onRetry}
            disabled={connection.status === "loading"}
          >
            <RefreshCw size={14} className={connection.status === "loading" ? "spin" : ""} />
            {connection.status === "error" ? "Retry Connection" : "Refresh"}
          </button>
        </div>
      </section>

      {/* KPI Preview Cards */}
      <section className="stats-grid" aria-label="Workspace overview metrics">
        <article className="card stat-card">
          <div className="stat-card__head">
            <span className="stat-card__label">Sample Projects</span>
            <FolderKanban size={18} className="stat-icon stat-icon--indigo" />
          </div>
          <div className="stat-card__value">{SAMPLE_PROJECTS.length}</div>
          <div className="stat-card__hint">Preview UI data (no DB yet)</div>
        </article>

        <article className="card stat-card">
          <div className="stat-card__head">
            <span className="stat-card__label">Checklist Tasks</span>
            <Activity size={18} className="stat-icon stat-icon--blue" />
          </div>
          <div className="stat-card__value">
            {completedCount}/{SAMPLE_TASKS.length}
          </div>
          <div className="stat-card__hint">Foundation tasks tracked</div>
        </article>

        <article className="card stat-card">
          <div className="stat-card__head">
            <span className="stat-card__label">Team Members</span>
            <Users size={18} className="stat-icon stat-icon--emerald" />
          </div>
          <div className="stat-card__value">3</div>
          <div className="stat-card__hint">Sample workspace preview</div>
        </article>

        <article className="card stat-card">
          <div className="stat-card__head">
            <span className="stat-card__label">AI Service</span>
            <Bot size={18} className="stat-icon stat-icon--violet" />
          </div>
          <div className="stat-card__value">Prepared</div>
          <div className="stat-card__hint">Future FastAPI &amp; RAG folder</div>
        </article>
      </section>

      {/* Two-Column Overview */}
      <section className="content-grid">
        <article className="card">
          <div className="card-header">
            <div>
              <h3 className="card-title">Recent Projects</h3>
              <p className="card-subtitle">Preview items ready to connect to a database later</p>
            </div>
            <button
              type="button"
              className="link-btn"
              onClick={() => onNavigate("projects")}
            >
              See all
            </button>
          </div>
          <div className="mini-list">
            {SAMPLE_PROJECTS.map((project) => (
              <div key={project.id} className="mini-item">
                <div>
                  <div className="mini-item__title">{project.name}</div>
                  <div className="mini-item__sub">{project.description}</div>
                </div>
                <span className={`badge badge--${project.status.toLowerCase()}`}>
                  {project.status}
                </span>
              </div>
            ))}
          </div>
        </article>

        <article className="card">
          <div className="card-header">
            <div>
              <h3 className="card-title">Foundation Roadmap</h3>
              <p className="card-subtitle">Recommended next phases after approval</p>
            </div>
          </div>
          <ol className="roadmap-list">
            <li className="roadmap-item roadmap-item--done">
              <span className="roadmap-dot" />
              <div>
                <strong>Phase 1 — Foundation</strong>
                <p>React + Vite UI, Express TS API, health check connection.</p>
              </div>
            </li>
            <li className="roadmap-item">
              <span className="roadmap-dot" />
              <div>
                <strong>Phase 2 — Database &amp; Auth</strong>
                <p>Multi-tenant organizations, login, RBAC, and PostgreSQL.</p>
              </div>
            </li>
            <li className="roadmap-item">
              <span className="roadmap-dot" />
              <div>
                <strong>Phase 3 — FastAPI AI &amp; RAG</strong>
                <p>Connect Python service inside <code>ai-service/</code>.</p>
              </div>
            </li>
            <li className="roadmap-item">
              <span className="roadmap-dot" />
              <div>
                <strong>Phase 4 — Automation &amp; ML</strong>
                <p>Workflow triggers, summaries, and smart prioritization.</p>
              </div>
            </li>
          </ol>
        </article>
      </section>
    </div>
  );
}
