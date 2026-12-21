import { Download } from "lucide-react";
import { displayName, formatDate, formatDateTime } from "../services/format";
import { useEffect, useState } from "react";
import { ExportChoiceDialog } from "../components/ExportChoiceDialog";
import { ToastNotification } from "../components/ToastNotification";
import { getRemarkCategoryLabel } from "../constants/remarkCategories";
import { useAuth } from "../context/AuthContext";
import { apiRequest } from "../services/api";

interface ReportSummary {
  from: string | null;
  to: string | null;
  branchId: number | null;
  collectorId: number | null;
  summary: {
    collected: number; payments: number; membersPaid: number; loansPaid: number;
    remarks: number; membersFollowedUp: number;
    activeLoans: number; activeBalance: number; overdueLoans: number; overdueBalance: number;
  };
  byBranch: { branchId: number | null; branchName: string; amount: number; payments: number; members: number }[];
  byCollector: { userId: number | null; username: string; role: string; amount: number; payments: number; members: number }[];
  byDay: { day: string; amount: number; payments: number }[];
  byCategory: { category: string; remarks: number; members: number }[];
  byParAge: { bucket: string; label: string; membersCollected: number; payments: number; amount: number; openMembers: number; openLoans: number }[];
}
interface Branch { id: number; name: string; code: string }
interface Account { id: number; username: string; fullName?: string; role: string; branchId: number | null }
interface UserActivity {
  id: number; username: string; role: string; branchName: string;
  /** Full name, or the username when the account has none. */
  name?: string;
  logins: number; visits: number; screenSeconds: number; lastSeenAt: string | null;
  payments: number; remarks: number; actions: number; collected: number;
}
interface UserActivityReport {
  totals: { users: number; byRole: Record<string, number>; activeUsers: number; logins: number; visits: number; screenSeconds: number };
  users: UserActivity[];
}
type RankBy = "actions" | "collected" | "screenSeconds" | "logins" | "visits";

const RANK_OPTIONS: { value: RankBy; label: string }[] = [
  { value: "actions", label: "Actions recorded" },
  { value: "collected", label: "Amount collected" },
  { value: "screenSeconds", label: "Screen time" },
  { value: "logins", label: "Logins" },
  { value: "visits", label: "Visits" }
];
const ROLE_LABELS: Record<string, string> = { super_admin: "Super admin", branch_admin: "Branch admin", staff: "Collector", las: "LAS" };
const TOP_USERS_LIMIT = 10;

const coverage = (collected: number, open: number) => open > 0 ? `${((collected / open) * 100).toFixed(1)}%` : "-";

function duration(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
}

function rankUsers(users: UserActivity[], rankBy: RankBy) {
  return [...users].sort((a, b) => b[rankBy] - a[rankBy] || b.actions - a.actions || (a.name || a.username).localeCompare(b.name || b.username));
}

const lastSeen = (value: string | null) => value ? formatDateTime(value.replace(" ", "T")) : "Never";

const money = (value: number) => new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP" }).format(value);

function periodLabel(from: string | null, to: string | null) {
  const day = (value: string) => formatDate(`${value}T00:00:00`);
  if (from && to) return `${day(from)} to ${day(to)}`;
  if (from) return `From ${day(from)}`;
  if (to) return `Up to ${day(to)}`;
  return "All dates";
}

function periodFileName(from: string | null, to: string | null) {
  return `${from ?? "start"}-to-${to ?? "latest"}`;
}

function rangeParams(from: string, to: string) {
  const params = new URLSearchParams();
  if (from) params.set("from", from);
  if (to) params.set("to", to);
  return params;
}

function localDateValue(date: Date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

/** Share of the open loans' balance that is overdue, in %. activeBalance covers only loans that are not overdue, so both are added. */
export function overdueRateOf(summary: { activeBalance: number; overdueBalance: number }): number | null {
  const open = summary.activeBalance + summary.overdueBalance;
  return open > 0 ? (summary.overdueBalance / open) * 100 : null;
}

type DayTotal = ReportSummary["byDay"][number];

/** Every day of the period, with 0 for days nobody collected, so one busy day does not fill the whole chart.
 *  Open-ended or very long periods (over 92 days) keep only the days with collections. */
export function everyDay(byDay: DayTotal[], from: string | null, to: string | null): DayTotal[] {
  const first = from ?? byDay[0]?.day;
  const last = to ?? byDay[byDay.length - 1]?.day;
  if (!first || !last || first > last) return byDay;
  const start = new Date(`${first}T00:00:00Z`);
  const days = Math.round((new Date(`${last}T00:00:00Z`).getTime() - start.getTime()) / 86400000) + 1;
  if (days > 92) return byDay;
  const byKey = new Map(byDay.map(row => [row.day, row]));
  return Array.from({ length: days }, (_, index) => {
    const day = new Date(start.getTime() + index * 86400000).toISOString().slice(0, 10);
    return byKey.get(day) ?? { day, amount: 0, payments: 0 };
  });
}

/** How many rows a bar list shows before "Show all". */
export const BAR_LIST_LIMIT = 10;

/** Horizontal bars for one figure per row (branches, categories). Long lists show the top rows first. */
export function BarList({ title, rows, color, format, empty }: { title: string; rows: Array<{ label: string; value: number; note?: string }>; color: string; format: (value: number) => string; empty: string }) {
  const [showAll, setShowAll] = useState(false);
  const top = Math.max(1, ...rows.map(row => row.value));
  const shown = showAll ? rows : rows.slice(0, BAR_LIST_LIMIT);
  return <section className="panel p-4">
    <h2 className="mb-3 text-base font-bold text-slate-900">{title}</h2>
    {rows.length === 0 ? <p className="py-4 text-center text-sm text-slate-500">{empty}</p> : <ul className="grid gap-2.5">
      {shown.map(row => <li key={row.label} className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)_auto] items-center gap-3 text-sm">
        <span className="truncate font-semibold text-slate-900" title={row.label}>{row.label}</span>
        <span aria-hidden="true" className="h-2.5 overflow-hidden rounded-full bg-slate-100">
          <span className={`block h-full rounded-full ${color}`} style={{ width: `${(row.value / top) * 100}%` }} />
        </span>
        <span className="text-right font-bold text-slate-900">{format(row.value)}{row.note && <span className="ml-1 font-normal text-slate-500">{row.note}</span>}</span>
      </li>)}
    </ul>}
    {rows.length > BAR_LIST_LIMIT && <button type="button" className="btn-muted mt-3" aria-expanded={showAll} onClick={() => setShowAll(value => !value)}>
      {showAll ? `Show top ${BAR_LIST_LIMIT} only` : `Show all ${rows.length.toLocaleString()}`}
    </button>}
  </section>;
}

/** Date buttons at the top of Reports: how far back each one starts. */
const RANGES: Array<[string, string]> = [["today", "Today"], ["7d", "7 days"], ["month", "This month"]];
function rangeDates(key: string) {
  const today = new Date();
  const start = key === "today" ? today
    : key === "7d" ? new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6)
    : new Date(today.getFullYear(), today.getMonth(), 1);
  return { from: localDateValue(start), to: localDateValue(today) };
}

export function ReportsPage() {
  const { user } = useAuth();
  const today = new Date();
  const [from, setFrom] = useState(localDateValue(new Date(today.getFullYear(), today.getMonth(), 1)));
  const [to, setTo] = useState(localDateValue(today));
  const [branchId, setBranchId] = useState("");
  const [branches, setBranches] = useState<Branch[]>([]);
  const [collectorId, setCollectorId] = useState("");
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [data, setData] = useState<ReportSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refresh] = useState(0);
  const [customDates, setCustomDates] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportChoiceOpen, setExportChoiceOpen] = useState(false);
  const [userReport, setUserReport] = useState<UserActivityReport | null>(null);
  const [rankBy, setRankBy] = useState<RankBy>("actions");
  const [showAllUsers, setShowAllUsers] = useState(false);
  const isSuperAdmin = user?.role === "super_admin";

  useEffect(() => {
    if (!isSuperAdmin) return;
    apiRequest<Branch[]>("/branches").then(setBranches).catch(() => undefined);
  }, [isSuperAdmin]);

  useEffect(() => {
    apiRequest<Account[]>("/staff").then(setAccounts).catch(() => undefined);
  }, []);

  const collectorOptions = accounts.filter(account => !isSuperAdmin || !branchId || String(account.branchId) === branchId);
  const collectorLabel = (accounts.find(account => String(account.id) === collectorId) ? displayName(accounts.find(account => String(account.id) === collectorId)!) : "All collectors");

  useEffect(() => {
    // Drop a collector selection that no longer belongs to the chosen branch.
    if (collectorId && accounts.length && !collectorOptions.some(account => String(account.id) === collectorId)) setCollectorId("");
  }, [branchId, accounts]);

  useEffect(() => {
    // Never leave numbers on screen that belong to a different date range.
    if (from && to && from > to) { setData(null); setLoading(false); return; }
    let active = true;
    setLoading(true);
    setError("");
    const params = rangeParams(from, to);
    if (isSuperAdmin && branchId) params.set("branchId", branchId);
    if (collectorId) params.set("collectorId", collectorId);
    apiRequest<ReportSummary>(`/reports/summary?${params}`)
      .then(result => { if (active) setData(result); })
      .catch(e => { if (active) { setError(e instanceof Error ? e.message : "Unable to load reports"); setData(null); } })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [from, to, branchId, collectorId, isSuperAdmin, refresh]);

  useEffect(() => {
    if (!isSuperAdmin) return;
    if (from && to && from > to) { setUserReport(null); return; }
    let active = true;
    const params = rangeParams(from, to);
    if (branchId) params.set("branchId", branchId);
    apiRequest<UserActivityReport>(`/reports/users?${params}`)
      .then(result => { if (active) setUserReport(result); })
      .catch(e => { if (active) { setError(e instanceof Error ? e.message : "Unable to load user activity"); setUserReport(null); } });
    return () => { active = false; };
  }, [from, to, branchId, isSuperAdmin, refresh]);

  const rankedUsers = userReport ? rankUsers(userReport.users, rankBy) : [];

  async function exportExcel() {
    if (!data || exporting) return;
    setExporting(true);
    try {
      const XLSX = await import("xlsx");
      const workbook = XLSX.utils.book_new();
      const s = data.summary;
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet([
        { Metric: "Period", Value: periodLabel(data.from, data.to) },
        { Metric: "Collector", Value: collectorLabel },
        { Metric: "Total collected", Value: s.collected },
        { Metric: "Payments", Value: s.payments },
        { Metric: "Members paid", Value: s.membersPaid },
        { Metric: "Loans paid", Value: s.loansPaid },
        { Metric: "Follow-up actions taken", Value: s.remarks },
        { Metric: "Members followed up", Value: s.membersFollowedUp },
        { Metric: "Active loans (current)", Value: s.activeLoans },
        { Metric: "Active balance (current)", Value: s.activeBalance },
        { Metric: "Overdue loans (current)", Value: s.overdueLoans },
        { Metric: "Overdue balance (current)", Value: s.overdueBalance }
      ]), "Summary");
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(data.byParAge.map(row => ({
        "PAR age": row.label, "Members collected": row.membersCollected, "Members with open loans": row.openMembers,
        Coverage: coverage(row.membersCollected, row.openMembers), Payments: row.payments, Collected: row.amount
      }))), "By PAR Age");
      if (isSuperAdmin) {
        XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(data.byBranch.map(row => ({
          Branch: row.branchName, Collected: row.amount, Payments: row.payments, Members: row.members
        }))), "By Branch");
      }
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(data.byCollector.map(row => ({
        Account: row.username, Role: row.role, Collected: row.amount, Payments: row.payments, Members: row.members
      }))), "By Collector");
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(data.byDay.map(row => ({
        Date: row.day, Collected: row.amount, Payments: row.payments
      }))), "Daily Collections");
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(data.byCategory.map(row => ({
        Category: getRemarkCategoryLabel(row.category), Remarks: row.remarks, Members: row.members
      }))), "Actions Taken by Category");
      if (isSuperAdmin && userReport) {
        XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(rankedUsers.map((row, index) => ({
          Rank: index + 1, Account: row.name || row.username, Role: ROLE_LABELS[row.role] ?? row.role, Branch: row.branchName,
          Actions: row.actions, Payments: row.payments, "Actions Taken": row.remarks, Collected: row.collected,
          Logins: row.logins, Visits: row.visits, "Screen time (minutes)": Math.floor(row.screenSeconds / 60),
          "Last seen": lastSeen(row.lastSeenAt)
        }))), "User Activity");
      }
      XLSX.writeFile(workbook, `collection-report-${periodFileName(data.from, data.to)}.xlsx`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to export report.");
    } finally {
      setExporting(false);
    }
  }

  async function exportPdf() {
    if (!data || exporting) return;
    setExporting(true);
    try {
      const { jsPDF } = await import("jspdf");
      const pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
      const pageWidth = 210;
      const left = 12;
      const usable = pageWidth - left * 2;
      const pdfMoney = (value: number) => `PHP ${value.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      const branchLabel = isSuperAdmin
        ? (branches.find(branch => String(branch.id) === branchId)?.name ?? "All branches")
        : "My branch";
      let y = 14;
      const ensureSpace = (height: number) => {
        if (y + height > 285) { pdf.addPage(); y = 14; }
      };
      const fit = (value: string, width: number) => {
        if (pdf.getTextWidth(value) <= width - 4) return value;
        let shortened = value;
        while (shortened.length > 1 && pdf.getTextWidth(`${shortened}...`) > width - 4) shortened = shortened.slice(0, -1);
        return `${shortened}...`;
      };
      const table = (title: string, headers: string[], rows: string[][], widths: number[]) => {
        const columnWidths = widths.map(width => (width / widths.reduce((sum, value) => sum + value, 0)) * usable);
        const drawHead = () => {
          pdf.setFillColor(0, 61, 150);
          pdf.setTextColor(255, 255, 255);
          pdf.setFont("helvetica", "bold");
          pdf.setFontSize(8.5);
          pdf.rect(left, y, usable, 7, "F");
          let x = left;
          headers.forEach((header, index) => {
            if (index === 0) pdf.text(header, x + 2, y + 4.8);
            else pdf.text(header, x + columnWidths[index] - 2, y + 4.8, { align: "right" });
            x += columnWidths[index];
          });
          pdf.setTextColor(20, 30, 45);
          pdf.setFont("helvetica", "normal");
          y += 7;
        };
        ensureSpace(22);
        pdf.setFont("helvetica", "bold");
        pdf.setFontSize(11);
        pdf.setTextColor(20, 30, 45);
        pdf.text(title, left, y + 4);
        y += 7;
        drawHead();
        if (rows.length === 0) {
          pdf.setFontSize(8.5);
          pdf.text("No records for this period.", left + 2, y + 4.8);
          y += 7;
        }
        rows.forEach((row, rowIndex) => {
          if (y + 6.5 > 285) { pdf.addPage(); y = 14; drawHead(); }
          if (rowIndex % 2 === 0) { pdf.setFillColor(245, 248, 252); pdf.rect(left, y, usable, 6.5, "F"); }
          pdf.setFontSize(8.5);
          let x = left;
          row.forEach((cell, index) => {
            const text = fit(cell, columnWidths[index]);
            if (index === 0) pdf.text(text, x + 2, y + 4.5);
            else pdf.text(text, x + columnWidths[index] - 2, y + 4.5, { align: "right" });
            x += columnWidths[index];
          });
          y += 6.5;
        });
        y += 6;
      };

      pdf.setFont("helvetica", "bold");
      pdf.setFontSize(16);
      pdf.text("Collection Report", left, y);
      y += 6;
      pdf.setFont("helvetica", "normal");
      pdf.setFontSize(9);
      pdf.text(`Period: ${periodLabel(data.from, data.to)}    Branch: ${branchLabel}    Collector: ${collectorLabel}`, left, y);
      y += 4.5;
      pdf.text(`Generated: ${new Date().toLocaleString("en-PH")} by ${user?.username ?? ""}`, left, y);
      y += 7;

      const s = data.summary;
      table("Summary", ["Metric", "Value"], [
        ["Total collected", pdfMoney(s.collected)],
        ["Payments", String(s.payments)],
        ["Members paid", String(s.membersPaid)],
        ["Loans paid", String(s.loansPaid)],
        ["Follow-up actions taken", String(s.remarks)],
        ["Members followed up", String(s.membersFollowedUp)],
        ["Active loans (current)", `${s.activeLoans} / ${pdfMoney(s.activeBalance)}`],
        ["Overdue loans (current)", `${s.overdueLoans} / ${pdfMoney(s.overdueBalance)}`]
      ], [3, 2]);
      table("Members collected by PAR age", ["PAR age", "Collected", "Open", "Coverage", "Payments", "Amount"],
        data.byParAge.map(row => [row.label, String(row.membersCollected), String(row.openMembers),
          coverage(row.membersCollected, row.openMembers), String(row.payments), pdfMoney(row.amount)]), [2, 1.2, 1, 1.2, 1.2, 2]);
      if (isSuperAdmin) {
        table("Collections by branch", ["Branch", "Collected", "Payments", "Members"],
          data.byBranch.map(row => [row.branchName, pdfMoney(row.amount), String(row.payments), String(row.members)]), [3, 2, 1, 1]);
      }
      table("Collections by account", ["Account", "Role", "Collected", "Payments", "Members"],
        data.byCollector.map(row => [row.username, row.role, pdfMoney(row.amount), String(row.payments), String(row.members)]), [3, 1.5, 2, 1, 1]);
      table("Actions taken by category", ["Category", "Actions Taken", "Members"],
        data.byCategory.map(row => [getRemarkCategoryLabel(row.category), String(row.remarks), String(row.members)]), [4, 1, 1]);
      table("Daily collections", ["Date", "Collected", "Payments"],
        data.byDay.map(row => [row.day, pdfMoney(row.amount), String(row.payments)]), [2, 2, 1]);

      if (isSuperAdmin && userReport) {
        const t = userReport.totals;
        table("User activity", ["Metric", "Value"], [
          ["Total users", String(t.users)],
          ...Object.entries(t.byRole).map(([role, count]) => [`  ${ROLE_LABELS[role] ?? role}`, String(count)]),
          ["Active users in period", String(t.activeUsers)],
          ["Logins", String(t.logins)],
          ["Visits", String(t.visits)],
          ["Screen time", duration(t.screenSeconds)]
        ], [3, 2]);
        table(`Top users by ${RANK_OPTIONS.find(option => option.value === rankBy)?.label.toLowerCase()}`,
          ["#  Account", "Branch", "Actions", "Collected", "Logins", "Visits", "Screen"],
          rankedUsers.map((row, index) => [`${index + 1}. ${row.name || row.username}`, row.branchName, String(row.actions), pdfMoney(row.collected),
            String(row.logins), String(row.visits), duration(row.screenSeconds)]), [2.4, 2, 1, 1.8, 0.9, 0.9, 1]);
      }

      const pageCount = pdf.getNumberOfPages();
      for (let page = 1; page <= pageCount; page += 1) {
        pdf.setPage(page);
        pdf.setFontSize(8);
        pdf.setTextColor(110, 120, 135);
        pdf.text(`Page ${page} of ${pageCount}`, pageWidth - left, 292, { align: "right" });
      }
      pdf.save(`collection-report-${periodFileName(data.from, data.to)}.pdf`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to export report.");
    } finally {
      setExporting(false);
    }
  }

  const s = data?.summary;
  // Members with an open loan, from the PAR groups (each open member is in one group).
  const openMembers = data ? data.byParAge.reduce((sum, row) => sum + row.openMembers, 0) : 0;
  const openBalance = s ? s.activeBalance + s.overdueBalance : 0;
  const overdueRate = s ? overdueRateOf(s) : null;
  const cards: { label: string; value: string; note: string; tone?: string }[] = s ? [
    { label: "Collected", value: money(s.collected), note: `${s.payments.toLocaleString()} payment${s.payments === 1 ? "" : "s"}`, tone: "text-emerald-700" },
    { label: "Members paid", value: s.membersPaid.toLocaleString(), note: openMembers ? `of ${openMembers.toLocaleString()} with open loans` : `${s.loansPaid} loans` },
    { label: "Actions taken", value: s.remarks.toLocaleString(), note: `${s.membersFollowedUp.toLocaleString()} member${s.membersFollowedUp === 1 ? "" : "s"} followed up` },
    { label: "Overdue rate", value: overdueRate === null ? "-" : `${overdueRate.toFixed(1)}%`,
      note: `${money(s.overdueBalance)} of ${money(openBalance)} balance · ${s.overdueLoans.toLocaleString()} loan${s.overdueLoans === 1 ? "" : "s"}`, tone: "text-red-700" }
  ] : [];
  const overdueByDays = (data?.byParAge ?? []).filter(row => row.bucket !== "current")
    .map(row => ({ label: row.label.replace(/^PAR /, "").replace(/^over (\d+)$/, "Over $1") + " days", value: row.openMembers }));
  const customOn = customDates || !RANGES.some(([key]) => rangeDates(key).from === from && rangeDates(key).to === to);
  const chipClass = (on: boolean) => `h-9 rounded-full border px-3 text-sm font-bold transition ${on ? "border-brand-700 bg-brand-700 text-white" : "border-slate-300 bg-white text-slate-700 hover:border-brand-300"}`;
  const dayLabel = (day: string) => new Date(`${day}T00:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const days = data ? everyDay(data.byDay, data.from, data.to) : [];
  const bestDay = days.reduce<DayTotal>((best, row) => row.amount > best.amount ? row : best, { day: "", amount: 0, payments: 0 });

  return <main className="page-shell">
    {/* Title on the left; the period, branch, collector and Export on the right. */}
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h1 className="page-title">Reports</h1>
        <p className="mt-1 text-sm text-slate-600">{isSuperAdmin ? "How collections are going across branches" : "How collections are going in your branch"}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="Date range" className="flex flex-wrap items-center gap-1.5">
          {RANGES.map(([key, label]) => {
            const range = rangeDates(key);
            const on = !customDates && from === range.from && to === range.to;
            return <button key={key} type="button" aria-pressed={on} className={chipClass(on)}
              onClick={() => { setCustomDates(false); setFrom(range.from); setTo(range.to); }}>{label}</button>;
          })}
          <button type="button" aria-pressed={customOn} className={chipClass(customOn)} onClick={() => setCustomDates(true)}>Pick dates</button>
        </div>
        {isSuperAdmin && <select className="field h-10 w-auto min-w-[10rem]" aria-label="Branch" value={branchId} onChange={event => setBranchId(event.target.value)}>
          <option value="">All branches</option>
          {branches.map(branch => <option key={branch.id} value={branch.id}>{branch.code} - {branch.name}</option>)}
        </select>}
        <select className="field h-10 w-auto min-w-[10rem]" aria-label="Collector" value={collectorId} onChange={event => setCollectorId(event.target.value)}>
          <option value="">All collectors</option>
          {collectorOptions.map(account => <option key={account.id} value={account.id}>{displayName(account)} ({ROLE_LABELS[account.role] ?? account.role})</option>)}
        </select>
        <button type="button" className="btn-muted h-10 gap-1.5" disabled={!data || exporting} onClick={() => setExportChoiceOpen(true)}>
          <Download size={16} aria-hidden="true" />{exporting ? "Exporting..." : "Export"}
        </button>
      </div>
    </header>
    {customDates && <div className="flex flex-wrap items-end justify-end gap-2">
      <label className="grid gap-1 text-xs font-bold text-slate-600">From
        <input type="date" className="field h-10" value={from} max={to || undefined} onChange={event => setFrom(event.target.value)} />
      </label>
      <label className="grid gap-1 text-xs font-bold text-slate-600">To
        <input type="date" className="field h-10" value={to} min={from || undefined} onChange={event => setTo(event.target.value)} />
      </label>
    </div>}
    {from > to && <p className="text-right text-sm text-red-700" role="alert">Select a valid date range.</p>}

    <ExportChoiceDialog open={exportChoiceOpen} title="Export report"
      description={`${periodLabel(from || null, to || null)} · uses your current filters`}
      onExcel={() => void exportExcel()} onPdf={() => void exportPdf()} onClose={() => setExportChoiceOpen(false)} />

    {error && <ToastNotification message={error} tone="error" onClose={() => setError("")} />}

    <div aria-busy={loading} className={`grid gap-4 transition-opacity [&>*]:min-w-0 [&_.panel]:min-w-0 ${loading && data ? "opacity-50" : ""}`}>
      {loading && !data ? <p className="panel p-4" role="status">Loading reports...</p> : data && <>
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
          {cards.map(card => <section className="panel p-4" key={card.label}>
            <p className="text-sm font-semibold text-slate-600">{card.label}</p>
            <p className={`mt-1 break-words text-2xl font-bold ${card.tone ?? "text-slate-900"}`}>{card.value}</p>
            <p className="mt-1 text-xs text-slate-500">{card.note}</p>
          </section>)}
        </div>

        <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
          <section className="panel p-4">
            <h2 className="mb-3 text-base font-bold text-slate-900">Daily collections</h2>
            {data.byDay.length === 0 ? <p className="py-10 text-center text-sm text-slate-500">No collections in this period.</p> : <>
              <p className="mb-2 text-xs text-slate-500">
                Best day <span className="font-bold text-slate-900">{money(bestDay.amount)}</span> on {dayLabel(bestDay.day)}
              </p>
              <div className="flex h-40 items-end justify-center gap-[2px] border-b border-slate-200" role="img"
                aria-label={`Collected each day: ${days.filter(row => row.amount > 0).map(row => `${row.day} ${money(row.amount)}`).join(", ")}`}>
                {days.map(row => <span key={row.day} title={`${dayLabel(row.day)}: ${money(row.amount)} · ${row.payments} payments`}
                  className="flex h-full max-w-10 flex-1 items-end hover:bg-slate-50">
                  {row.amount > 0 && <span className={`block w-full rounded-t ${row.day === bestDay.day ? "bg-brand-600" : "bg-brand-300"}`}
                    style={{ height: `${Math.max(2, (row.amount / bestDay.amount) * 100)}%` }} />}
                </span>)}
              </div>
              {/* Each date sits under its own bar: the first, the middle and the last day. */}
              <div aria-hidden="true" className="mt-1.5 flex h-4 justify-center gap-[2px] text-xs text-slate-500">
                {days.map((row, index) => <span key={row.day} className="relative max-w-10 flex-1">
                  {(index === 0 || index === days.length - 1 || (days.length > 2 && index === Math.floor((days.length - 1) / 2))) &&
                    <span className={`absolute top-0 whitespace-nowrap ${days.length === 1 ? "left-1/2 -translate-x-1/2" : index === 0 ? "left-0" : index === days.length - 1 ? "right-0" : "left-1/2 -translate-x-1/2"}`}>{dayLabel(row.day)}</span>}
                </span>)}
              </div>
            </>}
          </section>
          {isSuperAdmin && !branchId
            ? <BarList title="Collected by branch" color="bg-brand-600" format={money}
                rows={data.byBranch.map(row => ({ label: row.branchName, value: row.amount }))}
                empty="No collections in this period." />
            : <BarList title="Collected by account" color="bg-brand-600" format={money}
                rows={data.byCollector.map(row => ({ label: row.username, value: row.amount }))}
                empty="No collections in this period." />}
        </div>

        <div className="grid items-start gap-4 xl:grid-cols-2">
          <BarList title="Actions taken by category" color="bg-orange-500" format={value => value.toLocaleString()}
            rows={data.byCategory.map(row => ({ label: getRemarkCategoryLabel(row.category), value: row.remarks }))}
            empty="No actions taken in this period." />
          <BarList title="Overdue members by days" color="bg-red-700" format={value => value.toLocaleString()}
            rows={overdueByDays.filter(row => row.value > 0)}
            empty="No overdue members." />
        </div>
        {isSuperAdmin && !branchId && data.byCollector.length > 0 && <BarList title="Collected by account" color="bg-brand-400" format={money}
          rows={data.byCollector.map(row => ({ label: row.username, value: row.amount, note: `· ${row.payments}` }))}
          empty="No collections in this period." />}
        {isSuperAdmin && userReport && <section className="panel p-4">
          <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-900">User activity</h2>
              <p className="text-xs text-slate-500">Visible to super admins only. Logins, visits and screen time are counted from when tracking was enabled.</p>
            </div>
            <label className="grid gap-1 text-sm">Rank top users by
              <select className="field" value={rankBy} onChange={event => setRankBy(event.target.value as RankBy)}>
                {RANK_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </label>
          </div>
          <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
            {([
              ["Total users", userReport.totals.users, Object.entries(userReport.totals.byRole).map(([role, count]) => `${count} ${ROLE_LABELS[role] ?? role}`).join(" · ")],
              ["Active users", userReport.totals.activeUsers, "in this period"],
              ["Logins", userReport.totals.logins, ""],
              ["Visits", userReport.totals.visits, "pages opened"],
              ["Screen time", duration(userReport.totals.screenSeconds), "all users"]
            ] as [string, string | number, string][]).map(([label, value, note]) => <div className="surface-soft p-3" key={label}>
              <p className="text-xs text-slate-600">{label}</p>
              <p className="mt-1 text-xl font-bold">{value}</p>
              {note && <p className="mt-0.5 text-xs text-slate-500">{note}</p>}
            </div>)}
          </div>
          <div className="overflow-x-auto rounded-xl border border-slate-200" tabIndex={0} role="region" aria-label="User activity">
            <table className="w-full min-w-[900px] text-sm">
              <thead className="bg-slate-100 text-xs font-semibold uppercase tracking-wide text-slate-600">
                <tr>
                  <th className="px-3 py-3 text-left">#</th>
                  <th className="px-3 py-3 text-left">Account</th>
                  <th className="px-3 py-3 text-left">Branch</th>
                  <th className="px-3 py-3 text-right">Actions</th>
                  <th className="px-3 py-3 text-right">Collected</th>
                  <th className="px-3 py-3 text-right">Logins</th>
                  <th className="px-3 py-3 text-right">Visits</th>
                  <th className="px-3 py-3 text-right">Screen time</th>
                  <th className="px-3 py-3 text-right">Last seen</th>
                </tr>
              </thead>
              <tbody>
                {(showAllUsers ? rankedUsers : rankedUsers.slice(0, TOP_USERS_LIMIT)).map((row, index) => <tr key={row.id} className="border-t border-slate-200 bg-white">
                  <td className="px-3 py-2.5 font-semibold text-slate-500">{index + 1}</td>
                  <td className="px-3 py-2.5"><span className="font-semibold text-slate-900">{row.name || row.username}</span><small className="block text-slate-500">{row.name && row.name !== row.username ? `${row.username} · ` : ""}{ROLE_LABELS[row.role] ?? row.role}</small></td>
                  <td className="px-3 py-2.5">{row.branchName}</td>
                  <td className="px-3 py-2.5 text-right" title={`${row.payments} payments, ${row.remarks} remarks`}>{row.actions}</td>
                  <td className="px-3 py-2.5 text-right">{money(row.collected)}</td>
                  <td className="px-3 py-2.5 text-right">{row.logins}</td>
                  <td className="px-3 py-2.5 text-right">{row.visits}</td>
                  <td className="px-3 py-2.5 text-right">{duration(row.screenSeconds)}</td>
                  <td className="px-3 py-2.5 text-right text-slate-500">{lastSeen(row.lastSeenAt)}</td>
                </tr>)}
                {rankedUsers.length === 0 && <tr><td colSpan={9} className="py-6 text-center text-slate-500">No users in this branch.</td></tr>}
              </tbody>
            </table>
          </div>
          {rankedUsers.length > TOP_USERS_LIMIT && <button type="button" className="btn-muted mt-3" onClick={() => setShowAllUsers(value => !value)}>
            {showAllUsers ? `Show top ${TOP_USERS_LIMIT} only` : `Show all ${rankedUsers.length} users`}
          </button>}
        </section>}

        <p className="text-xs text-slate-600">Overdue figures, PAR age groups and open loans reflect current loan data; collections and remarks cover {periodLabel(data.from, data.to).replace(/^[A-Z]/, letter => letter.toLowerCase())}. A member with loans in more than one PAR age group is counted in each.</p>
      </>}
    </div>
  </main>;
}
