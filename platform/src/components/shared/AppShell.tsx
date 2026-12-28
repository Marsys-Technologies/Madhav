'use client'

import type { ReactNode } from 'react'
import { AppShellRail, ShellPreferences } from './AppShellRail'
import { AppShellBreadcrumb, type BreadcrumbSegment } from './AppShellBreadcrumb'
import { TitleToggle } from '@/components/journey1/Titles'

export type { BreadcrumbSegment }

interface AppShellProps {
  children?: ReactNode
  user: { uid: string; email?: string; name?: string }
  profile: { role: 'super_admin' | 'guest'; status?: string }
  breadcrumb?: BreadcrumbSegment[]
}

export function AppShell({ children, user, profile, breadcrumb = [] }: AppShellProps) {
  return (
    <ShellPreferences uid={user.uid}>
      <div className="flex h-[100dvh] bg-background text-foreground">
        <AppShellRail mainId="main-content" role={profile.role} identity={user.name ?? user.email}>
          {opener => <>
            <AppShellBreadcrumb
              segments={breadcrumb}
              mobileNav={opener}
              titleToggle={<TitleToggle />}
            />
        <main
          id="main-content"
          tabIndex={-1}
          className="folio-page-surface page-ascend min-h-0 min-w-0 flex-1 overflow-auto has-[[data-testid=v2-chat-shell]]:flex has-[[data-testid=v2-chat-shell]]:flex-col has-[[data-testid=v2-chat-shell]]:overflow-hidden has-[[data-testid=historical-reading]]:flex has-[[data-testid=historical-reading]]:flex-col has-[[data-testid=historical-reading]]:overflow-hidden motion-reduce:animate-none"
        >{children}</main>
          </>}
        </AppShellRail>
      </div>
    </ShellPreferences>
  )
}
