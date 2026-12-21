import { useEscapeToClose } from "../hooks/useEscapeToClose";
import { displayName } from "../services/format";
import { createPortal } from "react-dom";
import { Camera, Download, Paperclip, Search, X } from "lucide-react";
import { ActiveFilterChips, dateFilterOptions, dateRangeOf, FilterButton, type FilterField, type FilterValues } from "../components/FilterButton";
import { useDebouncedValue } from "../hooks/useDebouncedValue";
import { RemarkPhotoView } from "../components/RemarkPhoto";
import { MapLink } from "../components/FieldEvidence";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ExportChoiceDialog } from "../components/ExportChoiceDialog";
import { PageHeader } from "../components/PageHeader";
import { ToastNotification } from "../components/ToastNotification";
import { useAuth } from "../context/AuthContext";
import { getRemarkCategoryLabel, paymentStatusLabel } from "../constants/remarkCategories";
import { apiDownload, apiRequest } from "../services/api";

interface Activity {
  id: number; kind: string; occurred_at: string; amount: number;
  or_no: string | null; remark: string | null; category: string | null;
  loan_id: number | null; loan_account_no: string | null; member_id: number;
  member_name: string;
  cif_key: string | null; collector_name: string | null; branch_name: string | null;
  attachment_name?: string | null;
  loan_type?: string | null; maturity_date?: string | null; loan_status?: string | null;
  contact_info?: string | null; address?: string | null; collector_role?: string | null;
  payment_status?: string | null;
  photo_id?: number | null; photo_latitude?: number | string | null; photo_longitude?: number | string | null;
  photo_accuracy?: number | string | null; photo_captured_at?: string | null;
  geo_latitude?: number | string | null; geo_longitude?: number | string | null; geo_accuracy?: number | string | null;
  proof_kind?: string | null; proof_name?: string | null; geo_place?: string | null;
}

const remarkPath = (item: Activity) => item.kind === "member_remark"
  ? `/borrowers/${item.member_id}/remarks/${item.id}`
  : `/loans/${item.loan_id}/remarks/${item.id}`;

const toNumberOrNull = (value: unknown) => value === null || value === undefined || value === "" ? null : Number(value);
interface History {
  items: Activity[];
  summary: { total: number; amount: number; payments: number; members: number; attachments?: number };
  total: number; page: number; pageSize: number;
}
const money = (value: number) => new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP" }).format(value);

const plainDateTime = (value: string) => value.replace("T", " ").replace(/\.\d+Z?$/, "");

/** Short date and time for phone cards, e.g. "Oct 15, 7:30 AM". */
function shortDateTime(value: string) {
  const parsed = new Date(plainDateTime(value).replace(" ", "T"));
  if (Number.isNaN(parsed.getTime())) return plainDateTime(value);
  return parsed.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** Date buttons on the field History page: how many days back from today each one starts. */
const FIELD_RANGES = [["today", "Today", 0], ["7d", "7 days", 6], ["30d", "30 days", 29]] as const;

function daysBack(days: number) {
  const today = new Date();
  return { from: localDateValue(new Date(today.getFullYear(), today.getMonth(), today.getDate() - days)), to: localDateValue(today) };
}

/** Day heading for the field list: "Today", "Yesterday", or e.g. "Mon, Dec 7". */
function dayLabel(day: string) {
  if (day === daysBack(0).from) return "Today";
  if (day === daysBack(1).from) return "Yesterday";
  const date = new Date(`${day}T00:00:00`);
  if (Number.isNaN(date.getTime())) return day;
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) });
}

function timeOnly(value: string) {
  const parsed = new Date(plainDateTime(value).replace(" ", "T"));
  return Number.isNaN(parsed.getTime()) ? "" : parsed.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

/** Groups activities (already newest first) under their day. */
function byDay(items: Activity[]) {
  const groups: Array<{ day: string; items: Activity[] }> = [];
  for (const item of items) {
    const day = plainDateTime(item.occurred_at).slice(0, 10);
    const last = groups[groups.length - 1];
    if (last && last.day === day) last.items.push(item); else groups.push({ day, items: [item] });
  }
  return groups;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

function localDateValue(date: Date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function initialExportDates() {
  const today = new Date();
  return { from: localDateValue(new Date(today.getFullYear(), today.getMonth(), 1)), to: localDateValue(today) };
}

interface Branch { id: number; name: string; code: string }
interface Account { id: number; username: string; fullName?: string; role: string; branchName: string | null }

export function CollectorHistoryPage() {
  return <CollectorHistoryDetails />;
}

function CollectorHistoryDetails({ collectorName }: { collectorName?: string }) {
  const { user } = useAuth();
  // Collectors and LAS see only their own activity, as "My Collection History".
  const isFieldUser = user?.role === "staff" || user?.role === "las";
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState<History | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [search, setSearch] = useState(params.get("search") ?? "");
  const initialDates = initialExportDates();
  // Collectors and LAS start on the last 7 days; admins and managers start on this month.
  const anyDate = params.get("period") === "any";
  const fieldStart = daysBack(6);
  const [exportFrom, setExportFrom] = useState(params.get("from") ?? (isFieldUser ? fieldStart.from : anyDate ? "" : initialDates.from));
  const [exportTo, setExportTo] = useState(params.get("to") ?? (isFieldUser ? fieldStart.to : anyDate ? "" : initialDates.to));
  const [datesOpen, setDatesOpen] = useState(false);
  const [draftFrom, setDraftFrom] = useState("");
  const [draftTo, setDraftTo] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const [exportChoiceOpen, setExportChoiceOpen] = useState(false);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [selectedActivity, setSelectedActivity] = useState<Activity | null>(null);
  useEscapeToClose(Boolean(selectedActivity), () => setSelectedActivity(null));
  useEscapeToClose(datesOpen, () => setDatesOpen(false));
  // Field users get one list of everything; search narrows it.
  const activeTab = isFieldUser ? "all" : params.get("type") ?? "all";
  const requestParams = new URLSearchParams(params);
  requestParams.delete("type");
  if (!isFieldUser) requestParams.delete("collectorId");
  if (isFieldUser) requestParams.set("collectorId", String(user.id));
  if (activeTab !== "all") requestParams.set("type", activeTab);
  // The date inputs can hold a default before the URL has dates, so totals must follow the inputs.
  if (exportFrom) requestParams.set("from", exportFrom); else requestParams.delete("from");
  if (exportTo) requestParams.set("to", exportTo); else requestParams.delete("to");
  const query = requestParams.toString();

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    apiRequest<History>(`/collection-history?${query}`).then(result => {
      if (active) setData(result);
    }).catch(e => {
      if (active) { setError(e instanceof Error ? e.message : "Unable to load history"); setData(null); }
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [query, refresh]);

  useEffect(() => {
    if (user?.role !== "super_admin" && user?.role !== "branch_admin") return;
    Promise.all([apiRequest<Branch[]>("/branches"), apiRequest<Account[]>("/staff")])
      .then(([loadedBranches, loadedAccounts]) => { setBranches(loadedBranches); setAccounts(loadedAccounts); })
      .catch(() => undefined);
  }, [user?.role, refresh]);

  // Search applies as you type (after a short pause), like Collection Records.
  const debouncedSearch = useDebouncedValue(search.trim(), 300);
  useEffect(() => {
    if (debouncedSearch !== (params.get("search") ?? "")) change("search", debouncedSearch);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedSearch]);
  // Follow the address bar (back/forward) without undoing what is being typed.
  useEffect(() => {
    const fromUrl = params.get("search") ?? "";
    setSearch(current => current.trim() === fromUrl ? current : fromUrl);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  // Admins and managers filter from the Filters popup: date (quick ranges, months, custom), branch, account, activity.
  const thisMonth = initialDates.from.slice(0, 7);
  const storedPeriod = params.get("period");
  const period = storedPeriod === "any" ? "" : storedPeriod ?? (params.get("from") || params.get("to") ? "custom" : thisMonth);
  const filterValues: FilterValues = {
    date: period, dateFrom: period === "custom" ? exportFrom : "", dateTo: period === "custom" ? exportTo : "",
    branchId: params.get("branchId") ?? "", userId: params.get("userId") ?? "", type: activeTab === "all" ? "" : activeTab
  };
  const filterFields: FilterField[] = [
    { key: "date", label: "Date", ariaLabel: "Filter by date", allLabel: "Any date", options: dateFilterOptions(), isDate: true },
    ...(user?.role === "super_admin"
      ? [{ key: "branchId", label: "Branch", allLabel: "All branches", display: "select" as const, options: branches.map(branch => [String(branch.id), `${branch.code} - ${branch.name}`] as const) }]
      : []),
    { key: "userId", label: "User account", allLabel: "All users", display: "select", options: accounts.map(account => [String(account.id), `${displayName(account)} (${account.role})`] as const) },
    { key: "type", label: "Activity", allLabel: "All activity", options: [["payments", "Payments"], ["remarks", "Actions Taken"]] }
  ];

  function changeFilters(changes: FilterValues) {
    const merged = { ...filterValues, ...changes };
    const next = new URLSearchParams(params);
    const set = (key: string, value: string) => { if (value) next.set(key, value); else next.delete(key); };
    if ("date" in changes || "dateFrom" in changes || "dateTo" in changes) {
      const range = dateRangeOf(merged);
      setExportFrom(range?.from ?? "");
      setExportTo(range?.to ?? "");
      // "Any date" is remembered as such, so it doesn't fall back to this month.
      next.set("period", merged.date || "any");
      set("from", range?.from ?? "");
      set("to", range?.to ?? "");
    }
    for (const key of ["branchId", "userId", "type"]) if (key in changes) set(key, changes[key]);
    next.delete("page");
    setParams(next);
  }

  function change(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    if (key !== "page") next.delete("page");
    setParams(next);
  }

  /** Field History: show one date range (from a date button or Pick dates). */
  function showRange(from: string, to: string) {
    setExportFrom(from);
    setExportTo(to);
    const next = new URLSearchParams(params);
    next.set("from", from);
    next.set("to", to);
    next.delete("page");
    setParams(next);
  }
  const activeRange = FIELD_RANGES.find(([, , days]) => {
    const range = daysBack(days);
    return range.from === exportFrom && range.to === exportTo;
  })?.[0] ?? "custom";
  const draftInvalid = !draftFrom || !draftTo || draftFrom > draftTo;

  // Field users may export all time (empty dates) or an open-ended range; admins choose a full range.
  const exportRangeInvalid = isFieldUser
    ? Boolean(exportFrom && exportTo && exportFrom > exportTo)
    : !exportFrom || !exportTo || exportFrom > exportTo;
  const rangeLabel = exportFrom && exportTo ? `${exportFrom} to ${exportTo}`
    : exportFrom ? `From ${exportFrom}` : exportTo ? `Up to ${exportTo}` : "All time";
  const rangeFileName = rangeLabel.toLowerCase().replace(/ /g, "-");
  function exportRangeParams() {
    const exportParams = new URLSearchParams({ export: "true" });
    if (exportFrom) exportParams.set("from", exportFrom);
    if (exportTo) exportParams.set("to", exportTo);
    return exportParams;
  }

  async function exportExcelReport() {
    if (exporting) return;
    if (exportRangeInvalid) { setExportError(isFieldUser ? "Select a valid export date range." : "Choose a date range under Filters before exporting."); return; }
    setExporting(true); setExportError("");
    try {
      const exportParams = exportRangeParams();
      if (activeTab !== "all") exportParams.set("type", activeTab);
      if (params.get("userId")) exportParams.set("userId", params.get("userId")!);
      if (params.get("branchId")) exportParams.set("branchId", params.get("branchId")!);
      const report = await apiRequest<History>(`/collection-history?${exportParams}`);
      const XLSX = await import("xlsx");
      const rows = report.items.map(item => ({
        Date: item.occurred_at.replace("T", " ").replace(/\.\d+Z?$/, ""),
        Member: item.member_name, "Loan Account": item.loan_account_no ?? "", "Loan Type": item.loan_type ?? "",
        Type: item.kind === "payment" ? "Payment" : "Action Taken", "Collected By": item.collector_name ?? "Unattributed",
        Amount: item.kind === "payment" ? Number(item.amount) : "", "OR Number": item.kind === "payment" ? (item.or_no ?? "") : "", Branch: item.branch_name ?? ""
      }));
      const sheet = XLSX.utils.json_to_sheet(rows);
      const workbook = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(workbook, sheet, "Collection History");
      XLSX.writeFile(workbook, `collection-history-${rangeFileName}.xlsx`);
    } catch (e) { setExportError(e instanceof Error ? e.message : "Unable to export collection history."); }
    finally { setExporting(false); }
  }

  async function exportPaymentReport() {
    if (exporting) return;
    if (exportRangeInvalid) {
      setExportError(isFieldUser ? "Select a valid export date range." : "Choose a date range under Filters before exporting.");
      return;
    }
    setExporting(true);
    setExportError("");
    try {
      const exportParams = exportRangeParams();
      if (activeTab !== "all") exportParams.set("type", activeTab);
      const selectedCollectorId = isFieldUser ? String(user.id) : params.get("collectorId");
      if (selectedCollectorId) exportParams.set("collectorId", selectedCollectorId);
      if (params.get("userId")) exportParams.set("userId", params.get("userId")!);
      if (params.get("branchId")) exportParams.set("branchId", params.get("branchId")!);
      const report = await apiRequest<History>(`/collection-history?${exportParams.toString()}`);
      const { jsPDF } = await import("jspdf");
      const pdf = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
      const selectedAccount = accounts.find(account => String(account.id) === params.get("userId"));
      const collector = isFieldUser ? (displayName(user) || "Collector") : (collectorName ?? (selectedAccount ? displayName(selectedAccount) : "All users"));
      const columns = [
        { label: "Date", width: 35 }, { label: "Collector", width: 30 }, { label: "Branch", width: 30 },
        { label: "Member", width: 38 }, { label: "Loan Account", width: 30 }, { label: "Type", width: 22 },
        { label: "OR Number", width: 55 }, { label: "Amount", width: 30 }
      ];
      const fit = (value: unknown, width: number) => {
        const text = String(value ?? "");
        if (pdf.getTextWidth(text) <= width - 4) return text;
        let shortened = text;
        while (shortened.length > 1 && pdf.getTextWidth(`${shortened}...`) > width - 4) shortened = shortened.slice(0, -1);
        return `${shortened}...`;
      };
      const drawHeader = () => {
        pdf.setFontSize(16);
        pdf.setFont("helvetica", "bold");
        pdf.text("Collection History Report", 10, 12);
        pdf.setFontSize(9);
        pdf.setFont("helvetica", "normal");
        pdf.text(`Account: ${collector}`, 10, 18);
        pdf.text(`Period: ${rangeLabel}`, 10, 23);
        pdf.text(`Activities: ${report.total}    Total collected: ${money(Number(report.summary.amount))}`, 10, 28);
        pdf.setFillColor(0, 61, 150);
        pdf.setTextColor(255, 255, 255);
        pdf.setFont("helvetica", "bold");
        let x = 10;
        columns.forEach(column => { pdf.rect(x, 33, column.width, 8, "F"); pdf.text(column.label, x + 2, 38); x += column.width; });
        pdf.setTextColor(20, 30, 45);
        pdf.setFont("helvetica", "normal");
        pdf.setFontSize(8);
      };
      drawHeader();
      let y = 47;
      report.items.forEach((item, index) => {
        if (y > 195) { pdf.addPage(); drawHeader(); y = 47; }
        if (index % 2 === 0) { pdf.setFillColor(245, 248, 252); pdf.rect(10, y - 5, 255, 7, "F"); }
        const values = [
          item.occurred_at.replace("T", " ").replace(/\.\d+Z?$/, ""), item.collector_name ?? "Unattributed",
          item.branch_name ?? "", item.member_name, item.loan_account_no ?? "", item.kind === "payment" ? "Payment" : "Action Taken",
          item.kind === "payment" ? (item.or_no || "-") : "-",
          item.kind === "payment" ? `PHP ${Number(item.amount).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : ""
        ];
        let x = 10;
        values.forEach((value, columnIndex) => {
          const column = columns[columnIndex];
          pdf.text(fit(value, column.width), columnIndex === values.length - 1 ? x + column.width - 2 : x + 2, y, columnIndex === values.length - 1 ? { align: "right" } : undefined);
          x += column.width;
        });
        y += 7;
      });
      if (report.items.length === 0) pdf.text("No activity found for the selected date range.", 10, 49);
      const safeName = collector.replace(/[^a-z0-9_-]+/gi, "-");
      pdf.save(`collection-history-${safeName}-${rangeFileName}.pdf`);
    } catch (e) {
      setExportError(e instanceof Error ? e.message : "Unable to export payment report.");
    } finally {
      setExporting(false);
    }
  }
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return <main className="page-shell">
    {!isFieldUser && <Link to="/collector-history" className="text-sm font-semibold text-brand-700">← Back to collectors</Link>}
    {isFieldUser ? <>
      {/* Collectors and LAS: their own work. Date buttons, one total, search, then one list by day. */}
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="page-title">History</h1>
          <p className="mt-0.5 text-sm text-slate-600">Your own payments and visits</p>
        </div>
        <button type="button" className="btn-muted h-11 w-11 shrink-0 p-0" disabled={exporting}
          aria-label={exporting ? "Exporting collection history..." : "Export collection history"} title="Export to Excel or PDF"
          onClick={() => { setExportError(""); setExportChoiceOpen(true); }}>
          <Download size={18} aria-hidden="true" className={exporting ? "animate-pulse" : ""} />
        </button>
      </header>
      {exportError && <p className="text-sm text-red-700" role="alert">{exportError}</p>}
      {/* Tight enough that all four fit on one row on a 375px phone. */}
      <div role="group" aria-label="Date range" className="flex flex-wrap gap-1.5">
        {FIELD_RANGES.map(([value, label, days]) => <button key={value} type="button" aria-pressed={activeRange === value}
          onClick={() => { const range = daysBack(days); showRange(range.from, range.to); }}
          className={`h-11 rounded-full border px-3 text-sm font-bold transition ${activeRange === value ? "border-brand-700 bg-brand-700 text-white" : "border-slate-300 bg-white text-slate-700"}`}>
          {label}
        </button>)}
        <button type="button" aria-pressed={activeRange === "custom"}
          onClick={() => { setDraftFrom(exportFrom); setDraftTo(exportTo); setDatesOpen(true); }}
          className={`h-11 rounded-full border px-3 text-sm font-bold transition ${activeRange === "custom" ? "border-brand-700 bg-brand-700 text-white" : "border-slate-300 bg-white text-slate-700"}`}>
          {activeRange === "custom" ? rangeLabel : "Pick dates"}
        </button>
      </div>
      {/* The total stays on screen while a new range loads, dimmed, so the list doesn't jump. */}
      <section aria-label="Totals for this date range" aria-busy={loading}
        className={`flex items-end justify-between gap-3 rounded-2xl bg-brand-600 p-4 text-white ${loading ? "opacity-70" : ""}`}>
        <div className="min-w-0">
          <p className="text-xs font-semibold text-brand-100">Collected</p>
          <p className="mt-0.5 break-words text-2xl font-bold tracking-tight">{data ? money(Number(data.summary.amount)) : "…"}</p>
        </div>
        {data && <p className="shrink-0 text-right text-sm font-semibold text-brand-100">
          {plural(Number(data.summary.payments), "payment")}<br />{plural(Number(data.summary.members), "member")}
        </p>}
      </section>
      <div className="relative">
        <Search size={16} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
        <input id="history-search" type="search" className="field h-11 pl-9" value={search} maxLength={120} aria-label="Search activity"
          placeholder="Search member, OR number or note"
          onChange={event => setSearch(event.target.value)} />
      </div>
    </> : <>
    <PageHeader title={collectorName ? `${collectorName}'s History` : "Collection History"}
      eyebrow="Collection Activity"
      actions={<button className="btn-muted" onClick={() => setRefresh(value => value + 1)}>Refresh</button>} />
    {!loading && data && (
      <div className="grid grid-cols-2 gap-2 sm:gap-3 xl:grid-cols-4">
        {[["Total collected", money(Number(data.summary.amount))], ["Payments", data.summary.payments],
          ["Members reached", data.summary.members], ["Follow-up notes", data.summary.total - data.summary.payments]].map(([label, value]) =>
          <section className="panel min-w-0 p-3 sm:p-4" key={label}>
            <p className="text-xs text-slate-600 sm:text-sm">{label}</p>
            <p className="mt-1 truncate text-lg font-bold sm:text-2xl">{value}</p>
          </section>)}
      </div>
    )}
    <section className="panel p-4">
      <div className="flex flex-wrap items-end gap-3">
        {/* Same toolbar as Collection Records: search as you type, then Filters and Export. */}
        <div className="flex w-full max-w-md items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search size={16} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input id="history-search" className="field pl-9" value={search} maxLength={120} aria-label="Search activity"
              placeholder="Search member, collector, loan, receipt, note"
              onChange={event => setSearch(event.target.value)} />
          </div>
          <FilterButton fields={filterFields} values={filterValues} onChange={changeFilters}
            resultLabel={data ? `${data.total.toLocaleString()} ${data.total === 1 ? "activity" : "activities"}` : undefined} />
          <button type="button" disabled={exporting} onClick={() => { setExportError(""); setExportChoiceOpen(true); }}
            aria-label={exporting ? "Exporting collection history..." : "Export collection history"} title="Export to Excel or PDF"
            className="flex h-10 shrink-0 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700 hover:border-brand-300 hover:text-brand-700 disabled:opacity-60">
            <Download size={16} aria-hidden="true" className={exporting ? "animate-pulse" : ""} />
            {exporting ? "Exporting..." : "Export"}
          </button>
        </div>
      </div>
      <ActiveFilterChips className="mt-3" fields={filterFields} values={filterValues} onChange={changeFilters} />
      {exportError && <p className="mt-2 text-sm text-red-700" role="alert">{exportError}</p>}
    </section>
    </>}
    <div id="history-panel" aria-busy={loading} className="grid min-w-0 gap-4">
    {error && <ToastNotification message={error} tone="error" onClose={() => setError("")} />}
    {isFieldUser ? (loading && !data ? <p role="status" className="text-sm text-slate-600">Loading…</p> : data && <>
      <section aria-label="Collection activity" className={`grid gap-2 ${loading ? "opacity-70" : ""}`}>
        {byDay(data.items).map(group => <div key={group.day} className="grid gap-2">
          <h2 className="mt-1 text-xs font-bold uppercase tracking-wide text-slate-600">{dayLabel(group.day)}</h2>
          <ul className="grid gap-2">
            {group.items.map(item => <li key={`${item.kind}-${item.id}`}>
              <button type="button" onClick={() => setSelectedActivity(item)}
                className="flex w-full items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3 text-left transition active:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-600">
                <span className="min-w-0">
                  <span className="block break-words text-sm font-semibold text-slate-900">{item.member_name}</span>
                  <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-slate-500">
                    <span className="truncate">{item.kind === "payment"
                      ? (item.or_no ? `OR ${item.or_no}` : "No OR number")
                      : (item.remark || getRemarkCategoryLabel(item.category))}</span>
                    {(item.photo_id || item.proof_kind === "photo") && <><Camera size={12} aria-hidden="true" className="shrink-0" /><span className="sr-only">Has photo</span></>}
                    {(item.attachment_name || (item.proof_kind && item.proof_kind !== "photo")) && <><Paperclip size={12} aria-hidden="true" className="shrink-0" /><span className="sr-only">Has attachment</span></>}
                  </span>
                </span>
                <span className="flex shrink-0 flex-col items-end gap-1">
                  {item.kind === "payment"
                    ? <span className="text-sm font-bold text-emerald-700">{money(Number(item.amount))}</span>
                    : <span className="max-w-[9rem] truncate rounded-full bg-brand-50 px-2 py-0.5 text-xs font-semibold text-brand-700">{getRemarkCategoryLabel(item.category)}</span>}
                  <span className="text-xs text-slate-500">{timeOnly(item.occurred_at)}</span>
                </span>
              </button>
            </li>)}
          </ul>
        </div>)}
        {data.items.length === 0 && <p className="rounded-xl border border-slate-200 bg-white p-4 text-center text-sm text-slate-600">
          {search.trim() ? "Nothing matches your search." : "Nothing recorded in these dates."}
        </p>}
      </section>
      {pages > 1 && <div className="flex items-center justify-between gap-2">
        <button className="btn-muted" disabled={data.page <= 1} onClick={() => change("page", String(data.page - 1))}>Previous</button>
        <span className="text-sm">Page {data.page} of {pages}</span>
        <button className="btn-muted" disabled={data.page >= pages} onClick={() => change("page", String(data.page + 1))}>Next</button>
      </div>}
    </>) : loading ? <p className="panel p-4" role="status">Loading collection history...</p> : data && <>
      <section className="panel min-w-0 p-4">
        {activeTab === "remarks" && <div className="mb-4 grid grid-cols-3 gap-3">
          <div className="surface-soft p-3"><p className="text-xs text-slate-600">Actions Taken</p><p className="mt-1 text-xl font-bold">{data.total}</p></div>
          <div className="surface-soft p-3"><p className="text-xs text-slate-600">Members</p><p className="mt-1 text-xl font-bold">{data.summary.members}</p></div>
          <div className="surface-soft p-3"><p className="text-xs text-slate-600">Attachments</p><p className="mt-1 text-xl font-bold">{Number(data.summary.attachments ?? 0)}</p></div>
        </div>}
        <p className="mb-3 text-sm text-slate-600">{data.total} activities matching your filters. Latest first.</p>
        <ul className="grid gap-2 lg:hidden" aria-label="Collection activity">
          {data.items.map(item => <li key={`${item.kind}-${item.id}`}>
            <button type="button" onClick={() => setSelectedActivity(item)}
              className="surface-soft block w-full p-3 text-left transition active:bg-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-600">
              <span className="flex items-start justify-between gap-3">
                <span className="min-w-0">
                  <span className="block truncate font-semibold text-slate-900">{item.member_name}</span>
                  <span className="mt-0.5 block truncate text-xs text-slate-500">
                    {item.loan_account_no || (item.kind === "member_remark" ? "Member note" : "No loan account")}
                    {!isFieldUser && item.branch_name ? ` · ${item.branch_name}` : ""}
                  </span>
                </span>
                <span className="shrink-0 text-right">
                  {item.kind === "payment"
                    ? <span className="block font-semibold text-emerald-700">{money(Number(item.amount))}</span>
                    : <span className="inline-block max-w-[9rem] truncate rounded-full bg-brand-50 px-2 py-0.5 text-[11px] font-semibold text-brand-700">{getRemarkCategoryLabel(item.category)}</span>}
                  <span className="mt-0.5 block text-[11px] text-slate-500">{shortDateTime(item.occurred_at)}</span>
                </span>
              </span>
              {item.kind === "payment"
                ? <span className="mt-2 block text-xs text-slate-600">OR Number: {item.or_no || "Not provided"}{item.payment_status ? ` · ${paymentStatusLabel(item.payment_status)}` : ""}</span>
                : item.remark && <span className="mt-2 block line-clamp-2 whitespace-pre-wrap break-words text-sm text-slate-700">{item.remark}</span>}
              {(!isFieldUser || item.attachment_name || item.photo_id) && <span className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                {!isFieldUser && <span>By {item.collector_name || "Unattributed"}</span>}
                {item.photo_id && <span className="inline-flex items-center gap-1"><Camera size={12} aria-hidden="true" />Photo</span>}
                {item.attachment_name && <span className="inline-flex items-center gap-1"><Paperclip size={12} aria-hidden="true" />Attachment</span>}
              </span>}
            </button>
          </li>)}
          {data.items.length === 0 && <li className="py-8 text-center text-slate-500">No collection activity found for these filters.</li>}
        </ul>
        <div role="region" aria-label="History table" tabIndex={0} className="hidden overflow-x-auto rounded-xl border border-slate-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-600 lg:block">
          <div className="grid min-w-[1200px] grid-cols-[1.2fr_1.3fr_1.1fr_1fr_0.8fr_1fr_1.5fr_1fr] gap-3 bg-slate-100 px-4 py-3 text-xs font-semibold uppercase tracking-wide text-slate-600"><span>Member</span><span>Loan account</span><span>Loan type</span><span>Added by</span><span>Type</span><span>Amount</span><span>OR Number</span><span>Date</span></div>
          <div className="grid min-w-[1200px] gap-0">
          {data.items.map(item => <article key={`${item.kind}-${item.id}`} tabIndex={0} role="button"
            onClick={() => setSelectedActivity(item)}
            onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setSelectedActivity(item); } }}
            className="grid cursor-pointer grid-cols-[1.2fr_1.3fr_1.1fr_1fr_0.8fr_1fr_1.5fr_1fr] items-center gap-3 border-b border-slate-200 bg-white px-4 py-3 text-sm transition hover:bg-brand-50/40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-600">
            <span className="font-semibold text-slate-900">{item.member_name}<small className="block font-normal text-slate-500">{item.branch_name || "No branch"}</small></span>
            <span className="text-brand-700">{item.loan_account_no || "-"}</span>
            <span>{item.loan_type || "-"}</span>
            <span>{item.collector_name || "Unattributed"}</span>
            <span>{item.kind === "payment" ? "Payment" : "Action Taken"}</span>
            <span>{item.kind === "payment" ? money(Number(item.amount)) : "-"}</span>
            <span className="flex min-w-0 items-center gap-1">
              {item.attachment_name && <Paperclip size={12} className="shrink-0 text-slate-400" aria-label="Has attachment" />}
              <span className="truncate">{item.kind === "payment" ? (item.or_no || "-") : "-"}</span>
            </span>
            <span className="text-slate-500">{plainDateTime(item.occurred_at)}</span>
          </article>)}
          {data.items.length === 0 && <p className="py-8 text-center text-slate-500">No collection activity found for these filters.</p>}
          </div>
        </div>
        <div className="mt-4 flex items-center justify-between gap-2">
          <button className="btn-muted" disabled={data.page <= 1} onClick={() => change("page", String(data.page - 1))}>Previous</button>
          <span className="text-sm">Page {data.page} of {pages}</span>
          <button className="btn-muted" disabled={data.page >= pages} onClick={() => change("page", String(data.page + 1))}>Next</button>
        </div>
      </section>
    </>}
    </div>
    {datesOpen && typeof document !== "undefined" && createPortal(<div className="modal-sheet-shell" role="presentation" onMouseDown={() => setDatesOpen(false)}>
      <section className="w-full max-w-md rounded-t-2xl bg-white p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] shadow-2xl sm:rounded-2xl" role="dialog" aria-modal="true" aria-labelledby="pick-dates-title" onMouseDown={event => event.stopPropagation()}>
        <div className="flex items-center justify-between gap-3">
          <h2 id="pick-dates-title" className="text-xl font-bold">Pick dates</h2>
          <button type="button" className="btn-muted h-11 w-11 shrink-0 p-0" aria-label="Close" onClick={() => setDatesOpen(false)}><X size={18} aria-hidden="true" /></button>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-3">
          <label className="grid min-w-0 gap-1 text-sm font-semibold text-slate-700">From
            <input type="date" className="field h-11 min-w-0 w-full font-normal" value={draftFrom} max={draftTo || undefined} onChange={event => setDraftFrom(event.target.value)} />
          </label>
          <label className="grid min-w-0 gap-1 text-sm font-semibold text-slate-700">To
            <input type="date" className="field h-11 min-w-0 w-full font-normal" value={draftTo} min={draftFrom || undefined} onChange={event => setDraftTo(event.target.value)} />
          </label>
        </div>
        <button type="button" className="btn-primary mt-4 h-12 w-full justify-center" disabled={draftInvalid}
          onClick={() => { showRange(draftFrom, draftTo); setDatesOpen(false); }}>Show</button>
      </section>
    </div>, document.body)}
    <ExportChoiceDialog open={exportChoiceOpen} title="Export collection history"
      description={`${rangeLabel} · uses your current filters`}
      onExcel={() => void exportExcelReport()} onPdf={() => void exportPaymentReport()} onClose={() => setExportChoiceOpen(false)} />
    {selectedActivity && typeof document !== "undefined" && createPortal(<div className="modal-sheet-shell" role="presentation" onMouseDown={() => setSelectedActivity(null)}>
      <section className="max-h-[90dvh] w-full max-w-2xl overflow-y-auto rounded-t-2xl bg-white p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] shadow-2xl sm:rounded-2xl sm:p-6" role="dialog" aria-modal="true" aria-labelledby="activity-detail-title" onMouseDown={event => event.stopPropagation()}>
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{selectedActivity.kind === "payment" ? "Payment" : selectedActivity.kind === "member_remark" ? "Member note" : "Loan note"}</p>
            <h2 id="activity-detail-title" className="mt-1 break-words text-xl font-bold">{selectedActivity.member_name}</h2>
          </div>
          {isFieldUser
            ? <button className="btn-muted h-11 w-11 shrink-0 p-0" type="button" aria-label="Close" onClick={() => setSelectedActivity(null)}><X size={18} aria-hidden="true" /></button>
            : <button className="btn-muted shrink-0" type="button" onClick={() => setSelectedActivity(null)}>Close</button>}
        </div>
        {isFieldUser && <p className="mt-0.5 text-sm text-slate-500">
          {selectedActivity.loan_account_no || "No loan account"} · {shortDateTime(selectedActivity.occurred_at)}
        </p>}
        {isFieldUser && selectedActivity.kind === "payment"
          ? <div className="mt-4">
              <p className="text-3xl font-bold tracking-tight text-emerald-700">{money(Number(selectedActivity.amount))}</p>
              <div className="mt-3 grid grid-cols-2 gap-4 text-sm">
                <div><p className="text-xs text-slate-500">OR number</p><p className="font-semibold">{selectedActivity.or_no || "Not provided"}</p></div>
                <div><p className="text-xs text-slate-500">Type</p><p className="font-semibold">{selectedActivity.payment_status ? paymentStatusLabel(selectedActivity.payment_status) : "-"}</p></div>
              </div>
            </div>
          : selectedActivity.kind === "payment"
          ? <div className="mt-4 grid grid-cols-2 gap-4"><div><p className="text-xs text-slate-500">Amount</p><p className="text-lg font-semibold">{money(Number(selectedActivity.amount))}</p></div><div><p className="text-xs text-slate-500">OR Number</p><p>{selectedActivity.or_no || "Not provided"}</p></div></div>
          : <div className="mt-4"><p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{getRemarkCategoryLabel(selectedActivity.category)}</p><p className="mt-2 whitespace-pre-wrap break-words">{selectedActivity.remark || "No description"}</p></div>}
        {selectedActivity.geo_latitude != null && selectedActivity.geo_longitude != null && <div className="mt-3">
          <MapLink point={{ latitude: Number(selectedActivity.geo_latitude), longitude: Number(selectedActivity.geo_longitude), accuracy: toNumberOrNull(selectedActivity.geo_accuracy), placeName: selectedActivity.geo_place ?? null }}
            label={selectedActivity.kind === "payment" ? "Where it was collected" : "View on map"} />
        </div>}
        {selectedActivity.kind === "payment" && selectedActivity.proof_kind && <div className="mt-3">
          {selectedActivity.proof_kind === "photo"
            ? <RemarkPhotoView path={`/loans/${selectedActivity.loan_id}/payments/${selectedActivity.id}/proof`} photo={{
                latitude: toNumberOrNull(selectedActivity.geo_latitude), longitude: toNumberOrNull(selectedActivity.geo_longitude),
                accuracy: toNumberOrNull(selectedActivity.geo_accuracy), placeName: selectedActivity.geo_place ?? null, capturedAt: plainDateTime(selectedActivity.occurred_at)
              }} />
            : <button type="button" className="btn-muted" onClick={() => {
                const item = selectedActivity;
                void apiDownload(`/loans/${item.loan_id}/payments/${item.id}/proof`, item.proof_name || "payment-proof")
                  .catch(e => setError(e instanceof Error ? e.message : "Unable to download proof"));
              }}><Paperclip size={14} aria-hidden="true" /><span className="truncate">Proof: {selectedActivity.proof_name}</span></button>}
        </div>}
        {selectedActivity.kind !== "payment" && selectedActivity.photo_id && <div className="mt-4">
          <RemarkPhotoView path={`${remarkPath(selectedActivity)}/photo`} photo={{
            latitude: toNumberOrNull(selectedActivity.photo_latitude),
            longitude: toNumberOrNull(selectedActivity.photo_longitude),
            accuracy: toNumberOrNull(selectedActivity.photo_accuracy),
            capturedAt: selectedActivity.photo_captured_at ?? ""
          }} />
        </div>}
        {!isFieldUser && <div className="mt-5 grid grid-cols-2 gap-4 text-sm">
          <div><p className="text-xs text-slate-500">Date</p><p>{plainDateTime(selectedActivity.occurred_at)}</p></div>
          <div><p className="text-xs text-slate-500">Recorded by</p><p className="break-words">{selectedActivity.collector_name || "Deleted account / unattributed"}</p></div>
          <div><p className="text-xs text-slate-500">Loan account</p><p className="break-words">{selectedActivity.loan_account_no || "No loan account"}</p></div>
          <div><p className="text-xs text-slate-500">Loan type</p><p className="break-words">{selectedActivity.loan_type || "-"}</p></div>
          <div><p className="text-xs text-slate-500">Branch</p><p className="break-words">{selectedActivity.branch_name || "No branch"}</p></div>
          <div><p className="text-xs text-slate-500">Contact</p><p className="break-words">{selectedActivity.contact_info || "-"}</p></div>
        </div>}
        {(selectedActivity.loan_id || selectedActivity.attachment_name) && <div className="mt-5 grid gap-2 sm:flex sm:flex-wrap">
          {selectedActivity.loan_id && <Link className="btn-primary justify-center" to={`/loan-details/${selectedActivity.loan_id}`}>Open loan</Link>}
          {selectedActivity.attachment_name && <button type="button" className="btn-muted justify-center" onClick={() => {
            const item = selectedActivity;
            void apiDownload(`${remarkPath(item)}/attachment`, item.attachment_name || "attachment").catch(e => setError(e instanceof Error ? e.message : "Unable to download attachment"));
          }}><Paperclip size={14} aria-hidden="true" /><span className="truncate">Download {selectedActivity.attachment_name}</span></button>}
        </div>}
      </section>
    </div>, document.body)}
  </main>;
}
