import { Check, Search } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { PaginationControls } from "../components/PaginationControls";
import { RecordVisitSheet, type SavedVisit, type VisitLoan } from "../components/RecordVisitSheet";
import { ToastNotification } from "../components/ToastNotification";
import { getRemarkCategoryLabel } from "../constants/remarkCategories";
import { useAuth } from "../context/AuthContext";
import { useDebouncedValue } from "../hooks/useDebouncedValue";
import { apiRequest } from "../services/api";
import { hasPermission } from "../services/permissions";
import { formatCurrency } from "./loans/format";
import type { LoanListPage, LoanRow } from "./loans/types";

const PAGE_SIZE = 20;

/** One row of the signed-in user's own activity today, from Collection History. */
interface ActivityRow {
  kind: "payment" | "loan_remark" | "member_remark";
  loan_id: number | null;
  amount: number | string;
  category?: string | null;
}

interface TodayActivity {
  items: ActivityRow[];
  summary: { amount: number | string; members: number | string };
}

/** What was done on one loan today: total paid, and the actions taken. */
interface LoanToday {
  paid: number;
  actions: string[];
}

function localDay(date = new Date()): string {
  return date.toLocaleDateString("en-CA");
}

/**
 * Home for collectors and LAS. Most-overdue accounts first, each with a Record button that opens one
 * form for the visit, and a tick on accounts already visited today. Saving keeps you on the list.
 */
export function TodayPage() {
  const { user } = useAuth();
  const canPay = hasPermission(user, "add_payments");
  const canRemark = hasPermission(user, "add_remarks");
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search.trim(), 300);
  const [page, setPage] = useState(1);
  const [loans, setLoans] = useState<LoanRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [done, setDone] = useState<Map<number, LoanToday>>(new Map());
  const [collected, setCollected] = useState(0);
  const [visited, setVisited] = useState(0);
  const [recording, setRecording] = useState<VisitLoan | null>(null);
  const loanRequest = useRef(0);
  const today = new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });

  const loadLoans = useCallback(async () => {
    const request = ++loanRequest.current;
    const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE), sort: "par" });
    if (debouncedSearch) params.set("search", debouncedSearch);
    setLoading(true);
    try {
      const result = await apiRequest<LoanListPage>(`/loans?${params}`);
      if (request !== loanRequest.current) return;
      setLoans(result.items);
      setTotal(result.total);
      if (result.page !== page) setPage(result.page);
      setError("");
    } catch (e) {
      if (request === loanRequest.current) setError(e instanceof Error ? e.message : "Unable to load accounts.");
    } finally {
      if (request === loanRequest.current) setLoading(false);
    }
  }, [page, debouncedSearch]);

  // Field accounts see only their own history, so this is "what I did today".
  const loadToday = useCallback(async () => {
    const day = localDay();
    try {
      const result = await apiRequest<TodayActivity>(`/collection-history?from=${day}&to=${day}&export=true`);
      const byLoan = new Map<number, LoanToday>();
      for (const item of result.items) {
        if (!item.loan_id) continue;
        const entry = byLoan.get(item.loan_id) ?? { paid: 0, actions: [] };
        if (item.kind === "payment") entry.paid += Number(item.amount) || 0;
        else entry.actions.push(getRemarkCategoryLabel(item.category));
        byLoan.set(item.loan_id, entry);
      }
      setDone(byLoan);
      setCollected(Number(result.summary.amount) || 0);
      setVisited(Number(result.summary.members) || 0);
    } catch {
      // The list still works without today's ticks; the totals just stay as they were.
    }
  }, []);

  useEffect(() => { void loadLoans(); }, [loadLoans]);
  useEffect(() => { void loadToday(); }, [loadToday]);
  useEffect(() => { setPage(1); }, [debouncedSearch]);

  function handleSaved(saved: SavedVisit) {
    setRecording(null);
    setMessage(saved.message);
    void loadToday();
    if (saved.amount > 0) void loadLoans();
  }

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const firstOther = loans.findIndex(loan => !(Number(loan.parAge) > 0));

  return (
    <main className="page-shell">
      {message && <ToastNotification message={message} tone="success" duration={4000} onClose={() => setMessage("")} />}

      <header>
        <h1 className="page-title">Today</h1>
        <p className="mt-0.5 text-sm text-slate-600">{today}</p>
      </header>

      <section aria-label="Today so far" className="grid grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] gap-3 rounded-2xl bg-brand-600 p-4 text-white">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-brand-100">Collected today</p>
          <p className="mt-0.5 break-words text-2xl font-bold tracking-tight">{formatCurrency(collected)}</p>
        </div>
        <div className="min-w-0">
          <p className="text-xs font-semibold text-brand-100">Members visited</p>
          <p className="mt-0.5 text-2xl font-bold">{visited}</p>
        </div>
      </section>

      <div className="relative">
        <Search size={16} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
        <input className="field h-11 pl-9" type="search" value={search} maxLength={120}
          placeholder="Search loan records" aria-label="Search loan records"
          onChange={event => setSearch(event.target.value)} />
      </div>

      {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}

      <section aria-label="Accounts" aria-busy={loading} className="grid gap-2">
        {loans.map((loan, index) => {
          const overdue = Number(loan.parAge) > 0;
          const visit = done.get(loan.id);
          const heading = index === 0 && overdue ? "Overdue" : index === firstOther && index > 0 ? "Not overdue" : "";
          return (
            <div key={loan.id} className="contents">
              {heading && <h2 className="mt-2 text-xs font-bold uppercase tracking-wide text-slate-600">{heading}</h2>}
              <article className={`flex items-center gap-3 rounded-xl border border-slate-200 p-3 ${visit ? "bg-slate-50" : "bg-white"}`}>
                <Link to={`/loan-details/${loan.id}?from=today`} className="min-w-0 flex-1 text-slate-900">
                  <span className="block break-words text-sm font-semibold">{loan.memberName}</span>
                  <span className="mt-0.5 block break-all text-xs text-slate-600">{loan.loanAccountNo} · Due {formatCurrency(loan.total)}</span>
                  <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    {overdue && <span className="status-danger">Overdue {loan.parAge} days</span>}
                    {visit && (
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                        <Check size={14} aria-hidden="true" />
                        {visit.paid > 0 ? `Paid ${formatCurrency(visit.paid)} today` : `${visit.actions[0] ?? "Visited"} today`}
                      </span>
                    )}
                  </span>
                </Link>
                {(canPay || canRemark) && (
                  <button type="button"
                    className={`${visit ? "btn-muted" : "btn-primary"} h-10 shrink-0 px-4`}
                    aria-label={`Record visit for ${loan.memberName}`}
                    onClick={() => setRecording({ id: loan.id, memberName: loan.memberName, loanAccountNo: loan.loanAccountNo, total: loan.total })}>
                    Record
                  </button>
                )}
              </article>
            </div>
          );
        })}
        {!loading && loans.length === 0 && (
          <p className="rounded-xl border border-slate-200 bg-white p-3 text-sm text-slate-600">
            {debouncedSearch ? "No accounts match your search." : "No open accounts in your branch."}
          </p>
        )}
      </section>

      <PaginationControls currentPage={page} totalPages={totalPages} totalItems={total} pageSize={PAGE_SIZE} onPageChange={setPage} />

      {recording && (
        <RecordVisitSheet loan={recording} canPay={canPay} canRemark={canRemark}
          onClose={() => setRecording(null)} onSaved={handleSaved} />
      )}
    </main>
  );
}
