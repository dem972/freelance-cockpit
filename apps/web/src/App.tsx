import { lazy, Suspense, useState } from "react";
import type { Alert } from "@fc/engine/cockpit";
import { AlertsBell } from "@/components/alerts";
import { DEMO, OUTILS, PILOTAGE, AppSidebar } from "@/components/app-sidebar";
import { CopilotButton } from "@/components/copilot";
import { YearSelect } from "@/components/YearSelect";
import { Separator } from "@/components/ui/separator";
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useApi } from "@/lib/api";
import { useRoute, type Route } from "@/lib/router";
import { useTheme } from "@/lib/theme";
import { currentYear } from "@/lib/year";
import { Cockpit } from "@/pages/Cockpit";
import { Rapports } from "@/pages/Rapports";
import { Reglages } from "@/pages/Reglages";
import { Saisie } from "@/pages/Saisie";
import { Simulator } from "@/pages/Simulator";
import { Veille } from "@/pages/Veille";

/** AGPL-3.0 §13: users interacting over a network must be offered the source. */
const UPSTREAM = "https://github.com/dem972/freelance-cockpit";
const SOURCE_URL =
  import.meta.env.VITE_SOURCE_URL !== undefined && import.meta.env.VITE_SOURCE_URL !== ""
    ? import.meta.env.VITE_SOURCE_URL
    : UPSTREAM;

// Demo mode is a separate route and bundle, enabled by a build-time flag.
const DEMO_ENABLED = import.meta.env.VITE_DEMO !== "false";
const Demo = lazy(() => import("@/pages/Demo"));

function Page({ route, year }: { route: Route; year: number }) {
  switch (route) {
    case "/simulateur":
      return <Simulator year={year} />;
    case "/saisie":
      return <Saisie year={year} />;
    case "/rapports":
      return <Rapports year={year} />;
    case "/veille":
      return <Veille />;
    case "/reglages":
      return <Reglages year={year} />;
    case "/demo":
      return DEMO_ENABLED ? (
        <Suspense fallback={<p className="text-muted-foreground">Chargement…</p>}>
          <Demo />
        </Suspense>
      ) : (
        <Cockpit year={year} />
      );
    default:
      return <Cockpit year={year} />;
  }
}

export function App() {
  const route = useRoute();
  const { theme, setTheme } = useTheme();
  const [year, setYear] = useState(currentYear);
  const item = [...PILOTAGE, ...OUTILS, DEMO].find((n) => n.route === route) ?? PILOTAGE[0];
  // Refetched on every page change, so saving data elsewhere refreshes the count.
  const alerts = useApi<Alert[]>(`/alerts?year=${String(year)}&r=${route}`);
  return (
    <TooltipProvider delayDuration={200}>
      <SidebarProvider>
        <AppSidebar
          route={route}
          year={year}
          demo={DEMO_ENABLED}
          theme={theme}
          onTheme={setTheme}
        />
        <SidebarInset className="min-w-0">
          <header className="flex h-14 shrink-0 items-center gap-2 border-b px-4">
            <SidebarTrigger className="-ml-1" aria-label="Afficher ou masquer le menu" />
            <Separator orientation="vertical" className="mr-2 data-[orientation=vertical]:h-4" />
            <span className="text-sm font-medium">{item?.label}</span>
            <span className="ml-auto hidden text-xs text-muted-foreground md:inline">
              Estimations indicatives, sans valeur de conseil fiscal
            </span>
            <div className="ml-auto flex items-center gap-2 md:ml-2">
              <YearSelect year={year} onYear={setYear} />
              <AlertsBell alerts={alerts.data ?? []} reload={alerts.reload} />
              {/* The copilot reads and writes the current year only. */}
              {year === currentYear() && <CopilotButton />}
            </div>
          </header>
          <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 md:px-6">
            {/* Keyed by year: a draft of one year must never be saved into another. */}
            <Page key={year} route={route} year={year} />
          </main>
          <footer className="mx-auto w-full max-w-6xl px-4 pb-6 text-xs text-muted-foreground md:px-6">
            Estimations indicatives, sans valeur de conseil fiscal ou comptable. Vérifie toujours
            avec les simulateurs officiels. Logiciel libre sous licence AGPL-3.0 :{" "}
            <a
              href={SOURCE_URL}
              target="_blank"
              rel="noreferrer"
              className="text-primary hover:underline"
            >
              code source
            </a>
            .
          </footer>
        </SidebarInset>
      </SidebarProvider>
      <Toaster theme={theme} richColors closeButton />
    </TooltipProvider>
  );
}
