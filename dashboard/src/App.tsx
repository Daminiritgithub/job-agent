import { useEffect, useState, type ReactNode } from "react";
import { Applications } from "./Applications";
import { Approvals } from "./Approvals";
import { useData } from "./api";
import { Jobs } from "./Jobs";
import { Bolt, Brand, Icon, OWNER, type IconName } from "./Look";
import { Overview, type OverviewData } from "./Overview";
import { Profile } from "./Profile";
import { Responses } from "./Responses";
import { Resumes } from "./Resumes";
import { Settings } from "./Settings";

const PAGES: Record<string, { label: string; content?: ReactNode }> = {
  overview: { label: "Home" },
  matches: { label: "Matches", content: <Jobs key="matches" matchesOnly /> },
  jobs: { label: "Jobs", content: <Jobs key="jobs" matchesOnly={false} /> },
  resumes: { label: "Resumes", content: <Resumes /> },
  applications: { label: "Applications", content: <Applications /> },
  approvals: { label: "Approvals", content: <Approvals /> },
  responses: { label: "Responses", content: <Responses /> },
  profile: { label: "Profile", content: <Profile /> },
  settings: { label: "Settings", content: <Settings /> },
};

type View =
  | { name: "loading" }
  | { name: "signed-out" }
  | { name: "unavailable" }
  | { name: "signed-in" };

/** The pages kept within reach of the thumb on a phone. */
const TABS = ["overview", "matches", "approvals", "applications"];

const LOGIN_ERRORS: Record<string, string> = {
  not_allowed: "This Google account doesn't have access. Sign in with the owner's account.",
  failed: "Sign-in didn't finish. Please try again.",
};

export function App() {
  const [view, setView] = useState<View>({ name: "loading" });

  async function load() {
    try {
      const response = await fetch("/api/status");
      if (response.status === 401) return setView({ name: "signed-out" });
      if (!response.ok) throw new Error(`Status ${response.status}`);
      setView({ name: "signed-in" });
    } catch {
      setView({ name: "unavailable" });
    }
  }

  useEffect(() => { void load(); }, []);

  if (view.name === "loading") return <main className="center" aria-busy="true"><p>Loading…</p></main>;
  if (view.name === "signed-out") return <SignIn />;
  if (view.name === "unavailable") {
    return (
      <main className="center">
        <h1>Can't reach the server</h1>
        <p>Your data is safe. Check your connection, then try again.</p>
        <button className="button" onClick={() => { setView({ name: "loading" }); void load(); }}>Try again</button>
      </main>
    );
  }
  return <Home onSignedOut={() => setView({ name: "signed-out" })} />;
}

function SignIn() {
  const error = LOGIN_ERRORS[new URLSearchParams(location.search).get("error") ?? ""];
  return (
    <main className="welcome">
      <Bolt className="strike" />
      <h1>{OWNER}'s job search, always on.</h1>
      <p>Finds jobs that fit, scores each one, and gets the resume ready.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <a className="button" href="/api/auth/login">Sign in with Google</a>
      <p className="fine">Private to {OWNER}. No other account can sign in. <a href="/privacy.html">Privacy</a></p>
    </main>
  );
}

function Home({ onSignedOut }: { onSignedOut: () => void }) {
  const page = usePage();
  const overview = useData<OverviewData>("/overview");
  const [menuOpen, setMenuOpen] = useState(false);
  const [error, setError] = useState("");
  const { reload } = overview;
  const counts = overview.data?.counts;
  const badges: Record<string, number | undefined> = { approvals: counts?.approvals, responses: counts?.emails };

  // Keeps the numbers beside the page names fresh.
  useEffect(() => { setMenuOpen(false); void reload(); }, [page, reload]);

  async function signOut() {
    try {
      const response = await fetch("/api/auth/logout", { method: "POST" });
      if (!response.ok) throw new Error();
      onSignedOut();
    } catch {
      setError("Sign-out failed. Please try again.");
    }
  }

  const link = (name: string) => (
    <a key={name} href={`#${name}`} aria-current={page === name ? "page" : undefined} onClick={() => setMenuOpen(false)}>
      <Icon name={name as IconName} /><span>{PAGES[name]!.label}</span>
      {Boolean(badges[name]) && <b className="badge">{badges[name]}<span className="hidden"> waiting</span></b>}
    </a>
  );

  return (
    <div className="app">
      <header className={menuOpen ? "side open" : "side"}>
        <a className="home" href="#overview" aria-label={`${OWNER} Job Agent, home`}><Brand /></a>
        <nav id="pages" aria-label="Pages">{Object.keys(PAGES).map(link)}</nav>
        <button className="quiet signout" onClick={signOut}>Sign out</button>
      </header>
      <main className="page" key={page}>
        {error && <p className="error" role="alert">{error}</p>}
        {page === "overview" ? <Overview {...overview} /> : PAGES[page]!.content}
      </main>
      <nav className="tabs" aria-label="Main pages">
        {TABS.map(link)}
        <button aria-expanded={menuOpen} aria-controls="pages" onClick={() => setMenuOpen(!menuOpen)}><Icon name="more" /><span>More</span></button>
      </nav>
      <Celebration />
    </div>
  );
}

/** A flash of lightning when an application is recorded. */
function Celebration() {
  const [job, setJob] = useState("");
  useEffect(() => {
    let timer = 0;
    const show = (event: Event) => {
      setJob((event as CustomEvent<string>).detail);
      clearTimeout(timer);
      timer = window.setTimeout(() => setJob(""), 5000);
    };
    addEventListener("applied", show);
    return () => { removeEventListener("applied", show); clearTimeout(timer); };
  }, []);
  return (
    <div className="toast-area" role="status">
      {job && <div className="toast"><Bolt /><span><strong>Applied. Well done, {OWNER}!</strong><small>{job}</small></span></div>}
    </div>
  );
}

/** Keeps the page in the address, so Back and Refresh work. */
function usePage() {
  const read = () => (location.hash.slice(1) in PAGES ? location.hash.slice(1) : "overview");
  const [page, setPage] = useState(read);
  useEffect(() => {
    const update = () => { setPage(read()); scrollTo(0, 0); };
    addEventListener("hashchange", update);
    return () => removeEventListener("hashchange", update);
  }, []);
  return page;
}
