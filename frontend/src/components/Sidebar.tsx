import {
  Bot,
  CheckSquare,
  FolderKanban,
  LayoutDashboard,
  Settings,
  Sparkles,
  Users,
  X,
} from "lucide-react";
import type { NavItem, NavSectionId } from "../types/navigation";

export const NAV_ITEMS: NavItem[] = [
  { id: "dashboard", label: "Dashboard", description: "Overview & live API status" },
  { id: "projects", label: "Projects", description: "Workspace initiatives & progress" },
  { id: "tasks", label: "Tasks", description: "Priorities & execution checklist" },
  { id: "ai-assistant", label: "AI Assistant", description: "Future RAG & ML workspace copilot" },
  { id: "team", label: "Team", description: "Members & future role management" },
  { id: "settings", label: "Settings", description: "Environment & connection details" },
];

const NAV_ICONS: Record<NavSectionId, typeof LayoutDashboard> = {
  dashboard: LayoutDashboard,
  projects: FolderKanban,
  tasks: CheckSquare,
  "ai-assistant": Bot,
  team: Users,
  settings: Settings,
};

interface SidebarProps {
  activeSection: NavSectionId;
  onSelect: (id: NavSectionId) => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

export function Sidebar({ activeSection, onSelect, mobileOpen, onCloseMobile }: SidebarProps) {
  return (
    <>
      {mobileOpen && (
        <div
          className="sidebar-backdrop"
          onClick={onCloseMobile}
          aria-hidden="true"
        />
      )}
      <aside className={`sidebar ${mobileOpen ? "sidebar--open" : ""}`}>
        <div className="sidebar__brand">
          <div className="brand-mark" aria-hidden="true">
            <Sparkles size={18} />
          </div>
          <div className="brand-text">
            <span className="brand-name">TeamPilot AI</span>
            <span className="brand-tag">SaaS Foundation</span>
          </div>
          <button
            type="button"
            className="icon-btn sidebar__close"
            onClick={onCloseMobile}
            aria-label="Close navigation menu"
          >
            <X size={18} />
          </button>
        </div>

        <div className="workspace-pill">
          <span className="workspace-dot" />
          <div>
            <div className="workspace-pill__name">Default Workspace</div>
            <div className="workspace-pill__meta">Single-tenant preview</div>
          </div>
        </div>

        <nav className="sidebar__nav" aria-label="Primary navigation">
          <div className="nav-label">Menu</div>
          {NAV_ITEMS.map((item) => {
            const Icon = NAV_ICONS[item.id];
            const isActive = item.id === activeSection;
            return (
              <button
                key={item.id}
                type="button"
                className={`nav-item ${isActive ? "nav-item--active" : ""}`}
                onClick={() => {
                  onSelect(item.id);
                  onCloseMobile();
                }}
              >
                <Icon size={18} className="nav-item__icon" />
                <span>{item.label}</span>
                {item.id === "ai-assistant" && <span className="nav-badge">Soon</span>}
              </button>
            );
          })}
        </nav>

        <div className="sidebar__footer">
          <div className="sidebar-card">
            <div className="sidebar-card__title">Foundation Phase</div>
            <p className="sidebar-card__text">
              Frontend and Express API are connected. Auth, database, and FastAPI AI service come next.
            </p>
          </div>
        </div>
      </aside>
    </>
  );
}
