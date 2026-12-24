import { useCallback, useEffect, useState } from "react";
import { Menu } from "lucide-react";
import { DashboardView } from "./components/DashboardView";
import {
  AiAssistantView,
  ProjectsView,
  SettingsView,
  TasksView,
  TeamView,
} from "./components/SectionViews";
import { NAV_ITEMS, Sidebar } from "./components/Sidebar";
import { fetchBackendHealth } from "./services/api";
import type { ConnectionState, NavSectionId } from "./types/navigation";

export function App() {
  const [activeSection, setActiveSection] = useState<NavSectionId>("dashboard");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [connection, setConnection] = useState<ConnectionState>({ status: "loading" });

  const checkHealth = useCallback(async () => {
    setConnection({ status: "loading" });
    try {
      const data = await fetchBackendHealth();
      setConnection({ status: "connected", data });
    } catch (err) {
      setConnection({
        status: "error",
        error: err instanceof Error ? err.message : "Unable to connect to backend API.",
      });
    }
  }, []);

  useEffect(() => {
    void checkHealth();
  }, [checkHealth]);

  const currentNav = NAV_ITEMS.find((item) => item.id === activeSection) ?? NAV_ITEMS[0];

  const renderContent = () => {
    switch (activeSection) {
      case "dashboard":
        return (
          <DashboardView
            connection={connection}
            onRetry={() => void checkHealth()}
            onNavigate={setActiveSection}
          />
        );
      case "projects":
        return <ProjectsView />;
      case "tasks":
        return <TasksView />;
      case "ai-assistant":
        return <AiAssistantView />;
      case "team":
        return <TeamView />;
      case "settings":
        return <SettingsView connection={connection} />;
    }
  };

  const badgeLabel =
    connection.status === "connected"
      ? "API Connected"
      : connection.status === "loading"
        ? "Checking API..."
        : "API Offline";

  return (
    <div className="app-shell">
      <Sidebar
        activeSection={activeSection}
        onSelect={setActiveSection}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="main-area">
        <header className="topbar">
          <div className="topbar__left">
            <button
              type="button"
              className="icon-btn topbar__menu"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
            >
              <Menu size={20} />
            </button>
            <div>
              <div className="topbar__title">{currentNav.label}</div>
              <div className="topbar__desc">{currentNav.description}</div>
            </div>
          </div>

          <div className={`topbar__status topbar__status--${connection.status}`}>
            <span className="status-dot" />
            <span>{badgeLabel}</span>
          </div>
        </header>

        <main className="page-content">{renderContent()}</main>
      </div>
    </div>
  );
}

export default App;
