import React from "react";
import ReactDOM from "react-dom/client";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { BrowserRouter, NavLink, Route, Routes } from "react-router-dom";
import { Activity, Database, Gauge, Terminal } from "lucide-react";
import "./styles.css";

const queryClient = new QueryClient();

async function fetchJson(path: string) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`API returned ${response.status}`);
  return response.json();
}

function Layout({ children }: { children: React.ReactNode }) {
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand"><Database size={20} /> NexusDB</div>
        <nav aria-label="Primary navigation">
          <NavLink to="/" end><Gauge size={18} /> Overview</NavLink>
          <NavLink to="/console"><Terminal size={18} /> Console</NavLink>
          <NavLink to="/health"><Activity size={18} /> Health</NavLink>
        </nav>
      </aside>
      <main>{children}</main>
    </div>
  );
}

function Overview() {
  const health = useQuery({ queryKey: ["ready"], queryFn: () => fetchJson("/health/ready"), retry: false });
  const metrics = useQuery({ queryKey: ["metrics"], queryFn: async () => {
    const response = await fetch("/metrics");
    if (!response.ok) throw new Error(`Metrics returned ${response.status}`);
    return response.text();
  }, retry: false });
  const keyCount = metrics.data?.match(/nexusdb_keys\s+([0-9.]+)/)?.[1] ?? "Not reported";
  return (
    <Layout>
      <header><p className="eyebrow">Local engineering console</p><h1>Database overview</h1></header>
      {health.isError && <div className="notice error">Control API unreachable</div>}
      {metrics.isError && <div className="notice error">Metrics endpoint unreachable</div>}
      <section className="grid">
        <article><span>Status</span><strong>{health.data?.status ?? (health.isLoading ? "Loading" : "Unavailable")}</strong></article>
        <article><span>Key count</span><strong>{keyCount}</strong></article>
        <article><span>Replication</span><strong>Not configured</strong></article>
        <article><span>Persistence</span><strong>Snapshot available</strong></article>
      </section>
      {metrics.data && <pre className="metrics" aria-label="Prometheus metrics">{metrics.data}</pre>}
    </Layout>
  );
}

function Console() {
  return <Layout><header><p className="eyebrow">Connected client</p><h1>Command console</h1></header><div className="empty">Command execution is unavailable until the scoped control-plane command endpoint is implemented.</div></Layout>;
}

function Health() {
  const live = useQuery({ queryKey: ["live"], queryFn: () => fetchJson("/health/live"), retry: false });
  const ready = useQuery({ queryKey: ["ready-health"], queryFn: () => fetchJson("/health/ready"), retry: false });
  return <Layout><header><p className="eyebrow">Runtime diagnostics</p><h1>Health</h1></header><pre className="metrics">{JSON.stringify({ live: live.data ?? live.error?.message, ready: ready.data ?? ready.error?.message }, null, 2)}</pre></Layout>;
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<Overview />} />
          <Route path="/console" element={<Console />} />
          <Route path="/health" element={<Health />} />
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  </React.StrictMode>,
);
