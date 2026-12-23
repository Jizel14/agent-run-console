import { useEffect, useState } from "react";
import { api, session, whenSignedOut } from "./lib/api";
import { Link, usePath } from "./lib/hooks";
import { Approvals } from "./pages/Approvals";
import { Login } from "./pages/Login";
import { RunDetail } from "./pages/RunDetail";
import { Runs } from "./pages/Runs";

type Theme = "auto" | "light" | "dark";
const NEXT: Record<Theme, Theme> = { auto: "light", light: "dark", dark: "auto" };

export function App() {
  const path = usePath();
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [theme, setTheme] = useState<Theme>(() => (localStorage.getItem("theme") as Theme | null) ?? "auto");

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("theme", theme);
  }, [theme]);

  useEffect(() => {
    whenSignedOut(() => setSignedIn(false));
    session().then(
      () => setSignedIn(true),
      () => setSignedIn(false),
    );
  }, []);

  if (signedIn === null) return null;
  if (!signedIn) return <Login onDone={() => setSignedIn(true)} />;

  const runId = /^\/runs\/([0-9a-f-]{36})$/.exec(path)?.[1];
  const current = (on: boolean) => (on ? "page" : undefined);

  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <nav className="top" aria-label="Main">
        <span className="brand">Agent Run Console</span>
        <Link href="/" aria-current={current(path === "/" || !!runId)}>Runs</Link>
        <Link href="/approvals" aria-current={current(path === "/approvals")}>Approvals</Link>
        <span className="spacer" />
        <button type="button" onClick={() => setTheme(NEXT[theme])}>Theme: {theme}</button>
        <button type="button" onClick={() => void api("/v1/session", "DELETE").finally(() => setSignedIn(false))}>Sign out</button>
      </nav>
      <main id="main">
        {runId ? <RunDetail key={runId} id={runId} /> : path === "/approvals" ? <Approvals /> : path === "/" ? <Runs /> : <p>Page not found.</p>}
      </main>
    </>
  );
}
