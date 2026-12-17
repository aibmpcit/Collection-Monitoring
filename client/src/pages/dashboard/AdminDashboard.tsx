import { ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { PaginationControls } from "../../components/PaginationControls";
import { ToastNotification } from "../../components/ToastNotification";
import { getRemarkCategoryLabel } from "../../constants/remarkCategories";
import { useAuth } from "../../context/AuthContext";
import { apiRequest } from "../../services/api";
import type { DashboardMetrics } from "../../types/models";
import type { LoanListPage, LoanRow } from "../loans/types";
import { dayCount } from "../../services/format";

const BRANCH_PAGE_SIZE = 5;
const LIST_PAGE_SIZE = 5;
/** How many overdue loans and recent activities the dashboard pages through (the full lists are on their own pages). */
const LIST_LIMIT = 25;

const PAGER_CLASS = "mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3";

/** One page of a list, with the page number kept in range. */
function pageOf<T>(items: T[], page: number) {
  const pages = Math.max(1, Math.ceil(items.length / LIST_PAGE_SIZE));
  const current = Math.min(page, pages);
  return { pages, current, rows: items.slice((current - 1) * LIST_PAGE_SIZE, current * LIST_PAGE_SIZE) };
}

/** One branch, from GET /dashboard/branches (also used by the Branches page). */
export interface BranchStat {
  id: number; code: string; name: string;
  openLoans: number; overdueLoans: number; portfolio: number; overdue: number; overdueRate: number;
  collectedToday: number; paymentsToday: number;
  collectors: number; las: number; activeToday: number;
}

interface ReportSummary {
  summary: { collected: number; payments: number; remarks: number; membersFollowedUp: number };
  byCollector: Array<{ userId: number | null; username: string; role: string; amount: number; payments: number; members: number }>;
  byDay: Array<{ day: string; amount: number; payments: number }>;
}

interface Activity {
  id: number; kind: string; occurred_at: string; amount: number; category: string | null;
  loan_id: number | null; member_name: string; collector_name: string | null; branch_name: string | null;
}

const peso = (value: number) => new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP" }).format(value || 0);
const pesoShort = (value: number) => new Intl.NumberFormat("en-PH", {
  style: "currency", currency: "PHP", notation: "compact", maximumFractionDigits: 2
}).format(value || 0);
const pesoWhole = (value: number) => new Intl.NumberFormat("en-PH", {
  style: "currency", currency: "PHP", maximumFractionDigits: 0
}).format(value || 0);

function localDate(date: Date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function lastSevenDays() {
  const today = new Date();
  return Array.from({ length: 7 }, (_, index) =>
    localDate(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6 + index)));
}

/** Today's entries show only the time; older ones also say which day ("Yesterday", "Dec 8"), so last week never looks like today. */
export function timeOf(value: string, now = new Date()) {
  const date = new Date(value.replace(" ", "T"));
  if (Number.isNaN(date.getTime())) return "";
  const time = date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  const startOf = (day: Date) => new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  const daysAgo = Math.round((startOf(now) - startOf(date)) / 86_400_000);
  if (daysAgo === 0) return time;
  if (daysAgo === 1) return `Yesterday, ${time}`;
  const day = date.toLocaleDateString("en-US", date.getFullYear() === now.getFullYear() ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });
  return `${day}, ${time}`;
}

/** Overdue rate colour: green up to 6%, amber up to 10%, red above. */
function rateTone(rate: number) {
  return rate > 10 ? { text: "text-red-700", bar: "bg-red-600" } : rate > 6 ? { text: "text-amber-700", bar: "bg-amber-500" } : { text: "text-emerald-700", bar: "bg-emerald-500" };
}

function Kpi({ label, value, note, tone, accent }: { label: string; value: string; note: string; tone: string; accent: string }) {
  return <section className="rounded-2xl border border-slate-200 bg-white p-4">
    <span aria-hidden="true" className={`mb-3 block h-1 w-7 rounded-full ${accent}`} />
    <p className="text-sm font-semibold text-slate-600">{label}</p>
    <p className={`mt-1 break-words text-2xl font-bold tracking-tight ${tone}`}>{value}</p>
    <p className="mt-1 text-sm text-slate-600">{note}</p>
  </section>;
}

function Card({ title, link, aside, children }: { title: string; link?: { to: string; label: string }; aside?: string; children: React.ReactNode }) {
  return <section className="flex min-w-0 flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4">
    <div className="flex items-center justify-between gap-3">
      <h2 className="text-base font-bold text-slate-900">{title}</h2>
      {link && <Link to={link.to} className="inline-flex items-center gap-0.5 text-sm font-bold text-brand-700">{link.label}<ChevronRight size={14} aria-hidden="true" /></Link>}
      {aside && <span className="text-sm text-slate-600">{aside}</span>}
    </div>
    {children}
  </section>;
}

const TH = "pb-2 text-xs font-bold uppercase tracking-wide text-slate-600";
const TD = "border-t border-slate-100 py-2.5";

/** Dashboard for super admins and branch admins: today's numbers, how each branch is doing, and what needs attention. */
export function AdminDashboard() {
  const { user } = useAuth();
  const isSuperAdmin = user?.role === "super_admin";
  const [branchId, setBranchId] = useState("");
  const [branches, setBranches] = useState<BranchStat[]>([]);
  const [branchPage, setBranchPage] = useState(1);
  const [overduePage, setOverduePage] = useState(1);
  const [activityPage, setActivityPage] = useState(1);
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [today, setToday] = useState<ReportSummary | null>(null);
  const [week, setWeek] = useState<ReportSummary | null>(null);
  const [overdue, setOverdue] = useState<LoanRow[]>([]);
  const [activity, setActivity] = useState<Activity[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    const days = lastSevenDays();
    const scope = branchId ? `&branchId=${branchId}` : "";
    setLoading(true);
    void Promise.allSettled([
      apiRequest<BranchStat[]>("/dashboard/branches"),
      apiRequest<DashboardMetrics>("/dashboard/metrics"),
      apiRequest<ReportSummary>(`/reports/summary?from=${days[6]}&to=${days[6]}${scope}`),
      apiRequest<ReportSummary>(`/reports/summary?from=${days[0]}&to=${days[6]}${scope}`),
      apiRequest<LoanListPage>(`/loans?page=1&pageSize=${LIST_LIMIT}&sort=par${scope}`),
      apiRequest<{ items: Activity[] }>(`/collection-history?page=1${scope}`)
    ]).then(([branchResult, metricsResult, todayResult, weekResult, overdueResult, activityResult]) => {
      if (!active) return;
      setBranches(branchResult.status === "fulfilled" && Array.isArray(branchResult.value) ? branchResult.value : []);
      setMetrics(metricsResult.status === "fulfilled" ? metricsResult.value : null);
      setToday(todayResult.status === "fulfilled" ? todayResult.value : null);
      setWeek(weekResult.status === "fulfilled" ? weekResult.value : null);
      setOverdue(overdueResult.status === "fulfilled" ? (overdueResult.value.items ?? []).filter(loan => Number(loan.parAge) > 0) : []);
      setActivity(activityResult.status === "fulfilled" ? (activityResult.value.items ?? []).slice(0, LIST_LIMIT) : []);
      setOverduePage(1);
      setActivityPage(1);
      const failed = [metricsResult, todayResult].find(result => result.status === "rejected") as PromiseRejectedResult | undefined;
      setError(failed ? (failed.reason instanceof Error ? failed.reason.message : "Unable to load the dashboard.") : "");
      setLoading(false);
    });
    return () => { active = false; };
  }, [branchId]);

  const selected = branches.find(branch => String(branch.id) === branchId);
  const branchName = (id?: number) => branches.find(branch => branch.id === id)?.name ?? "";
  // One branch picked (or a branch admin's own): its own totals; otherwise the whole cooperative.
  const portfolio = selected ? selected.portfolio : metrics?.totalPortfolio ?? 0;
  const overdueAmount = selected ? selected.overdue : metrics?.totalOverdue ?? 0;
  const overdueLoans = selected ? selected.overdueLoans : metrics?.overdueLoans ?? 0;
  const openLoans = selected ? selected.openLoans : (metrics?.activeLoans ?? 0) + (metrics?.overdueLoans ?? 0);
  const overdueShare = portfolio > 0 ? (overdueAmount / portfolio) * 100 : 0;
  const s = today?.summary;
  const byCollector = today?.byCollector ?? [];
  const collectorsToday = byCollector.filter(row => row.payments > 0).length;
  const dash = (value: string) => (loading && !metrics ? "…" : value);
  const showBranches = isSuperAdmin && !branchId && branches.length > 1;

  const days = lastSevenDays();
  const daily = days.map(day => ({ day, amount: week?.byDay?.find(row => row.day === day)?.amount ?? 0 }));
  const weekTotal = daily.reduce((sum, row) => sum + row.amount, 0);
  const top = Math.max(1, ...daily.map(row => row.amount));

  const sortedBranches = [...branches].sort((a, b) =>
    b.collectedToday - a.collectedToday || b.overdue - a.overdue || a.name.localeCompare(b.name));
  const branchPages = Math.max(1, Math.ceil(sortedBranches.length / BRANCH_PAGE_SIZE));
  const currentBranchPage = Math.min(branchPage, branchPages);
  const branchRows = sortedBranches.slice((currentBranchPage - 1) * BRANCH_PAGE_SIZE, currentBranchPage * BRANCH_PAGE_SIZE);
  const overduePaged = pageOf(overdue, overduePage);
  const activityPaged = pageOf(activity, activityPage);

  return <main className="page-shell">
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="page-title">Dashboard</h1>
        <p className="mt-1 text-sm text-slate-600">
          {new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}
          {selected ? ` · ${selected.name}` : ""}
        </p>
      </div>
      {isSuperAdmin && branches.length > 1 && <label className="flex items-center gap-2 text-sm font-semibold text-slate-700">
        <span className="sr-only">Branch</span>
        <select className="field h-10 w-52" aria-label="Branch" value={branchId} onChange={event => setBranchId(event.target.value)}>
          <option value="">All branches</option>
          {branches.map(branch => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
        </select>
      </label>}
    </header>

    {error && <ToastNotification message={error} tone="error" onClose={() => setError("")} />}

    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <Kpi label="Collected today" value={dash(peso(s?.collected ?? 0))} accent="bg-emerald-500" tone="text-emerald-700"
        note={`${s?.payments ?? 0} payment${s?.payments === 1 ? "" : "s"} · ${collectorsToday} collector${collectorsToday === 1 ? "" : "s"}`} />
      <Kpi label="Overdue" value={dash(peso(overdueAmount))} accent="bg-red-600" tone="text-red-700"
        note={`${overdueLoans.toLocaleString()} account${overdueLoans === 1 ? "" : "s"} · ${overdueShare.toFixed(1)}% of amount due`} />
      <Kpi label="Amount due" value={dash(pesoShort(portfolio))} accent="bg-brand-600" tone="text-slate-900"
        note={`${openLoans.toLocaleString()} open loans`} />
      <Kpi label="Actions taken today" value={dash(String(s?.remarks ?? 0))} accent="bg-orange-500" tone="text-slate-900"
        note={`${s?.membersFollowedUp ?? 0} member${s?.membersFollowedUp === 1 ? "" : "s"} followed up`} />
    </div>

    <div className="grid gap-4 xl:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
      {showBranches ? <Card title="Branches today" link={{ to: "/reports", label: "Reports" }}>
        {/* Busiest first (collected today, then overdue), a few per page so the card stays beside the chart. */}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm">
            <thead><tr>
              <th className={`${TH} text-left`}>Branch</th><th className={`${TH} text-right`}>Collected</th>
              <th className={`${TH} text-right`}>Payments</th><th className={`${TH} text-right`}>Overdue</th>
              <th className={`${TH} text-right`}>Overdue rate</th><th className={`${TH} text-right`}>Staff out</th>
            </tr></thead>
            <tbody>
              {branchRows.map(branch => {
                const tone = rateTone(branch.overdueRate);
                return <tr key={branch.id}>
                  <td className={TD}>
                    <button type="button" className="text-left" onClick={() => setBranchId(String(branch.id))}>
                      <span className="block font-bold text-slate-900">{branch.name}</span>
                      <span className="block text-xs text-slate-600">{branch.code}</span>
                    </button>
                  </td>
                  <td className={`${TD} text-right font-semibold`}>{peso(branch.collectedToday)}</td>
                  <td className={`${TD} text-right`}>{branch.paymentsToday}</td>
                  <td className={`${TD} text-right`}>{peso(branch.overdue)}</td>
                  <td className={`${TD} text-right`}>
                    <span className="inline-flex items-center gap-2">
                      <b className={tone.text}>{branch.overdueRate.toFixed(1)}%</b>
                      <span aria-hidden="true" className="h-1.5 w-16 overflow-hidden rounded-full bg-slate-100">
                        <span className={`block h-full ${tone.bar}`} style={{ width: `${Math.min(100, branch.overdueRate * 4)}%` }} />
                      </span>
                    </span>
                  </td>
                  <td className={`${TD} text-right`}>{branch.activeToday} of {branch.collectors + branch.las}</td>
                </tr>;
              })}
            </tbody>
          </table>
        </div>
        <PaginationControls className={PAGER_CLASS}
          currentPage={currentBranchPage} totalPages={branchPages} totalItems={sortedBranches.length}
          pageSize={BRANCH_PAGE_SIZE} onPageChange={setBranchPage} />
      </Card> : <Card title="Collectors today" link={{ to: "/reports", label: "Reports" }}>
        {byCollector.length === 0
          ? <p className="text-sm text-slate-600">No payments recorded yet today.</p>
          : <table className="w-full text-sm">
            <thead><tr><th className={`${TH} text-left`}>Account</th><th className={`${TH} text-right`}>Collected</th><th className={`${TH} text-right`}>Payments</th><th className={`${TH} text-right`}>Members</th></tr></thead>
            <tbody>{byCollector.slice(0, 8).map(row => <tr key={row.userId ?? row.username}>
              <td className={`${TD} font-bold`}>{row.username}</td>
              <td className={`${TD} text-right font-semibold`}>{peso(row.amount)}</td>
              <td className={`${TD} text-right`}>{row.payments}</td>
              <td className={`${TD} text-right`}>{row.members}</td>
            </tr>)}</tbody>
          </table>}
      </Card>}

      <Card title="Collected, last 7 days" aside={`${pesoShort(weekTotal)} total`}>
        <div className="flex h-48 items-end gap-2" role="img"
          aria-label={`Collected each day: ${daily.map(row => `${row.day} ${peso(row.amount)}`).join(", ")}`}>
          {daily.map((row, index) => {
            const isToday = index === daily.length - 1;
            const label = isToday ? "Today" : new Date(`${row.day}T00:00:00`).toLocaleDateString(undefined, { weekday: "short" });
            return <div key={row.day} className="flex h-full flex-1 flex-col items-center justify-end gap-1.5">
              <span className={`text-[11px] font-bold ${isToday ? "text-slate-900" : "text-slate-600"}`}>{row.amount ? pesoShort(row.amount) : ""}</span>
              <span className={`w-full max-w-[34px] rounded-t-md ${isToday ? "bg-brand-600" : "bg-brand-200"}`}
                style={{ height: `${Math.max(2, (row.amount / top) * 128)}px` }} />
              <span className={`text-xs ${isToday ? "font-extrabold text-slate-900" : "font-semibold text-slate-600"}`}>{label}</span>
            </div>;
          })}
        </div>
      </Card>
    </div>

    <div className="grid gap-4 xl:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
      <Card title="Most overdue" link={{ to: "/reports/overdue", label: "All overdue" }}>
        {overdue.length === 0 ? <p className="text-sm text-slate-600">No overdue accounts.</p> : <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm">
            <thead><tr><th className={`${TH} text-left`}>Member</th>{isSuperAdmin && !branchId && <th className={`${TH} text-left`}>Branch</th>}<th className={`${TH} text-left`}>Days overdue</th><th className={`${TH} text-right`}>Amount due</th></tr></thead>
            <tbody>{overduePaged.rows.map(loan => <tr key={loan.id}>
              <td className={TD}>
                <Link to={`/loan-details/${loan.id}`} className="block font-bold text-slate-900 hover:text-brand-700">{loan.memberName}</Link>
                <span className="block text-xs text-slate-600">{loan.loanAccountNo}{loan.loanType ? ` · ${loan.loanType}` : ""}</span>
              </td>
              {isSuperAdmin && !branchId && <td className={TD}>{branchName(loan.branchId) || "-"}</td>}
              <td className={TD}>
                <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-bold ${Number(loan.parAge) > 90 ? "bg-red-100 text-red-800" : "bg-amber-100 text-amber-800"}`}>
                  {dayCount(loan.parAge)}
                </span>
              </td>
              <td className={`${TD} text-right font-semibold`}>{pesoWhole(Number(loan.total))}</td>
            </tr>)}</tbody>
          </table>
        </div>}
        <PaginationControls className={PAGER_CLASS} currentPage={overduePaged.current} totalPages={overduePaged.pages}
          totalItems={overdue.length} pageSize={LIST_PAGE_SIZE} onPageChange={setOverduePage} />
      </Card>

      <Card title="Latest activity" link={{ to: "/collector-history", label: "History" }}>
        {activity.length === 0 ? <p className="text-sm text-slate-600">Nothing recorded yet.</p> : <ul className="grid grid-cols-[minmax(0,1fr)] gap-3">
          {activityPaged.rows.map(item => <li key={`${item.kind}-${item.id}`} className="flex justify-between gap-3 text-sm">
            <span className="min-w-0">
              <span className="block truncate font-bold text-slate-900">{item.member_name}</span>
              <span className="block truncate text-xs text-slate-600">by {item.collector_name || "unknown"}{item.branch_name ? ` · ${item.branch_name}` : ""}</span>
            </span>
            <span className="shrink-0 text-right">
              {item.kind === "payment"
                ? <b className="text-emerald-700">{pesoWhole(Number(item.amount))}</b>
                : <span className="inline-flex max-w-[10rem] truncate rounded-full bg-blue-50 px-2 py-0.5 text-xs font-bold text-blue-800">{getRemarkCategoryLabel(item.category)}</span>}
              <span className="block text-xs text-slate-600">{timeOf(item.occurred_at)}</span>
            </span>
          </li>)}
        </ul>}
        <PaginationControls className={PAGER_CLASS} currentPage={activityPaged.current} totalPages={activityPaged.pages}
          totalItems={activity.length} pageSize={LIST_PAGE_SIZE} onPageChange={setActivityPage} />
      </Card>
    </div>
  </main>;
}
