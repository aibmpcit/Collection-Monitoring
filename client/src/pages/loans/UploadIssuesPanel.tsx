import { RotateCcw, Search } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ExportButton } from "../../components/ExportButton";
import { ModalShell } from "../../components/ModalShell";
import { PaginationControls } from "../../components/PaginationControls";
import { ToastNotification } from "../../components/ToastNotification";
import { useDebouncedValue } from "../../hooks/useDebouncedValue";
import { apiRequest } from "../../services/api";
import { fetchAllPages, plainDateTime, type ExportColumn, type TableExport } from "../../services/tableExport";
import { formatDateTime } from "./format";
import type { UploadIssuePage, UploadIssueRecord } from "./types";
import { LEVEL_LABELS, LevelBadge } from "./UploadValidationSummary";

const PAGE_SIZE = 15;
type StatusFilter = UploadIssueRecord["status"] | "all";

const STATUS_LABELS: Record<UploadIssueRecord["status"], string> = {
  open: "Open",
  ignored: "Ignored",
  resolved: "Imported",
  superseded: "Replaced by a newer upload"
};

/** An updated loan whose new balance doesn't match the payments collectors recorded; marked checked, not imported. */
const isCollectionConflict = (issue: UploadIssueRecord) => issue.codes.some(code => code.startsWith("COLLECTION_"));
const statusLabel = (issue: UploadIssueRecord) => issue.status === "resolved" && isCollectionConflict(issue) ? "Checked" : STATUS_LABELS[issue.status];

const EXPORT_COLUMNS: ExportColumn<UploadIssueRecord>[] = [
  { label: "Uploaded", value: row => plainDateTime(row.uploadedAt) },
  { label: "Branch", value: row => row.branch },
  { label: "File", value: row => row.fileName, width: 1.4 },
  { label: "Row", value: row => row.row, width: 0.5 },
  { label: "Level", value: row => LEVEL_LABELS[row.level] },
  { label: "Loan Account", value: row => row.loanAccountNo },
  { label: "Member Code", value: row => row.cifKey },
  { label: "Name in File", value: row => row.memberName, width: 1.3 },
  { label: "Name in Master List", value: row => row.masterName, width: 1.3 },
  { label: "Issue", value: row => row.message, width: 3 },
  { label: "Status", value: row => statusLabel(row) },
  { label: "Note", value: row => row.note, width: 1.5 }
];

const canUseMasterName = (issue: UploadIssueRecord) => issue.codes.includes("NAME_MISMATCH") && Boolean(issue.masterName);

/**
 * Rows of delinquent / past due uploads that were not imported: errors in the data and conflicts
 * with the master list of members. Fix the master list (or the loan system) and retry a row, take
 * the master list's name for a name conflict, or ignore it with a reason. A branch's next upload
 * replaces the issues still open from its previous one.
 */
export function UploadIssuesPanel({ branchId, onOpenCountChange }: {
  /** Branch chosen on the page (0 = all branches the user can see). */
  branchId: number;
  /** Open errors + conflicts in scope, for the tab badge. */
  onOpenCountChange?: (count: number) => void;
}) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<StatusFilter>("open");
  const [level, setLevel] = useState<"" | "error" | "conflict">("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<UploadIssuePage | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState(0);
  const [ignoring, setIgnoring] = useState<UploadIssueRecord | null>(null);
  const [message, setMessage] = useState<{ text: string; tone: "error" | "success" } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const requestRef = useRef(0);
  const search = useDebouncedValue(query.trim(), 300);

  useEffect(() => { setPage(1); }, [search, status, level, branchId]);

  function listParams() {
    const params = new URLSearchParams({ status });
    if (level) params.set("level", level);
    if (search) params.set("search", search);
    if (branchId > 0) params.set("branchId", String(branchId));
    return params;
  }

  useEffect(() => {
    const request = ++requestRef.current;
    const params = listParams();
    params.set("page", String(page));
    params.set("pageSize", String(PAGE_SIZE));
    setLoading(true);
    apiRequest<UploadIssuePage>(`/upload-issues?${params}`)
      .then(result => {
        if (request !== requestRef.current) return;
        setData(result);
        onOpenCountChange?.(result.open.errors + result.open.conflicts);
        if (result.page !== page) setPage(result.page);
      })
      .catch(e => { if (request === requestRef.current) setMessage({ text: e instanceof Error ? e.message : "Unable to load upload issues", tone: "error" }); })
      .finally(() => { if (request === requestRef.current) setLoading(false); });
  }, [page, search, status, level, branchId, refresh]);

  async function prepareExport(): Promise<TableExport<UploadIssueRecord>> {
    const base = listParams();
    const rows = await fetchAllPages(path => apiRequest<UploadIssuePage>(path), (exportPage, pageSize) => {
      const params = new URLSearchParams(base);
      params.set("page", String(exportPage));
      params.set("pageSize", String(pageSize));
      return `/upload-issues?${params}`;
    });
    return {
      title: "Upload Issues", fileBase: "upload-issues", columns: EXPORT_COLUMNS, rows,
      details: [`Status: ${status === "all" ? "All" : STATUS_LABELS[status]}${level ? `, ${LEVEL_LABELS[level]}s only` : ""}${search ? `, search "${search}"` : ""}`, `Rows: ${rows.length}`]
    };
  }

  async function retry(issue: UploadIssueRecord, useMasterName: boolean) {
    setBusyId(issue.id);
    setMessage(null);
    try {
      const result = await apiRequest<{ inserted: number; updated: number }>(`/upload-issues/${issue.id}/retry`, "POST", { useMasterName });
      setMessage({ text: `Row ${issue.row} (${issue.loanAccountNo || issue.cifKey}) was ${result.inserted ? "imported as a new loan" : "imported"}.`, tone: "success" });
    } catch (e) {
      setMessage({ text: `Still can't import row ${issue.row}: ${e instanceof Error ? e.message : "unknown problem"}`, tone: "error" });
    } finally {
      setBusyId(0);
      setRefresh(value => value + 1);
    }
  }

  async function changeStatus(issue: UploadIssueRecord, next: "ignored" | "open" | "resolved", note = "") {
    setBusyId(issue.id);
    setMessage(null);
    try {
      await apiRequest(`/upload-issues/${issue.id}`, "PATCH", { status: next, note });
      const done = { ignored: "ignored", open: "reopened", resolved: "marked checked" }[next];
      setMessage({ text: `${isCollectionConflict(issue) ? issue.loanAccountNo || `Row ${issue.row}` : `Row ${issue.row}`} ${done}.`, tone: "success" });
      setIgnoring(null);
    } catch (e) {
      setMessage({ text: e instanceof Error ? e.message : "Unable to update this issue", tone: "error" });
    } finally {
      setBusyId(0);
      setRefresh(value => value + 1);
    }
  }

  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const open = data?.open ?? { errors: 0, conflicts: 0 };

  const actions = (issue: UploadIssueRecord) => {
    const busy = busyId === issue.id;
    if (issue.status === "open" && isCollectionConflict(issue)) {
      // The loan was updated by the upload; someone compares it with the core system and marks it checked.
      return <button type="button" className="btn-primary h-9 px-3 text-xs" disabled={busy} onClick={() => setIgnoring(issue)}
        aria-label={`Mark the collection conflict on ${issue.loanAccountNo || `row ${issue.row}`} checked`}>
        Mark checked
      </button>;
    }
    if (issue.status === "open") {
      return <div className="flex flex-wrap gap-2">
        {canUseMasterName(issue) && <button type="button" className="btn-primary h-9 px-3 text-xs" disabled={busy}
          onClick={() => void retry(issue, true)} aria-label={`Use master list name ${issue.masterName} for row ${issue.row} and import`}>
          Use master list name
        </button>}
        <button type="button" className="btn-muted h-9 px-3 text-xs" disabled={busy} onClick={() => void retry(issue, false)}
          aria-label={`Check row ${issue.row} again and import it if it passes`}>
          {busy ? "Checking..." : "Check again"}
        </button>
        <button type="button" className="btn-muted h-9 px-3 text-xs" disabled={busy} onClick={() => setIgnoring(issue)}
          aria-label={`Ignore row ${issue.row}`}>
          Ignore
        </button>
      </div>;
    }
    return <div className="grid gap-1 text-xs text-slate-600">
      <span>{statusLabel(issue)}{issue.resolvedBy ? ` by ${issue.resolvedBy}` : ""}{issue.resolvedAt ? `, ${formatDateTime(issue.resolvedAt)}` : ""}</span>
      {issue.note && <span className="text-slate-500">{issue.note}</span>}
      {(issue.status === "ignored" || (issue.status === "resolved" && isCollectionConflict(issue))) && <button type="button" className="btn-muted h-9 w-fit gap-1.5 px-3 text-xs" disabled={busy}
        onClick={() => void changeStatus(issue, "open")} aria-label={`Reopen row ${issue.row}`}>
        <RotateCcw size={14} /><span>Reopen</span>
      </button>}
    </div>;
  };

  const member = (issue: UploadIssueRecord) => <>
    <span className="block font-semibold text-slate-900">{issue.memberName || "No name in file"}</span>
    <small className="block text-slate-500">{issue.cifKey || "No member code"}</small>
    {issue.masterName && issue.masterName !== issue.memberName && <small className="block text-slate-600">Master list: {issue.masterName}</small>}
  </>;

  return (
    <>
      {message && <ToastNotification message={message.text} tone={message.tone} onClose={() => setMessage(null)} />}
      <div className="grid gap-3">
        <p className="text-sm text-slate-600">
          Rows from loan uploads that were not imported: fix the master list of members or the loan system, then check the row
          again. A branch's next upload replaces these. Also collection conflicts: loans whose new balance doesn't match the
          payments collectors recorded. Those loans were updated; compare each with the core system and mark it checked.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-0 flex-1 sm:max-w-md">
            <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input className="field pl-9" value={query} onChange={event => setQuery(event.target.value)}
              placeholder="Search account, member, code or issue" aria-label="Search upload issues" />
          </div>
          <select className="field w-full sm:w-44" value={status} onChange={event => setStatus(event.target.value as StatusFilter)} aria-label="Issue status">
            <option value="open">Open</option>
            <option value="ignored">Ignored</option>
            <option value="resolved">Imported or checked</option>
            <option value="superseded">Replaced by newer upload</option>
            <option value="all">All statuses</option>
          </select>
          <select className="field w-full sm:w-40" value={level} onChange={event => setLevel(event.target.value as typeof level)} aria-label="Issue level">
            <option value="">Errors and conflicts</option>
            <option value="error">Errors only</option>
            <option value="conflict">Conflicts only</option>
          </select>
          <ExportButton label="upload issues" prepare={prepareExport} />
        </div>
        <p className="text-sm text-slate-600" aria-live="polite">
          {loading ? "Loading..." : `${total} row(s) shown · ${open.errors} open error(s), ${open.conflicts} open conflict(s)`}
        </p>

        <ul className="grid gap-2 lg:hidden" aria-label="Upload issues">
          {items.map(issue => <li key={issue.id} className="surface-soft grid gap-2 p-3">
            <span className="flex items-start justify-between gap-3">
              <span className="min-w-0 text-sm">{member(issue)}</span>
              <LevelBadge level={issue.level} />
            </span>
            <span className="text-xs text-slate-600">
              {issue.loanAccountNo || "No loan account"} · Row {issue.row}{issue.fileName ? ` of ${issue.fileName}` : ""}
              {issue.branch ? ` · ${issue.branch}` : ""}
            </span>
            <span className="text-sm text-slate-800">{issue.message}</span>
            {actions(issue)}
          </li>)}
          {!loading && total === 0 && <li className="py-8 text-center text-sm text-slate-500">{status === "open" ? "No open upload issues." : "No upload issues match."}</li>}
        </ul>

        <div className="table-shell hidden w-full overflow-x-auto lg:block">
          <table className="table-clean w-full text-sm">
            <thead className="bg-c1">
              <tr>
                <th>Upload</th>
                <th>Member</th>
                <th>Loan Account</th>
                <th>Issue</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {items.map(issue => <tr key={issue.id} className="align-top">
                <td className="w-44 max-w-[11rem]">
                  <span className="block font-semibold text-slate-900">Row {issue.row}</span>
                  <small className="block truncate text-slate-600" title={issue.fileName}>{issue.fileName || "No file name"}</small>
                  <small className="block text-slate-600">{formatDateTime(issue.uploadedAt)}</small>
                  {issue.branch && <small className="block truncate text-slate-600" title={issue.branch}>{issue.branch}</small>}
                </td>
                <td>{member(issue)}</td>
                <td className="break-all">{issue.loanAccountNo || "-"}</td>
                <td className="min-w-[14rem]">
                  <span className="mb-1 block"><LevelBadge level={issue.level} /></span>
                  <span className="text-slate-800">{issue.message}</span>
                </td>
                <td className="w-56">{actions(issue)}</td>
              </tr>)}
            </tbody>
          </table>
          {!loading && total === 0 && <p className="p-3 text-sm text-slate-500">{status === "open" ? "No open upload issues." : "No upload issues match."}</p>}
        </div>

        <PaginationControls currentPage={page} totalPages={Math.max(1, Math.ceil(total / PAGE_SIZE))} totalItems={total} pageSize={PAGE_SIZE} onPageChange={setPage} />
      </div>
      {ignoring && <IgnoreDialog issue={ignoring} busy={busyId === ignoring.id} onCancel={() => setIgnoring(null)}
        onConfirm={note => void changeStatus(ignoring, isCollectionConflict(ignoring) ? "resolved" : "ignored", note)} />}
    </>
  );
}

function IgnoreDialog({ issue, busy, onCancel, onConfirm }: {
  issue: UploadIssueRecord; busy: boolean; onCancel: () => void; onConfirm: (note: string) => void;
}) {
  const titleId = useId();
  const [note, setNote] = useState("");
  if (isCollectionConflict(issue)) return createPortal(
    <ModalShell labelledBy={titleId} onClose={onCancel} busy={busy}>
      <form className="modal-card grid max-w-md gap-3" onSubmit={event => { event.preventDefault(); onConfirm(note.trim()); }}>
        <h3 id={titleId} className="text-lg font-semibold">Mark {issue.loanAccountNo || `row ${issue.row}`} checked?</h3>
        <p className="text-sm text-slate-700">{issue.message}</p>
        <p className="text-sm text-slate-600">The loan keeps the uploaded figures. You can reopen this later from the Imported or checked filter.</p>
        <label className="grid gap-1 text-sm font-semibold text-slate-700">
          What you found (optional)
          <input autoFocus className="field font-normal" value={note} maxLength={255} onChange={event => setNote(event.target.value)}
            placeholder="e.g. Payment posted after the report date" />
        </label>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="btn-muted" onClick={onCancel} disabled={busy}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={busy}>{busy ? "Saving..." : "Mark checked"}</button>
        </div>
      </form>
    </ModalShell>,
    document.body
  );
  return createPortal(
    <ModalShell labelledBy={titleId} onClose={onCancel} busy={busy}>
      <form className="modal-card grid max-w-md gap-3" onSubmit={event => { event.preventDefault(); onConfirm(note.trim()); }}>
        <h3 id={titleId} className="text-lg font-semibold">Ignore row {issue.row}?</h3>
        <p className="text-sm text-slate-600">
          {issue.loanAccountNo || issue.cifKey} stays out of the loan list. You can reopen it later from the Ignored filter.
        </p>
        <label className="grid gap-1 text-sm font-semibold text-slate-700">
          Reason (optional)
          {/* The dialog's only field takes focus, so the reason can be typed straight away. */}
          <input autoFocus className="field font-normal" value={note} maxLength={255} onChange={event => setNote(event.target.value)}
            placeholder="e.g. Loan restructured, new account number" />
        </label>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="btn-muted" onClick={onCancel} disabled={busy}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={busy}>{busy ? "Saving..." : "Ignore row"}</button>
        </div>
      </form>
    </ModalShell>,
    document.body
  );
}
