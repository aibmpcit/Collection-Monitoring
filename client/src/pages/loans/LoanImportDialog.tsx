import { ModalShell } from "../../components/ModalShell";
import { AlertTriangle, ArrowRight, Check, Download, FileSpreadsheet, Info, Upload, UserPlus, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { apiRequest } from "../../services/api";
import { loadXlsx, readSpreadsheet } from "../../services/spreadsheet";
import type { Branch } from "../../types/models";
import { formatDateTime } from "./format";
import { buildLoanTemplateWorkbook, loanRowsFromGrid, type LoanImportRow } from "./loanImport";
import type { LoanImportSkipRow, UploadValidationSummary as ValidationResult } from "./types";
import { LEVEL_LABELS } from "./UploadValidationSummary";

export interface LoanImportResult {
  preview: boolean;
  closeMissing: boolean;
  notInFile: number;
  remarksDuplicate: number;
  inserted: number;
  updated: number;
  reopened: number;
  closed: number;
  openBefore: number;
  skipped: number;
  skippedRows: LoanImportSkipRow[];
  closedLoans: Array<{ loanAccountNo: string; memberName: string }>;
  remarksImported: number;
  remarksInFile: number;
  remarksNote: string;
  /** Rows held by the checks (errors and conflicts with the master list). */
  held: number;
  /** Set on a check when most of the file's loan accounts already belong to another branch. */
  branchGuess?: { branchId: number; label: string; name: string; matches: number; accounts: number } | null;
  /** The branch had no loans: this upload is its master list and adds the members it names. */
  firstUpload?: boolean;
  membersAdded?: number;
  /** Updated loans whose new balance doesn't match the payments collected since the last upload. */
  collectionConflicts?: number;
  validation: ValidationResult;
}

/** Closing more than this share of a branch's open loans usually means the wrong file or branch. */
const CLOSE_WARNING_SHARE = 0.25;
/** Held rows that an up-to-date member master list usually clears. */
const MASTER_LIST_CODES = new Set(["NAME_MISMATCH", "NOT_IN_MASTER_LIST", "CODE_NAME_VARIES"]);

interface LoanImportDialogProps {
  isSuperAdmin: boolean;
  branches: Branch[];
  importBranchId: number;
  setImportBranchId: (branchId: number) => void;
  branchError: string;
  /** The last upload, shown beside the branch so it is clear what the new file replaces. */
  lastImport?: { uploadedAt: string; uploadedBy?: string | null; branch?: string | null } | null;
  onClose: () => void;
  onImported: (message: string) => void;
  /** Opens the Upload Issues tab (from the Done step). */
  onReviewIssues?: () => void;
  /** Opens the member master list (from the Done step, when held rows are mostly master list names). */
  onUpdateMasterList?: () => void;
}

type Step = "choose" | "review" | "done";
const STEPS: Array<[Step, string]> = [["choose", "File"], ["review", "Review"], ["done", "Done"]];

const plural = (count: number, word: string, many = `${word}s`) => `${count.toLocaleString()} ${count === 1 ? word : many}`;

function Line({ tone, icon, title, children, aside }: { tone: "ok" | "held" | "move"; icon: ReactNode; title: ReactNode; children?: ReactNode; aside?: ReactNode }) {
  const toneClass = tone === "ok" ? "bg-emerald-50 text-emerald-700" : tone === "held" ? "bg-amber-50 text-amber-700" : "bg-blue-50 text-blue-700";
  return <div className="flex items-start gap-3 rounded-xl border border-slate-200 p-3">
    <span aria-hidden="true" className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${toneClass}`}>{icon}</span>
    <div className="min-w-0 flex-1">
      <p className="text-sm font-bold text-slate-900">{title}</p>
      {children && <div className="mt-0.5 text-sm text-slate-600">{children}</div>}
    </div>
    {aside}
  </div>;
}

/**
 * Upload of a branch's overdue list in three steps: drop the file (it is checked at once, nothing
 * saved), one plain review, then Done with a way straight to the rows that were held.
 * Loans missing from the file move to Settled Accounts unless that switch is turned off (partial file).
 */
export function LoanImportDialog({
  isSuperAdmin, branches, importBranchId, setImportBranchId, branchError, lastImport,
  onClose, onImported, onReviewIssues, onUpdateMasterList
}: LoanImportDialogProps) {
  const [file, setFile] = useState<File | null>(null);
  const [step, setStep] = useState<Step>("choose");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [rows, setRows] = useState<LoanImportRow[]>([]);
  const [rowsInFile, setRowsInFile] = useState(0);
  // The report's "Date As Of": payments collected after it are compared with the next upload.
  const [asOf, setAsOf] = useState("");
  const [result, setResult] = useState<LoanImportResult | null>(null);
  // On by default: loans missing from the branch's updated list move to Settled Accounts.
  const [closeMissing, setCloseMissing] = useState(true);
  const [showHeld, setShowHeld] = useState(false);
  const [showClosing, setShowClosing] = useState(false);
  const [showFormat, setShowFormat] = useState(false);
  const [guessDismissed, setGuessDismissed] = useState(false);
  const [dragging, setDragging] = useState(false);

  const branch = branches.find(item => item.id === importBranchId);
  const branchName = isSuperAdmin ? (branch?.name ?? "the selected branch") : "your branch";
  const heldRows = [
    ...(result?.validation.rows ?? []).filter(item => item.level === "error" || item.level === "conflict").map(item => ({
      row: item.row, label: item.memberName || item.loanAccountNo || item.cifKey || "No account or member",
      reason: item.issues.filter(issue => issue.level !== "warning").map(issue => issue.message).join("; "),
      masterList: item.issues.some(issue => MASTER_LIST_CODES.has(issue.code)),
      // Uploads never add members, so these wait until the member is added on Members.
      noMember: item.issues.some(issue => issue.code === "MEMBER_NOT_FOUND")
    })),
    ...(result?.skippedRows ?? []).map(item => ({ row: item.row, label: item.loanAccountNo || item.cifKey, reason: item.reason, masterList: false, noMember: false }))
  ].sort((a, b) => a.row - b.row);
  const heldCount = heldRows.length;
  const conflictCount = result?.collectionConflicts ?? 0;
  const masterListHeld = heldRows.filter(item => item.masterList).length;
  const noMemberHeld = heldRows.filter(item => item.noMember).length;
  const warnings = result?.validation.warnings ?? 0;
  const ready = result?.validation.ready ?? 0;
  const closingShare = result && result.openBefore > 0 ? result.closed / result.openBefore : 0;
  const guess = result?.branchGuess && !guessDismissed ? result.branchGuess : null;

  function resetTo(next: Step = "choose") {
    setStep(next);
    setResult(null);
    setRows([]);
    setError("");
    setShowHeld(false);
    setShowClosing(false);
    setGuessDismissed(false);
  }

  function body(mapped: LoanImportRow[], count: number, name: string, preview: boolean, close: boolean, branchId = importBranchId, date = asOf) {
    return { rows: mapped, preview, closeMissing: close, fileName: name, rowsInFile: count, ...(date ? { asOf: date } : {}), ...(isSuperAdmin ? { branchId } : {}) };
  }

  /** Reads the file and asks the server what an import would do. Nothing is saved. */
  async function checkFile(target: File | null = file, close = closeMissing, branchId = importBranchId) {
    if (!target) return;
    if (isSuperAdmin && branchId <= 0) { setError("Choose the branch first."); return; }
    setPending(true);
    setError("");
    try {
      // The same file checked again (other branch or Settled switch): reuse the rows already read.
      let mapped = rows;
      let count = rowsInFile;
      if (mapped.length === 0) {
        const { grid, headerRow } = await readSpreadsheet(target);
        // Every loan row goes to the server, which checks it against the master list and the stored records.
        let date: string;
        ({ rows: mapped, rowsInFile: count, asOf: date } = loanRowsFromGrid(grid, headerRow));
        setAsOf(date);
        setRows(mapped);
        setRowsInFile(count);
      }
      if (mapped.length === 0) {
        setResult(null);
        setError("This file has no data rows.");
        setStep("choose");
        return;
      }
      const preview = await apiRequest<LoanImportResult>("/loans/bulk", "POST", body(mapped, count, target.name, true, close, branchId));
      setResult(preview);
      setStep("review");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to read this file.");
      setStep("choose");
    } finally {
      setPending(false);
    }
  }

  function pickFile(next: File | null) {
    if (!next) return;
    setFile(next);
    setRows([]);
    resetTo("choose");
    void checkFileFor(next);
  }

  /** A newly chosen file: read it, then check it. */
  async function checkFileFor(next: File) {
    setPending(true);
    setError("");
    try {
      if (isSuperAdmin && importBranchId <= 0) { setError("Choose the branch first."); return; }
      const { grid, headerRow } = await readSpreadsheet(next);
      const { rows: mapped, rowsInFile: count, asOf: date } = loanRowsFromGrid(grid, headerRow);
      setRows(mapped);
      setRowsInFile(count);
      setAsOf(date);
      if (mapped.length === 0) { setError("This file has no data rows."); return; }
      const preview = await apiRequest<LoanImportResult>("/loans/bulk", "POST", body(mapped, count, next.name, true, closeMissing, importBranchId, date));
      setResult(preview);
      setStep("review");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to read this file.");
    } finally {
      setPending(false);
    }
  }

  async function confirmImport() {
    if (!file) return;
    setPending(true);
    setError("");
    try {
      const saved = await apiRequest<LoanImportResult>("/loans/bulk", "POST", body(rows, rowsInFile, file.name, false, closeMissing));
      setResult(saved);
      setStep("done");
      const parts = [`${saved.inserted} new`, `${saved.updated} updated`];
      if (saved.reopened) parts.push(`${saved.reopened} reopened`);
      if (saved.closeMissing) parts.push(`${saved.closed} moved to Settled Accounts`);
      if (saved.remarksImported) parts.push(`${saved.remarksImported} actions taken imported`);
      if (saved.held) parts.push(`${saved.held} held in Upload issues`);
      if (saved.collectionConflicts) parts.push(`${plural(saved.collectionConflicts, "collection conflict")} to check in Upload issues`);
      onImported(`Import complete: ${parts.join(", ")}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to import this file.");
    } finally {
      setPending(false);
    }
  }

  function toggleCloseMissing(next: boolean) {
    setCloseMissing(next);
    // What moves to Settled Accounts depends on this switch, so check the file again.
    if (step === "review") void checkFile(file, next);
  }

  function switchBranch(branchId: number) {
    setImportBranchId(branchId);
    setGuessDismissed(false);
    if (file) void checkFile(file, closeMissing, branchId);
  }

  async function downloadProblems() {
    const XLSX = await loadXlsx();
    const lines = [
      ...(result?.validation.rows ?? []).filter(item => item.level).map(item => ({
        Row: item.row, Level: LEVEL_LABELS[item.level!], "Loan Account": item.loanAccountNo, "Member Code": item.cifKey,
        "Name in File": item.memberName, "Name in Master List": item.masterName, Reason: item.issues.map(issue => issue.message).join("; ")
      })),
      ...(result?.skippedRows ?? []).map(item => ({
        Row: item.row, Level: "Not saved", "Loan Account": item.loanAccountNo, "Member Code": item.cifKey,
        "Name in File": "", "Name in Master List": "", Reason: item.reason
      }))
    ].sort((a, b) => a.Row - b.Row);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(lines), "Rows to Check");
    XLSX.writeFile(workbook, `rows-to-check-${(file?.name ?? "loans").replace(/\.[^.]+$/, "")}.xlsx`);
  }

  async function downloadTemplate() {
    try {
      const XLSX = await loadXlsx();
      XLSX.writeFile(buildLoanTemplateWorkbook(XLSX), "loan-import-template.xlsx");
    } catch {
      setError("Unable to download the template.");
    }
  }

  const stepIndex = STEPS.findIndex(([value]) => value === step);
  const imported = (result?.inserted ?? 0) + (result?.updated ?? 0);

  return createPortal(
    <ModalShell labelledBy="loan-import-title" onClose={onClose} busy={pending}>
      <div className="modal-card flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden p-0">
        <header className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 pb-3 pt-5">
          <div className="min-w-0">
            <h3 id="loan-import-title" className="text-xl font-bold text-slate-900">{step === "done" ? "Loans imported" : "Import loans"}</h3>
            <p className="mt-0.5 truncate text-sm text-slate-500">
              {file && step !== "choose" ? `${file.name} into ${branchName}` : "The branch's complete overdue list from the loan system"}
            </p>
            <ol aria-label="Steps" className="mt-2.5 flex flex-wrap items-center gap-2 text-xs font-bold">
              {STEPS.map(([value, label], index) => <li key={value} aria-current={value === step ? "step" : undefined}
                className={`flex items-center gap-1.5 ${index <= stepIndex ? "text-slate-900" : "text-slate-500"}`}>
                <span className={`inline-flex h-5 w-5 items-center justify-center rounded-full text-[11px] ${
                  index < stepIndex ? "bg-brand-600 text-white" : index === stepIndex ? "border-2 border-brand-600 text-brand-600" : "border-2 border-slate-300"}`}>
                  {index < stepIndex ? <Check size={12} strokeWidth={3} aria-hidden="true" /> : index + 1}
                </span>
                {label}
                {index < STEPS.length - 1 && <span aria-hidden="true" className="ml-1 h-0.5 w-6 bg-slate-200" />}
              </li>)}
            </ol>
          </div>
          <button type="button" className="btn-muted h-10 w-10 shrink-0 p-0" aria-label="Close" onClick={onClose} disabled={pending}><X size={18} aria-hidden="true" /></button>
        </header>

        <div className="grid gap-3 overflow-y-auto px-5 py-4" aria-busy={pending}>
          {step === "choose" && <>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
              {isSuperAdmin && <label className="flex items-center gap-2 font-bold text-slate-800">Branch
                <select className="field h-10 w-56 font-normal" value={importBranchId} disabled={pending} aria-label="Select branch for loan import"
                  onChange={event => { setImportBranchId(Number(event.target.value)); setError(""); }}>
                  <option value={0}>Choose a branch</option>
                  {branches.map(item => <option key={item.id} value={item.id}>{item.code} - {item.name}</option>)}
                </select>
              </label>}
              {lastImport && !(isSuperAdmin && lastImport.branch && branch && !lastImport.branch.includes(branch.name)) && <span className="text-slate-500">
                Last upload {formatDateTime(lastImport.uploadedAt)}{lastImport.uploadedBy ? ` by ${lastImport.uploadedBy}` : ""}
              </span>}
            </div>
            <label
              className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed px-4 py-10 text-center transition ${
                dragging ? "border-brand-600 bg-brand-50" : "border-brand-200 bg-slate-50 hover:border-brand-400"} ${pending ? "pointer-events-none opacity-70" : ""}`}
              onDragOver={event => { event.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={event => { event.preventDefault(); setDragging(false); pickFile(event.dataTransfer.files?.[0] ?? null); }}
            >
              <span aria-hidden="true" className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-100 text-brand-700"><Upload size={24} /></span>
              <span className="text-base font-extrabold text-slate-900">{pending ? `Checking ${file?.name ?? "the file"}…` : "Drop the Excel or CSV file here"}</span>
              <span className="text-sm text-slate-500">or <span className="font-bold text-brand-700 underline">choose a file</span> · checking starts right away, nothing is saved yet</span>
              <input type="file" accept=".csv,.xls,.xlsx" className="sr-only" disabled={pending} aria-label="Loan spreadsheet"
                onChange={event => { pickFile(event.target.files?.[0] ?? null); event.target.value = ""; }} />
            </label>
          </>}

          {step === "review" && result && <>
            {guess && <div role="alert" className="flex gap-3 rounded-xl border border-orange-300 bg-orange-50 p-3 text-orange-900">
              <AlertTriangle size={20} className="mt-0.5 shrink-0" aria-hidden="true" />
              <div className="min-w-0">
                <p className="font-extrabold">This looks like {guess.name}'s list, not {branchName}'s</p>
                <p className="mt-1 text-sm">
                  {guess.matches.toLocaleString()} of the file's {guess.accounts.toLocaleString()} loan accounts are already recorded under {guess.label}.
                </p>
                {isSuperAdmin && <div className="mt-2 flex flex-wrap gap-2">
                  <button type="button" className="btn-primary" disabled={pending} onClick={() => switchBranch(guess.branchId)}>Import into {guess.name} instead</button>
                  <button type="button" className="btn-muted" disabled={pending} onClick={() => setGuessDismissed(true)}>Keep {branchName}</button>
                </div>}
              </div>
            </div>}

            <div>
              <p className="text-2xl font-bold tracking-tight text-slate-900">{plural(ready, "loan")} will be imported</p>
              <p className="mt-0.5 text-sm text-slate-600">
                {heldCount > 0 ? `${plural(heldCount, "row")} ${heldCount === 1 ? "is" : "are"} held for checking. ` : ""}Nothing is saved until you press Import.
              </p>
            </div>

            {result.firstUpload && <Line tone="ok" icon={<UserPlus size={17} aria-hidden="true" />}
              title={`First upload for ${branchName}: ${plural(result.membersAdded ?? 0, "member")} will be added`}>
              This file becomes the branch's master list. Later weekly uploads only update loans; new member codes wait in Upload Issues.
            </Line>}

            <Line tone="ok" icon={<Check size={17} aria-hidden="true" />}
              title={`${result.inserted.toLocaleString()} new · ${result.updated.toLocaleString()} updated${result.reopened ? ` (${result.reopened} reopened)` : ""}`}>
              Balances, arrears and PAR age replace the last upload.
              {result.remarksImported > 0 && ` ${plural(result.remarksImported, "action taken", "actions taken")} will be added.`}
              {warnings > 0 && ` ${plural(warnings, "row")} ${warnings === 1 ? "has" : "have"} a note; see the download.`}
            </Line>

            {heldCount > 0 && <Line tone="held" icon={<AlertTriangle size={17} aria-hidden="true" />}
              title={`${plural(heldCount, "row")} held for checking, not imported`}
              aside={<span className="flex shrink-0 gap-1.5">
                <button type="button" className="btn-muted h-9 px-3 text-sm" aria-expanded={showHeld} onClick={() => setShowHeld(open => !open)}>{showHeld ? "Hide rows" : "See rows"}</button>
                <button type="button" className="btn-muted h-9 w-9 p-0" aria-label="Download rows to check" title="Download rows to check" onClick={() => void downloadProblems()}><Download size={15} aria-hidden="true" /></button>
              </span>}>
              {noMemberHeld > heldCount / 2 ? "Most are members who are not in Members yet. Add them first, then retry."
                : masterListHeld > heldCount / 2 ? "Most are names or member codes that differ from the branch's master list." : "They go to Upload Issues, where you can fix and retry them."}
              {showHeld && <ul aria-label="Rows to check" className="mt-2 grid max-h-56 gap-1.5 overflow-y-auto border-t border-slate-100 pt-2 text-xs">
                {heldRows.slice(0, 100).map(item => <li key={`${item.row}-${item.label}`} className="grid grid-cols-[4rem_minmax(0,1fr)_minmax(0,1.6fr)] gap-2">
                  <span className="text-slate-500">Row {item.row}</span>
                  <b className="truncate text-slate-900">{item.label}</b>
                  <span className="text-slate-700">{item.reason}</span>
                </li>)}
                {heldCount > 100 && <li className="text-slate-500">and {heldCount - 100} more in the download</li>}
              </ul>}
            </Line>}

            {conflictCount > 0 && <Line tone="held" icon={<AlertTriangle size={17} aria-hidden="true" />}
              title={`${plural(conflictCount, "loan")} ${conflictCount === 1 ? "doesn't" : "don't"} match what collectors recorded`}>
              Payments recorded since the last upload don't match the new balance. {conflictCount === 1 ? "It is" : "They are"} still
              updated, and each one waits in Upload Issues to be checked.
            </Line>}

            {(result.notInFile > 0 || result.closed > 0) && <Line tone="move" icon={<ArrowRight size={17} aria-hidden="true" />}
              title={closeMissing
                ? `${plural(result.closed, "loan")} ${result.closed === 1 ? "isn't" : "aren't"} in this file → move to Settled Accounts`
                : `${plural(result.notInFile, "open loan")} ${result.notInFile === 1 ? "isn't" : "aren't"} in this file and will stay open`}
              aside={<label className="flex shrink-0 items-center gap-2" title="Turn off only for a partial file">
                <input type="checkbox" role="switch" className="peer sr-only" checked={closeMissing} disabled={pending}
                  aria-label="Move loans that are not in this file to Settled Accounts"
                  onChange={event => toggleCloseMissing(event.target.checked)} />
                <span aria-hidden="true" className="relative inline-flex h-6 w-11 rounded-full bg-slate-300 transition peer-checked:bg-brand-600 peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-brand-600
                  after:absolute after:left-0.5 after:top-0.5 after:h-5 after:w-5 after:rounded-full after:bg-white after:shadow after:transition peer-checked:after:translate-x-5" />
              </label>}>
              {closeMissing
                ? "They keep their payments and actions taken, and come back if they appear in a later upload. Turn this off only for a partial file."
                : "Turn this on when the file is the branch's complete list."}
              {result.closedLoans.length > 0 && <>
                {" "}<button type="button" className="font-bold text-brand-700 underline-offset-2 hover:underline" aria-expanded={showClosing}
                  onClick={() => setShowClosing(open => !open)}>{showClosing ? "Hide the list" : result.notInFile === 1 ? "See the loan" : `See the ${result.notInFile.toLocaleString()} loans`}</button>
                {showClosing && <ul className="mt-2 grid max-h-40 gap-0.5 overflow-y-auto border-t border-slate-100 pt-2 text-xs text-slate-700">
                  {result.closedLoans.map(loan => <li key={loan.loanAccountNo}>{loan.loanAccountNo} · {loan.memberName}</li>)}
                  {result.notInFile > result.closedLoans.length && <li className="text-slate-500">and {result.notInFile - result.closedLoans.length} more</li>}
                </ul>}
              </>}
            </Line>}

            {result.closeMissing && closingShare > CLOSE_WARNING_SHARE && !guess && (
              <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
                This would move {result.closed} of {result.openBefore} open loans ({Math.round(closingShare * 100)}%) to Settled Accounts.
                Check that this is the complete list for {branchName} before importing.
              </p>
            )}
            {result.validation.fileIssues.map(issue => <p key={issue.code} className="flex gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-700">
              <Info size={14} className="mt-0.5 shrink-0" aria-hidden="true" />{issue.message}</p>)}
            {result.remarksNote && <p className="flex gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-700">
              <Info size={14} className="mt-0.5 shrink-0" aria-hidden="true" />{result.remarksNote}</p>}
          </>}

          {step === "done" && result && <>
            <div className="flex items-center gap-3">
              <span aria-hidden="true" className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-700"><Check size={26} strokeWidth={3} /></span>
              <div>
                <p className="text-2xl font-bold tracking-tight text-slate-900">{plural(imported, "loan")} imported</p>
                <p className="mt-0.5 text-sm text-slate-600">
                  {[...(result.firstUpload ? [`${plural(result.membersAdded ?? 0, "member")} added`] : []),
                    `${result.inserted.toLocaleString()} new`, `${result.updated.toLocaleString()} updated`,
                    ...(result.closeMissing && result.closed ? [`${result.closed.toLocaleString()} moved to Settled Accounts`] : []),
                    ...(result.remarksImported ? [`${plural(result.remarksImported, "action taken", "actions taken")} added`] : [])].join(" · ")}
                </p>
              </div>
            </div>
            {heldCount > 0 && <>
              <Line tone="held" icon={<AlertTriangle size={17} aria-hidden="true" />}
                title={`${plural(heldCount, "row")} ${heldCount === 1 ? "is" : "are"} waiting in Upload Issues`}>
                {noMemberHeld > heldCount / 2
                  ? `${noMemberHeld} of them are members who are not in Members yet. Add them with Add Member, then retry.`
                  : masterListHeld > heldCount / 2
                  ? `${masterListHeld} of them are names or member codes that differ from the branch's master list. In Upload Issues a name can be imported as the master list has it.`
                  : "Fix them there and retry, or ignore the ones that are not needed."}
              </Line>
              <div className="flex flex-wrap gap-2 sm:pl-11">
                {onReviewIssues && <button type="button" className="btn-primary gap-1.5" onClick={onReviewIssues}>
                  Review {plural(heldCount, "held row")}<ArrowRight size={16} aria-hidden="true" />
                </button>}
                {onUpdateMasterList && noMemberHeld > heldCount / 2 && <button type="button" className="btn-muted gap-1.5" onClick={onUpdateMasterList}>
                  <UserPlus size={15} aria-hidden="true" />Add members
                </button>}
              </div>
            </>}
            {conflictCount > 0 && <>
              <Line tone="held" icon={<AlertTriangle size={17} aria-hidden="true" />}
                title={`${plural(conflictCount, "collection conflict")} to check in Upload Issues`}>
                These loans were updated, but their new balance doesn't match the payments collectors recorded. Check each one
                against the core system, then mark it checked.
              </Line>
              {heldCount === 0 && onReviewIssues && <div className="flex flex-wrap gap-2 sm:pl-11">
                <button type="button" className="btn-primary gap-1.5" onClick={onReviewIssues}>
                  Review {plural(conflictCount, "conflict")}<ArrowRight size={16} aria-hidden="true" />
                </button>
              </div>}
            </>}
          </>}

          {(error || branchError) && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error || branchError}</p>}
          {pending && <div className="import-progress-track" role="progressbar" aria-label="Loan import in progress" aria-valuetext="Working on the loan file">
            <div className="import-progress-bar" />
          </div>}

          {step === "choose" && showFormat && <div className="grid gap-2 rounded-xl bg-slate-50 p-3 text-xs text-slate-600">
            <p>Columns: Member Code, Member Name, Address, Contact No., Loan Account Number, Loan Product, Release Date, Maturity, Loan Amount, Loan Balance, Principal Arrears, Interest, Fines, Total, PAR Age, plus any action taken columns (Personal Visit, Demand Letter, …).</p>
            <button type="button" className="btn-muted h-9 w-fit gap-1.5 px-3 text-sm" onClick={() => void downloadTemplate()} disabled={pending}>
              <Download size={15} aria-hidden="true" />Download Template
            </button>
          </div>}
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
          {step === "choose" && <button type="button" className="inline-flex items-center gap-1.5 text-sm font-bold text-brand-700" aria-expanded={showFormat}
            onClick={() => setShowFormat(open => !open)}><Info size={14} aria-hidden="true" />File format and template</button>}
          {step === "review" && <button type="button" className="inline-flex items-center gap-1.5 text-sm font-bold text-brand-700" disabled={pending}
            onClick={() => { setFile(null); resetTo("choose"); }}>
            <FileSpreadsheet size={15} aria-hidden="true" />Change file
          </button>}
          {step === "done" && <span />}
          <div className="ml-auto flex gap-2">
            {step !== "done" && <button type="button" className="btn-muted" onClick={onClose} disabled={pending}>Cancel</button>}
            {step === "review" && result && <button type="button" className="btn-primary" disabled={pending} onClick={() => void confirmImport()}>
              {pending ? "Importing..." : `Import ${plural(ready, "loan")}`}
            </button>}
            {step === "done" && <button type="button" className="btn-primary" onClick={onClose}>Done</button>}
          </div>
        </footer>
      </div>
    </ModalShell>,
    document.body
  );
}
