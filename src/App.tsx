import { useEffect, useRef, useState } from 'react';
import { MotionConfig, AnimatePresence, motion } from 'framer-motion';
import { AmbientBackdrop } from './components/AmbientBackdrop';
import { TopBar, type AppRoute } from './components/TopBar';
import { UploadWorkspace } from './components/UploadWorkspace';
import { DataUnderstandingView } from './components/DataUnderstandingView';
import { DashboardStudio } from './components/DashboardStudio';
import { FormalReportView } from './components/FormalReportView';
import { getMuted, playSuccessChime, setMuted } from './utils/sound';
import type {
  ChartConfigSpec,
  FormalReportConfig,
  WorkspaceDetail,
  WorkspaceSummary,
} from './types/workspace';

export default function App() {
  const [route, setRoute] = useState<AppRoute>('upload');
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [activeWorkspace, setActiveWorkspace] = useState<WorkspaceDetail | null>(null);
  const [muted, setMutedState] = useState<boolean>(() => getMuted());
  const [isProfiling, setIsProfiling] = useState(false);
  const [isQuickLaunching, setIsQuickLaunching] = useState(false);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [chartCaptures, setChartCaptures] = useState<Record<string, string>>({});
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const refreshWorkspaces = async () => {
    try {
      const res = await fetch('/api/workspaces');
      if (!res.ok) return;
      const data = (await res.json()) as { workspaces?: WorkspaceSummary[] };
      if (Array.isArray(data.workspaces)) {
        setWorkspaces(data.workspaces);
      }
    } catch {
      // Ignore transient boot check
    }
  };

  useEffect(() => {
    refreshWorkspaces();
  }, []);

  const handleToggleMute = () => {
    const next = !muted;
    setMutedState(next);
    setMuted(next);
  };

  const handleStartNewUpload = () => {
    setRoute('upload');
    window.setTimeout(() => {
      fileInputRef.current?.click();
    }, 60);
  };

  const handleWorkspaceDeleted = (id: string) => {
    setWorkspaces((prev) => prev.filter((w) => w.id !== id));
    if (activeWorkspace?.id === id) {
      setActiveWorkspace(null);
      setChartCaptures({});
      setRoute('upload');
    }
  };

  const runProfileOnWorkspace = async (ws: WorkspaceDetail): Promise<WorkspaceDetail | null> => {
    setGlobalError(null);
    setIsProfiling(true);
    try {
      const res = await fetch(`/api/workspaces/${encodeURIComponent(ws.id)}/profile`, {
        method: 'POST',
      });
      const data = (await res.json()) as { workspace?: WorkspaceDetail; error?: string };
      if (!res.ok || !data.workspace) {
        throw new Error(data.error || 'Profiling failed.');
      }
      setActiveWorkspace(data.workspace);
      await refreshWorkspaces();
      playSuccessChime();
      return data.workspace;
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Deep analysis failed.');
      return null;
    } finally {
      setIsProfiling(false);
    }
  };

  const ensureWorkspaceReady = async (
    ws: WorkspaceDetail,
    target: 'understand' | 'dashboard' | 'report'
  ) => {
    setRoute(target);
    if (ws.profiles && ws.profiles.length > 0 && ws.dashboard) {
      return;
    }
    await runProfileOnWorkspace(ws);
  };

  const handleQuickLaunchFixture = async (
    fixtureName: string,
    target: 'understand' | 'dashboard' | 'report'
  ) => {
    setGlobalError(null);
    setIsQuickLaunching(true);
    try {
      const res = await fetch(
        `/api/workspaces/load-fixture/${encodeURIComponent(fixtureName)}`,
        { method: 'POST' }
      );
      const data = (await res.json()) as { workspace?: WorkspaceDetail; error?: string };
      if (!res.ok || !data.workspace) {
        throw new Error(data.error || 'Failed to load sample dataset.');
      }
      setActiveWorkspace(data.workspace);
      setChartCaptures({});
      await refreshWorkspaces();
      playSuccessChime();
      setRoute(target);
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : 'Could not launch sample dataset.');
    } finally {
      setIsQuickLaunching(false);
    }
  };

  const handleNavigate = async (target: AppRoute) => {
    setGlobalError(null);
    if (target === 'upload') {
      setRoute('upload');
      return;
    }

    // If no workspace is loaded yet, auto-load the first saved workspace or default regional sales fixture
    if (!activeWorkspace) {
      if (workspaces.length > 0) {
        setIsQuickLaunching(true);
        try {
          const res = await fetch(`/api/workspaces/${encodeURIComponent(workspaces[0].id)}`);
          const data = (await res.json()) as { workspace?: WorkspaceDetail };
          if (res.ok && data.workspace) {
            setActiveWorkspace(data.workspace);
            await ensureWorkspaceReady(data.workspace, target);
            return;
          }
        } finally {
          setIsQuickLaunching(false);
        }
      }
      await handleQuickLaunchFixture('regional_sales_2026.csv', target);
      return;
    }

    await ensureWorkspaceReady(activeWorkspace, target);
  };

  const handleChartsSaved = (charts: ChartConfigSpec[]) => {
    setActiveWorkspace((prev) =>
      prev && prev.dashboard
        ? {
            ...prev,
            dashboard: {
              ...prev.dashboard,
              charts,
            },
          }
        : prev
    );
  };

  const handleReportSaved = (report: FormalReportConfig) => {
    setActiveWorkspace((prev) => (prev ? { ...prev, report } : prev));
  };

  return (
    <MotionConfig reducedMotion="user">
      <div className="min-h-screen flex flex-col text-slate-900">
        <AmbientBackdrop />

        <TopBar
          activeRoute={route}
          onNavigate={handleNavigate}
          hasWorkspace={Boolean(activeWorkspace)}
          isBusyStage={isQuickLaunching}
          muted={muted}
          onToggleMute={handleToggleMute}
          onStartNewUpload={handleStartNewUpload}
        />

        {globalError && (
          <div className="mx-auto w-full max-w-[1440px] px-6 pt-4">
            <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900">
              {globalError}
            </div>
          </div>
        )}

        <main className="flex-1">
          <AnimatePresence mode="wait">
            {route === 'upload' && (
              <motion.div
                key="upload"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.2 }}
              >
                <UploadWorkspace
                  workspaces={workspaces}
                  activeWorkspace={activeWorkspace}
                  fileInputRef={fileInputRef}
                  onWorkspaceLoaded={(ws) => {
                    setActiveWorkspace(ws);
                    setChartCaptures({});
                  }}
                  onWorkspaceDeleted={handleWorkspaceDeleted}
                  onRefreshWorkspaces={refreshWorkspaces}
                  onProceedToUnderstand={(ws) => ensureWorkspaceReady(ws, 'understand')}
                  onProceedToDashboard={(ws) => ensureWorkspaceReady(ws, 'dashboard')}
                  onProceedToReport={(ws) => ensureWorkspaceReady(ws, 'report')}
                  onQuickLaunchFixture={handleQuickLaunchFixture}
                  isQuickLaunching={isQuickLaunching}
                />
              </motion.div>
            )}

            {route === 'understand' && activeWorkspace && (
              <motion.div
                key="understand"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.2 }}
              >
                <DataUnderstandingView
                  workspace={activeWorkspace}
                  isProfiling={isProfiling}
                  onRunProfiling={async () => {
                    await runProfileOnWorkspace(activeWorkspace);
                  }}
                  onWorkspaceUpdated={(ws) => setActiveWorkspace(ws)}
                  onOpenDashboard={() => setRoute('dashboard')}
                />
              </motion.div>
            )}

            {route === 'dashboard' && activeWorkspace && activeWorkspace.dashboard && (
              <motion.div
                key="dashboard"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.2 }}
              >
                <DashboardStudio
                  workspace={activeWorkspace}
                  onChartsSaved={handleChartsSaved}
                  onOpenReport={(captures) => {
                    setChartCaptures(captures);
                    setRoute('report');
                  }}
                />
              </motion.div>
            )}

            {route === 'report' && activeWorkspace && (
              <motion.div
                key="report"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.2 }}
              >
                <FormalReportView
                  workspace={activeWorkspace}
                  initialCaptures={chartCaptures}
                  onReportSaved={handleReportSaved}
                />
              </motion.div>
            )}
          </AnimatePresence>
        </main>
      </div>
    </MotionConfig>
  );
}
