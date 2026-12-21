import { useEffect, useMemo, useState } from "react";
import { displayName } from "../services/format";
import { Link } from "react-router-dom";
import { ActiveFilterChips, applyFilters, dateFilterOptions, FilterButton, type FilterField, type FilterValues } from "../components/FilterButton";
import { PageHeader } from "../components/PageHeader";
import { PaginationControls } from "../components/PaginationControls";
import { apiRequest } from "../services/api";

// Activity log (super admins): every change made through the app, plus sign-ins and sign-outs, newest first.

export interface AuditItem {
  id: number;
  occurredAt: string;
  actorId: number | null;
  actorUsername: string | null;
  /** The account's full name when it has one, else the username. */
  actorName?: string | null;
  actorRole: string | null;
  branchName: string | null;
  kind: string;
  summary: string;
  action: string;
  loanId: number | null;
  ip: string | null;
}
interface AuditPage { items: AuditItem[]; page: number; pageSize: number; total: number }
interface Actor { id: number; username: string }

export const KIND_LABELS: Record<string, string> = {
  signin: "Sign-in", payments: "Payment", actions: "Action taken", uploads: "Upload", loans: "Loan",
  members: "Member", accounts: "Account", branches: "Branch", settings: "Settings", other: "Other"
};
const KIND_FILTERS: Array<readonly [string, string]> = [
  ["signin", "Sign-ins"], ["payments", "Payments"], ["actions", "Actions taken"], ["uploads", "Uploads"], ["loans", "Loans"],
  ["members", "Members"], ["accounts", "Accounts"], ["branches", "Branches"], ["settings", "Settings"]
];
export const ROW_OPTIONS = [10, 50, 100] as const;
const ROWS_KEY = "activityLogRows";
/** The last rows-per-page choice, kept in this browser. */
function savedRows() {
  const value = Number(typeof localStorage === "undefined" ? NaN : localStorage.getItem(ROWS_KEY));
  return (ROW_OPTIONS as readonly number[]).includes(value) ? value : 50;
}
const ROLE_LABELS: Record<string, string> = { super_admin: "Super admin", branch_admin: "Admin", staff: "Collector", las: "LAS" };

/** "2026-12-17 09:05:00" → "Dec 17, 2026" and "9:05 AM" (the server already sends local time). */
function when(value: string) {
  const date = new Date(value.replace(" ", "T"));
  if (Number.isNaN(date.getTime())) return { day: value, time: "" };
  return {
    day: date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }),
    time: date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
  };
}

/** Failed sign-ins and lockouts stand out; they may need a look. */
const isWarning = (item: AuditItem) => item.action === "auth.failed" || item.action === "auth.lockout";

function Who({ item }: { item: AuditItem }) {
  if (!item.actorUsername) return <span className="text-slate-500">{item.action.startsWith("auth.") ? "Not signed in" : "Unknown"}</span>;
  const role = item.actorRole ? ROLE_LABELS[item.actorRole] ?? item.actorRole : "";
  return <span className="min-w-0">
    <span className="block truncate font-semibold text-slate-900">{item.actorName || item.actorUsername}</span>
    <span className="block truncate text-xs text-slate-500">{[role, item.branchName].filter(Boolean).join(" · ")}</span>
  </span>;
}

function What({ item }: { item: AuditItem }) {
  return <span className="min-w-0">
    <span className={`block break-words ${isWarning(item) ? "font-semibold text-red-800" : "text-slate-900"}`}>{item.summary}</span>
    {item.loanId && <Link to={`/loan-details/${item.loanId}`} className="text-xs font-semibold text-brand-700 underline-offset-2 hover:underline">Open loan</Link>}
  </span>;
}

function KindBadge({ item }: { item: AuditItem }) {
  return <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${
    isWarning(item) ? "bg-red-50 text-red-800 ring-1 ring-red-200" : "bg-slate-100 text-slate-700"}`}>
    {isWarning(item) ? "Failed sign-in" : KIND_LABELS[item.kind] ?? item.kind}
  </span>;
}

export function ActivityLogPage() {
  const [filters, setFilters] = useState<FilterValues>({ date: "7d" });
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState(savedRows);
  const [data, setData] = useState<AuditPage | null>(null);
  const [actors, setActors] = useState<Actor[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);

  const fields = useMemo<FilterField[]>(() => [
    { key: "kind", label: "Kind", allLabel: "Everything", display: "chips", options: KIND_FILTERS },
    { key: "actorId", label: "Person", allLabel: "Everyone", display: "select", options: actors.map(actor => [String(actor.id), actor.username] as const) },
    { key: "date", label: "Date", allLabel: "Any date", options: dateFilterOptions(), isDate: true }
  ], [actors]);

  const queryString = applyFilters(new URLSearchParams({ page: String(page), pageSize: String(rows) }), filters).toString();

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    apiRequest<AuditPage>(`/audit-log?${queryString}`)
      .then(result => { if (active) setData(result); })
      .catch(e => { if (active) { setError(e instanceof Error ? e.message : "Unable to load the activity log"); setData(null); } })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [queryString, refresh]);

  useEffect(() => {
    apiRequest<Actor[]>("/audit-log/actors").then(setActors).catch(() => undefined);
  }, [refresh]);

  function changeFilters(change: FilterValues) {
    setFilters(current => ({ ...current, ...change }));
    setPage(1);
  }

  function changeRows(value: number) {
    setRows(value);
    setPage(1);
    try { localStorage.setItem(ROWS_KEY, String(value)); } catch { /* Private mode: the choice lasts until reload. */ }
  }

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const resultLabel = data ? `${data.total.toLocaleString()} ${data.total === 1 ? "entry" : "entries"}` : undefined;

  return <div className="grid gap-4">
    <PageHeader title="Activity log" description="Who did what, and when: every change made in the app, plus sign-ins and sign-outs. Newest first."
      actions={<button type="button" className="btn-muted" onClick={() => setRefresh(value => value + 1)}>Refresh</button>} />

    <section className="panel p-4">
      <div className="flex flex-wrap items-center gap-3">
        <FilterButton fields={fields} values={filters} onChange={changeFilters} resultLabel={resultLabel} />
        {data && <p className="text-sm text-slate-600" aria-live="polite">{resultLabel}</p>}
      </div>
      <ActiveFilterChips className="mt-3" fields={fields} values={filters} onChange={changeFilters} />
    </section>

    {error && <p role="alert" className="panel p-4 text-sm text-red-700">{error}</p>}

    <section className="panel min-w-0 p-4" aria-busy={loading} aria-label="Activity">
      {loading && !data ? <p role="status" className="py-8 text-center text-sm text-slate-600">Loading the activity log…</p>
        : data && data.items.length === 0 ? <p className="py-8 text-center text-sm text-slate-600">Nothing recorded for these filters. Try a longer date range.</p>
        : data && <div className={loading ? "opacity-70" : ""}>
          {/* Phones: one card per entry. */}
          <ul className="grid gap-2 md:hidden">
            {data.items.map(item => { const time = when(item.occurredAt); return <li key={item.id} className="surface-soft grid gap-1.5 p-3 text-sm">
              <div className="flex items-start justify-between gap-3"><Who item={item} /><KindBadge item={item} /></div>
              <What item={item} />
              <p className="text-xs text-slate-500">{time.day} · {time.time}</p>
            </li>; })}
          </ul>
          {/* Wider screens: a table. */}
          <div className="hidden overflow-x-auto rounded-xl border border-slate-200 md:block">
            <table className="w-full min-w-[760px] text-left text-sm">
              <caption className="sr-only">Activity log, newest first</caption>
              <thead className="bg-slate-100 text-xs font-semibold uppercase tracking-wide text-slate-600">
                <tr><th scope="col" className="px-4 py-3">When</th><th scope="col" className="px-4 py-3">Who</th>
                  <th scope="col" className="px-4 py-3">Kind</th><th scope="col" className="px-4 py-3">What happened</th>
                  <th scope="col" className="px-4 py-3">IP address</th></tr>
              </thead>
              <tbody>
                {data.items.map(item => { const time = when(item.occurredAt); return <tr key={item.id} className="border-t border-slate-200 bg-white align-top">
                  <td className="whitespace-nowrap px-4 py-3"><span className="block text-slate-900">{time.day}</span><span className="block text-xs text-slate-500">{time.time}</span></td>
                  <td className="max-w-[14rem] px-4 py-3"><Who item={item} /></td>
                  <td className="px-4 py-3"><KindBadge item={item} /></td>
                  <td className="px-4 py-3"><What item={item} /></td>
                  <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-500">{item.ip ?? "—"}</td>
                </tr>; })}
              </tbody>
            </table>
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <label className="flex items-center gap-2 text-sm text-slate-700">
              Rows per page
              <select className="field h-10 w-auto py-0 pr-8" value={rows} onChange={event => changeRows(Number(event.target.value))}>
                {ROW_OPTIONS.map(option => <option key={option} value={option}>{option}</option>)}
              </select>
            </label>
            <PaginationControls className="flex flex-1 flex-wrap items-center justify-end gap-x-4 gap-y-2" currentPage={data.page} totalPages={totalPages}
              totalItems={data.total} pageSize={data.pageSize} onPageChange={setPage} />
          </div>
        </div>}
    </section>
  </div>;
}
