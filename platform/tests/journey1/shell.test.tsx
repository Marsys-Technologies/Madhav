import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within, waitFor } from "@testing-library/react";
const state = vi.hoisted(() => ({ path: "/clients/chart-test" }));
vi.mock("next/navigation", () => ({
  usePathname: () => state.path,
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...rest
  }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
import { JourneyShell } from "@/components/journey1/JourneyShell";
import { AppShellBreadcrumb } from "@/components/shared/AppShellBreadcrumb";
const props = {
  user: { uid: "fictional" },
  role: "super_admin",
  chartId: "chart-test",
  fallback: <main>Existing consultation shell</main>,
};
beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("fetch",vi.fn((_url,init?:RequestInit)=>Promise.resolve(Response.json({preferences:{...(init?.body?JSON.parse(String(init.body)):{})}}))));
  state.path = "/clients/chart-test";
});
afterEach(()=>vi.unstubAllGlobals());
describe("Journey 1 shared navigation", () => {
  it("starts collapsed, expands on focus, and persists a pin independently of hover", async () => {
    const { container } = render(
      <JourneyShell {...props}>Chart overview</JourneyShell>,
    );
    const nav = screen.getByRole("navigation", { name: "Primary navigation" });
    expect(nav).toHaveAttribute("data-open", "false");
    fireEvent.focus(within(nav).getByRole("link", { name: /Birth Charts/ }));
    expect(nav).toHaveAttribute("data-open", "true");
    fireEvent.mouseLeave(nav);
    expect(nav).toHaveAttribute("data-open", "true");
    fireEvent.click(
      screen.getByRole("button", { name: "Pin navigation open" }),
    );
    await waitFor(()=>expect(fetch).toHaveBeenCalledWith("/api/account/preferences",expect.objectContaining({method:"PATCH",body:JSON.stringify({navPinned:true})})));
    expect(container.querySelector(".j1-rail-space")).toHaveAttribute(
      "data-pinned",
      "true",
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Release navigation pin" }),
    );
    await waitFor(()=>expect(fetch).toHaveBeenCalledWith("/api/account/preferences",expect.objectContaining({method:"PATCH",body:JSON.stringify({navPinned:false})})));
  });
  it("keeps icon links accessible without the retired global destinations", () => {
    render(<JourneyShell {...props}>Chart overview</JourneyShell>);
    const nav = screen.getByRole("navigation", { name: "Primary navigation" });
    expect(within(nav).getByRole("link", { name: /Birth Charts/ })).toHaveAttribute("aria-current", "location");
    expect(within(nav).getByRole("link", { name: /Atlas/ })).toHaveAttribute(
      "href",
      "/information/atlas",
    );
    expect(within(nav).queryByRole("link", { name: /System Cockpit/ })).toBeNull();
    expect(within(nav).getByRole("link", { name: /Operations/ })).toHaveAttribute("href", "/admin");
    expect(within(nav).getByRole("link", { name: /General Panchang/ })).toHaveAttribute("href", "/panchang");
    expect(
      within(nav).queryByRole("link", {
        name: /audit|performance|almanac/i,
      }),
    ).toBeNull();
  });
  it("makes the background inert while mobile navigation is open and restores focus on Escape", async () => {
    await act(async () => render(<JourneyShell {...props}>Chart overview</JourneyShell>));
    const opener = screen.getByRole("button", { name: "Open navigation" });
    opener.focus();
    fireEvent.click(opener);

    const nav = screen.getByRole("navigation", { name: "Primary navigation" });
    expect(opener.closest(".j1-shell-body")).toHaveAttribute("inert");
    expect(within(nav).getByRole("button", { name: "Close navigation" })).toHaveFocus();

    fireEvent.keyDown(nav, { key: "Escape" });
    expect(opener.closest(".j1-shell-body")).not.toHaveAttribute("inert");
    expect(opener).toHaveFocus();
  });
  it("keeps Consultation and Prediction Review in the chart workspace", async () => {
    state.path = "/clients/chart-test/pariprashna";
    const view = await act(async () =>
      render(<JourneyShell {...props}>Consultation</JourneyShell>),
    );
    expect(screen.getByTestId("chart-page-frame")).toHaveAttribute("data-workspace", "consultation");
    expect(screen.getByRole("main")).toHaveTextContent("Consultation");

    state.path = "/clients/chart-test/samiksha";
    view.rerender(<JourneyShell {...props}>Prediction review</JourneyShell>);
    expect(screen.getByTestId("chart-page-frame")).toHaveAttribute("data-chart-id", "chart-test");
    expect(screen.getByTestId("chart-page-frame")).not.toHaveAttribute("data-workspace");
    expect(screen.getByRole("main")).toHaveTextContent("Prediction review");
    expect(screen.getByRole("navigation", { name: "Primary navigation" })).toBeInTheDocument();
  });
  it("can enter and leave a saved legacy consultation without changing hook order", async () => {
    const view = await act(async () =>
      render(<JourneyShell {...props}>Chart overview</JourneyShell>),
    );
    state.path = "/clients/chart-test/consult/saved-reading";
    view.rerender(<JourneyShell {...props}>Saved reading</JourneyShell>);
    expect(screen.getByText("Existing consultation shell")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Primary navigation" })).toBeNull();

    state.path = "/clients/chart-test/edit";
    view.rerender(<JourneyShell {...props}>Chart details</JourneyShell>);
    expect(screen.getByRole("main")).toHaveTextContent("Chart details");
    expect(screen.getByRole("navigation", { name: "Primary navigation" })).toBeInTheDocument();
  });
});

describe("AppShell breadcrumbs", () => {
  it("gives the breadcrumb and mobile navigation separate semantics", () => {
    render(<AppShellBreadcrumb
      mobileNav={<button>Open navigation menu</button>}
      segments={[{ label: "Birth Charts", href: "/dashboard" }, { label: "Sample chart", current: true }]}
    />);

    const breadcrumb = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(within(breadcrumb).getByRole("link", { name: /Birth Charts/ })).toHaveAttribute("href", "/dashboard");
    expect(within(breadcrumb).getByText("Sample chart")).toHaveAttribute("aria-current", "page");
    expect(breadcrumb).not.toContainElement(screen.getByRole("button", { name: "Open navigation menu" }));
  });

  it("keeps the mobile menu reachable without a breadcrumb", () => {
    render(<AppShellBreadcrumb mobileNav={<button>Open navigation menu</button>} segments={[]} />);
    expect(screen.getByRole("button", { name: "Open navigation menu" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Breadcrumb" })).not.toBeInTheDocument();
  });
});

describe("navigation continuity", () => {
  it("releases the drawer, focuses the active link and stays closed after resizing", async () => {
    const media = Object.assign(new EventTarget(), { matches: false });
    vi.stubGlobal("matchMedia", () => media);
    await act(async () => render(<JourneyShell {...props}>Chart overview</JourneyShell>));
    const opener = screen.getByRole("button", { name: "Open navigation" });
    fireEvent.click(opener);
    expect(screen.queryByRole("button", { name: /Pin navigation/ })).toBeNull();
    const close = screen.getByRole("button", { name: "Close navigation" });
    fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
    const last = screen.getByRole("button", { name: "Sign out" });
    expect(last).toHaveFocus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(close).toHaveFocus();
    act(() => { media.matches = true; media.dispatchEvent(new Event("change")); });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(opener).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("link", { name: /Jātakas · Birth Charts/ })).toHaveFocus();
    act(() => { media.matches = false; media.dispatchEvent(new Event("change")); });
    expect(opener).toHaveFocus();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("announces the visible title preference and one redirected primary location", async () => {
    vi.stubEnv("NEXT_PUBLIC_MARSYS_FLAG_AI_METERING_ENABLED", "true");
    try {
      state.path = "/account/ai-cockpit/consumption";
      await act(async () => render(<JourneyShell {...props} chartId={undefined}>Consumption</JourneyShell>));
      const nav = screen.getByRole("navigation", { name: "Primary navigation" });
      expect(nav.querySelectorAll("[aria-current]")).toHaveLength(1);
      const current = within(nav).getByRole("link", { name: "Upayoga · Usage & costs" });
      expect(current).toHaveAttribute("aria-current", "location");
      await act(async () => fireEvent.click(screen.getByRole("button", { name: /titles in English/ })));
      expect(current).toHaveAccessibleName("Usage & costs · Upayoga");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

vi.mock("firebase/auth", () => ({ signOut: vi.fn() }));
vi.mock("@/lib/firebase/client", () => ({ auth: {} }));
import { AppShell } from "@/components/shared/AppShell";

describe("exit protection", () => {
  it.each(["journey", "alternate", "drawer"])("shields content and allows retry after refusal on %s", async frame => {
    let respond!: (value: Response) => void;
    const pending = new Promise<Response>(resolve => { respond = resolve; });
    const remove = vi.fn().mockReturnValueOnce(pending).mockResolvedValueOnce(Response.json({}, { status: 503 }));
    vi.stubGlobal("fetch", vi.fn((_url, init?: RequestInit) => init?.method === "DELETE"
      ? remove() : Promise.resolve(Response.json({ preferences: {} }))));
    await act(async () => render(frame === "journey"
      ? <JourneyShell {...props}>Restricted view</JourneyShell>
      : <AppShell user={props.user} profile={{role: "super_admin"}}>Restricted view</AppShell>));
    if (frame === "drawer") fireEvent.click(screen.getByRole("button", { name: "Open navigation" }));
    const button = screen.getByRole("button", { name: "Sign out" });
    const cleared = vi.fn();
    window.addEventListener("madhav:session-invalidated", cleared, { once: true });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(remove).toHaveBeenCalledOnce();
    expect(cleared).toHaveBeenCalledOnce();
    expect(screen.queryByText("Restricted view")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Signing out");
    respond(Response.json({}, { status: 503 }));
    expect(await screen.findByRole("alert")).toHaveTextContent("may still be active");
    expect(screen.queryByText("Restricted view")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry sign out" }));
    await screen.findByRole("alert");
    expect(remove).toHaveBeenCalledTimes(2);
  });
});

import { ExitBoundary } from "@/components/nav/ExitBoundary";

describe("persistent application boundary", () => {
  it("does not subscribe a public route or alter its controls", () => {
    const channel = vi.fn();
    vi.stubGlobal("BroadcastChannel", channel);
    const view = render(<ExitBoundary><button>Sign in</button></ExitBoundary>);
    expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
    expect(channel).not.toHaveBeenCalled();
    view.unmount();
  });

  it("shields a cached route during Back while pending and after refusal", async () => {
    let respond!: (value: Response) => void;
    const pending = new Promise<Response>(resolve => { respond = resolve; });
    vi.stubGlobal("fetch", vi.fn((_url, init?: RequestInit) => init?.method === "DELETE"
      ? pending : Promise.resolve(Response.json({ preferences: {} }))));
    const clearCache = vi.fn();
    const view = await act(async () => render(
      <ExitBoundary clearCache={clearCache}><JourneyShell {...props}>Chart</JourneyShell></ExitBoundary>,
    ));
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(clearCache).toHaveBeenCalledOnce();
    view.rerender(<ExitBoundary><main>Cached chart</main></ExitBoundary>);
    expect(screen.getByRole("status")).toHaveTextContent("Signing out");
    expect(screen.queryByText("Cached chart")).toBeNull();
    respond(Response.json({}, { status: 503 }));
    await screen.findByRole("alert");
    view.rerender(<ExitBoundary><main>Cached dashboard</main></ExitBoundary>);
    expect(screen.queryByText("Cached dashboard")).toBeNull();
    expect(screen.getByRole("button", { name: "Retry sign out" })).toBeEnabled();
  });
});
