import { Search } from "lucide-react";
import { displayName } from "../services/format";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { applyFilters } from "../components/FilterButton";
import { PaginationControls } from "../components/PaginationControls";
import { getRemarkCategoryLabel, paymentStatusLabel, getRemarkCategories } from "../constants/remarkCategories";
import { useAuth } from "../context/AuthContext";
import { useDebouncedValue } from "../hooks/useDebouncedValue";
import { apiRequest } from "../services/api";
import type { Paged } from "../types/models";
import { formatCurrency } from "./loans/format";
import type { LoanListPage, LoanRow, PaymentRecordRow, RemarkGroupRow } from "./loans/types";

const PAGE_SIZE = 20;

type BranchTab = "payments" | "actions" | "settled";
type Range = "today" | "7d" | "30d";

const TABS: Array<[BranchTab, string]> = [["payments", "Payments"], ["actions", "Actions"], ["settled", "Settled"]];
const RANGES: Array<[Range, string]> = [["today", "Today"], ["7d", "7 days"], ["30d", "30 days"]];
/** Words after "Collected", "Settled" and so on, for each date range. */
const RANGE_WORDS: Record<Range, string> = { today: "today", "7d": "in the last 7 days", "30d": "in the last 30 days" };

const asTab = (value: string | null): BranchTab => value === "actions" || value === "settled" ? value : "payments";
const asRange = (value: string | null, tab: BranchTab): Range =>
  value === "today" || value === "7d" || value === "30d" ? value : tab === "settled" ? "7d" : "today";

type Rows =
  | { tab: "payments"; items: PaymentRecordRow[]; total: number; amountTotal: number }
  | { tab: "actions"; items: RemarkGroupRow[]; total: number }
  | { tab: "settled"; items: LoanRow[]; total: number };

function shortTime(value: string | null | undefined, range: Range) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return range === "today"
    ? date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/**
 * LAS: what the whole branch recorded, in one place. One switch for Payments, Actions taken and
 * Settled accounts, one search, quick date ranges, a total at the top, and who recorded each row.
 */
export function BranchPage() {
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = asTab(searchParams.get("tab"));
  const range = asRange(searchParams.get("range"), tab);
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search.trim(), 300);
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<Rows | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const requestRef = useRef(0);

  useEffect(() => { setPage(1); }, [tab, range, debouncedSearch]);

  useEffect(() => {
    const request = ++requestRef.current;
    const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
    if (debouncedSearch) params.set("search", debouncedSearch);
    applyFilters(params, { date: range });
    setLoading(true);
    setError("");

    let load: Promise<Rows>;
    if (tab === "payments") {
      params.set("sort", "recent");
      load = apiRequest<Paged<PaymentRecordRow> & { amountTotal?: number }>(`/payments?${params}`)
        .then(result => ({ tab, items: result.items, total: result.total, amountTotal: Number(result.amountTotal) || 0 }));
    } else if (tab === "actions") {
      params.set("sort", "recent");
      if (debouncedSearch) {
        // Category labels live here, so also send the categories whose label matches the search.
        const query = debouncedSearch.toLowerCase();
        const categories = getRemarkCategories().filter(category => category.label.toLowerCase().includes(query)).map(category => category.value);
        if (categories.length) params.set("categories", categories.join(","));
      }
      load = apiRequest<Paged<RemarkGroupRow>>(`/loans/remarked?${params}`)
        .then(result => ({ tab, items: result.items, total: result.total }));
    } else {
      params.set("settled", "true");
      load = apiRequest<LoanListPage>(`/loans?${params}`)
        .then(result => ({ tab, items: result.items, total: result.total }));
    }

    load
      .then(result => { if (request === requestRef.current) setRows(result); })
      .catch(e => {
        if (request !== requestRef.current) return;
        setRows(null);
        setError(e instanceof Error ? e.message : "Unable to load branch records.");
      })
      .finally(() => { if (request === requestRef.current) setLoading(false); });
  }, [tab, range, page, debouncedSearch]);

  function choose(next: { tab?: BranchTab; range?: Range }) {
    const nextTab = next.tab ?? tab;
    // A new tab starts on its own default range (Today, or 7 days for Settled).
    const nextRange = next.range ?? (next.tab ? asRange(null, nextTab) : range);
    setSearchParams({ tab: nextTab, range: nextRange }, { replace: true });
  }

  const by = (name: string | null | undefined) => {
    if (!name) return "";
    return user && (name === displayName(user) || name === user.username) ? `by ${name} (you)` : `by ${name}`;
  };
  const loanLink = (loanId: number | null | undefined, history?: "payments" | "remarks") =>
    `/loan-details/${loanId}?from=branch&branchTab=${tab}${history ? `&tab=${history}` : ""}`;

  const current = rows?.tab === tab ? rows : null;
  const total = current?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const words = RANGE_WORDS[range];
  const placeholder = tab === "payments" ? "Search member, loan or OR number" : tab === "actions" ? "Search member, loan or note" : "Search member or loan account";

  return (
    <main className="page-shell">
      <header>
        <h1 className="page-title">Branch</h1>
        <p className="mt-0.5 text-sm text-slate-600">What the team recorded</p>
      </header>

      <div role="tablist" aria-label="Branch records" className="grid grid-cols-3 gap-1 rounded-xl bg-slate-200/70 p-1">
        {TABS.map(([value, label]) => (
          <button key={value} type="button" role="tab" aria-selected={tab === value}
            onClick={() => choose({ tab: value })}
            className={`h-11 rounded-lg text-sm font-bold transition ${tab === value ? "bg-white text-brand-700 shadow-sm" : "text-slate-600"}`}>
            {label}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap gap-2" role="group" aria-label="Date range">
        {RANGES.map(([value, label]) => (
          <button key={value} type="button" aria-pressed={range === value} onClick={() => choose({ range: value })}
            className={`h-11 rounded-full border px-4 text-sm font-bold transition ${range === value ? "border-brand-700 bg-brand-700 text-white" : "border-slate-300 bg-white text-slate-700"}`}>
            {label}
          </button>
        ))}
      </div>

      <section aria-label="Total" aria-live="polite" className="flex items-end justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4">
        {tab === "payments" ? (
          <>
            <div className="min-w-0">
              <p className="text-xs font-semibold text-slate-500">Collected {words}</p>
              <p className="mt-0.5 break-words text-2xl font-bold tracking-tight text-slate-900">
                {loading && !current ? "…" : formatCurrency(current?.tab === "payments" ? current.amountTotal : 0)}
              </p>
            </div>
            <p className="shrink-0 text-sm font-semibold text-slate-700">{total} payment{total === 1 ? "" : "s"}</p>
          </>
        ) : (
          <div className="min-w-0">
            <p className="text-xs font-semibold text-slate-500">
              {tab === "actions" ? `Members with actions taken ${words}` : `Accounts settled ${words}`}
            </p>
            <p className="mt-0.5 text-2xl font-bold text-slate-900">{loading && !current ? "…" : total}</p>
          </div>
        )}
      </section>

      <div className="relative">
        <Search size={16} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
        <input className="field h-11 pl-9" type="search" value={search} maxLength={120}
          placeholder={placeholder} aria-label="Search branch records"
          onChange={event => setSearch(event.target.value)} />
      </div>

      {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}

      <ul aria-label={TABS.find(([value]) => value === tab)?.[1]} aria-busy={loading} className="grid gap-2">
        {current?.tab === "payments" && current.items.map(item => (
          <li key={item.id}>
            <Link to={loanLink(item.loanId, "payments")} className="flex justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3 text-slate-900">
              <span className="min-w-0">
                <span className="block break-words text-sm font-semibold">{item.memberName}</span>
                <span className="mt-0.5 block break-all text-xs text-slate-500">
                  {item.orNo ? `OR ${item.orNo}` : item.loanAccountNo}{item.paymentStatus ? ` · ${paymentStatusLabel(item.paymentStatus)}` : ""}
                </span>
                <span className="mt-1 block text-xs font-semibold text-slate-700">{by(item.collectedBy)}</span>
              </span>
              <span className="shrink-0 text-right">
                <span className="block text-sm font-bold text-emerald-700">{formatCurrency(item.amount)}</span>
                <span className="mt-0.5 block text-xs text-slate-500">{shortTime(item.collectedAt, range)}</span>
              </span>
            </Link>
          </li>
        ))}
        {current?.tab === "actions" && current.items.map(item => (
          <li key={item.loan_id ?? item.id}>
            <Link to={loanLink(item.loan_id, "remarks")} className="flex justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3 text-slate-900">
              <span className="min-w-0">
                <span className="block break-words text-sm font-semibold">{item.member_name}</span>
                <span className="mt-0.5 line-clamp-2 block break-words text-xs text-slate-500">{item.remark}</span>
                <span className="mt-1 block text-xs font-semibold text-slate-700">{by(item.collector_name)}</span>
              </span>
              <span className="flex shrink-0 flex-col items-end gap-1">
                <span className="status-pill bg-blue-50 text-blue-800">{getRemarkCategoryLabel(item.category)}</span>
                <span className="text-xs text-slate-500">{shortTime(item.occurred_at, range)}</span>
              </span>
            </Link>
          </li>
        ))}
        {current?.tab === "settled" && current.items.map(loan => (
          <li key={loan.id}>
            <Link to={loanLink(loan.id)} className="flex justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3 text-slate-900">
              <span className="min-w-0">
                <span className="block break-words text-sm font-semibold">{loan.memberName}</span>
                <span className="mt-0.5 block break-all text-xs text-slate-500">{loan.loanAccountNo} · {loan.loanType}</span>
                <span className="mt-1 block text-xs text-slate-600">Last balance {formatCurrency(loan.loanBalance)}</span>
              </span>
              <span className="flex shrink-0 flex-col items-end gap-1">
                <span className="status-success">Settled</span>
                <span className="text-xs text-slate-500">{shortTime(loan.closedAt, "7d")}</span>
              </span>
            </Link>
          </li>
        ))}
        {!loading && current && current.items.length === 0 && (
          <li className="rounded-xl border border-slate-200 bg-white p-3 text-sm text-slate-600">
            {debouncedSearch ? "Nothing matches your search." : `Nothing recorded ${words}.`}
          </li>
        )}
      </ul>

      <PaginationControls currentPage={page} totalPages={totalPages} totalItems={total} pageSize={PAGE_SIZE} onPageChange={setPage} />
    </main>
  );
}
