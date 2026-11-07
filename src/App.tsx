import { useCallback, useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";

import { Toaster } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { HomePage } from "@/features/home/HomePage";
import { WorkspacePage } from "@/features/workspace/WorkspacePage";
import { useCaptureStatusSync } from "@/hooks/useCaptureEvents";
import type { ProjectId } from "@/types/domain";

type Route = { page: "home" } | { page: "workspace"; projectId: ProjectId };

export function App() {
  const [route, setRoute] = useState<Route>({ page: "home" });
  const [version, setVersion] = useState<string | null>(null);
  const goHome = useCallback(() => setRoute({ page: "home" }), []);
  const openProject = useCallback((projectId: ProjectId) => setRoute({ page: "workspace", projectId }), []);

  useCaptureStatusSync();

  useEffect(() => {
    getVersion()
      .then(setVersion)
      .catch((error: unknown) => console.error("Unable to read the application version.", error));
  }, []);

  return (
    <TooltipProvider delayDuration={200}>
      <div className="flex h-screen w-screen flex-col overflow-hidden bg-background text-foreground">
        <div className="min-h-0 flex-1">
          {route.page === "home" ? (
            <HomePage onOpen={openProject} />
          ) : (
            <WorkspacePage key={route.projectId} projectId={route.projectId} onHome={goHome} />
          )}
        </div>
        <footer className="flex h-6 shrink-0 items-center justify-end px-3 text-[10px] text-muted-foreground select-none">
          {version !== null && `v${version}`}
        </footer>
      </div>
      <Toaster />
    </TooltipProvider>
  );
}
