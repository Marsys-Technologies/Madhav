"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { UserRound } from "lucide-react";
import { Signature } from "./Signature";
import { TitleToggle } from "./Titles";
import { AccountPreferencesProvider, useAccountPreferences } from "@/components/account/AccountPreferencesProvider";
import { AppShellRail } from "@/components/shared/AppShellRail";
import { onDirectoryHome } from "@/components/nav/primary";

type JourneyShellProps = {
  children: ReactNode;
  user: { uid: string; name?: string; email?: string };
  role: string;
  chartId?: string;
  fallback?: ReactNode;
};
export function JourneyShell(props: JourneyShellProps) {
  return <AccountPreferencesProvider userId={props.user.uid}><JourneyShellBody {...props}/></AccountPreferencesProvider>;
}
function JourneyShellBody({
  children,
  user,
  role,
  chartId,
  fallback,
}: JourneyShellProps) {
  const path = usePathname();
  const account = useAccountPreferences();
  const isJourney1 =
    !chartId ||
    path === `/clients/${chartId}` ||
    path === `/clients/${chartId}/edit` ||
    path === `/clients/${chartId}/nirmana` ||
    path === `/clients/${chartId}/reports` ||
    path === `/clients/${chartId}/pratikruti` ||
    path === `/clients/${chartId}/samiksha` ||
    path === `/clients/${chartId}/panchang` ||
    path === `/clients/${chartId}/pariprashna`;
  if (!isJourney1 && fallback) return fallback;
  return (
    <div
      className="j1 j1-shell"
      data-testid="chart-page-frame"
      data-chart-id={chartId}
      data-reduced-motion={account?.preferences.reducedMotion}
      style={{'--account-text-scale': account?.preferences.textScale ?? 1} as React.CSSProperties}
      data-workspace={path === `/clients/${chartId}/pariprashna` ? "consultation" : undefined}
    >
      <AppShellRail role={role} mainId="journey-main">
        {opener => <>
        <header className="j1-topbar folio-nav-surface">
          <div className="j1-topbar-brand">
            {opener}
            <Link onClick={onDirectoryHome} href="/dashboard" aria-label="Madhav — Birth Charts" className="j1-shell-wordmark folio-nav-control">
              <Signature />
            </Link>
          </div>
          <div className="j1-topbar-actions">
            <span className="j1-note folio-nav-identity">{user.name ?? user.email}</span>
            <TitleToggle />
            <Link
              className="j1-icon folio-nav-control"
              href="/account"
              aria-label="My Account"
            >
              <UserRound size={20} />
            </Link>
          </div>
        </header>
        <main className="j1-content" id="journey-main" tabIndex={-1}>
          {children}
        </main>
        </>}
      </AppShellRail>
    </div>
  );
}
