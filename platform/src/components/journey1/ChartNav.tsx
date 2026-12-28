"use client";
import styles from "./ChartNav.module.css";
import Link from "next/link";
import { PageTitle, type PageName } from "./Titles";
export function ChartNav({
  chartId,
  canBuild,
  active = "overview",
}: {
  chartId: string;
  canBuild: boolean;
  active?: PageName;
}) {
  const base = `/clients/${chartId}`;
  const tabs: { name: PageName; href: string }[] = [
    { name: "overview", href: base },
    { name: "consultation", href: `${base}/pariprashna` },
    { name: "almanac", href: `${base}/panchang` },
    { name: "review", href: `${base}/samiksha` },
    { name: "followups", href: `${base}/pratikruti` },
    { name: "events", href: `${base}/timeline` },
  ];
  if (canBuild) tabs.push({ name: "preparation", href: `${base}/nirmana` });
  return (
    <nav className={`j1-chart-tabs ${styles.tabs}`} aria-label="Chart workspace">
      {tabs.map((t) => (
        <Link
          key={t.name}
          href={t.href}
          aria-current={active === t.name ? "page" : undefined}
          onFocus={(event) =>
            event.currentTarget.scrollIntoView?.({ block: "nearest", inline: "nearest" })
          }
        >
          <PageTitle name={t.name} as="span" compact />
        </Link>
      ))}
    </nav>
  );
}
