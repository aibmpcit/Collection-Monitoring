import { AlertTriangle, Check, Download, Info, Pencil, Upload, Users, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ModalShell } from "../../components/ModalShell";
import { apiRequest } from "../../services/api";
import { findHeaderIndex, gridToRecords, loadXlsx, readSpreadsheet } from "../../services/spreadsheet";
import { normalizeDate } from "../loans/loanImport";

export interface MasterListRow {
  row: number;
  cifKey: string;
  memberName: string;
  branch: string;
  status: string;
  /** YYYY-MM-DD, or the cell as written when it isn't a date (the server reports it). */
  lastActivity: string;
}

export interface MasterListResult {
  preview: boolean;
  rowsInFile: number;
  valid: number;
  /** Extra rows of members listed more than once (one per savings account), counted once. */
  duplicatesMerged?: number;
  inserted: number;
  renamed: number;
  moved: number;
  statusChanged: number;
  unchanged: number;
  errorCount: number;
  errors: Array<{ row: number; cifKey: string; memberName: string; reason: string }>;
  changes: Array<{ row: number; cifKey: string; kind: "renamed" | "moved" | "status"; from: string; to: string }>;
  notInList: Array<{ branchId: number; branch: string; count: number; examples: string[] }>;
}

// [header, guidance, example]
export const MASTER_LIST_TEMPLATE: [string, string, string][] = [
  ["CIF Key", "Member's CIF key / member code", "000123"],
  ["Member Name", "Full name as registered", "Juan Dela Cruz"],
  ["Branch", "Branch code or name", "ALT"],
  ["Status", "active, inactive, resigned or deceased (blank = active)", "active"],
  ["Last Activity", "Optional: date of the member's last account movement (YYYY-MM-DD or MM/DD/YYYY)", "2026-11-30"]
];

const headerKey = (value: string) => value.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
// The savings export's headers work too: Br, CIF Key, AccountName, LastMoveDate (its other columns are ignored).
const COLUMNS: Record<keyof Omit<MasterListRow, "row">, string[]> = {
  cifKey: ["cifkey", "cif", "membercode", "cifno"],
  memberName: ["membername", "name", "fullname", "accountname"],
  branch: ["branch", "branchcode", "branchname", "br"],
  status: ["status", "memberstatus"],
  lastActivity: ["lastactivity", "lastmovedate"]
};

/** Reads master list rows from spreadsheet records (header -> cell), keeping the spreadsheet row number. */
export function mapMasterListRows(records: Record<string, unknown>[]): MasterListRow[] {
  return records.map((record, index) => {
    const cells = new Map(Object.entries(record).map(([header, value]) => [headerKey(header), String(value ?? "").trim()]));
    const read = (field: keyof typeof COLUMNS) => COLUMNS[field].map(key => cells.get(key)).find(value => value) ?? "";
    const lastActivity = read("lastActivity");
    return {
      row: Number(record.__row) > 0 ? Number(record.__row) : index + 2,
      cifKey: read("cifKey"), memberName: read("memberName"), branch: read("branch"), status: read("status"),
      lastActivity: lastActivity ? normalizeDate(lastActivity) || lastActivity : ""
    };
  }).filter(row => row.cifKey || row.memberName || row.branch);
}

const sameName = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();

/**
 * One name per CIF key when a member has several accounts: a joint account adds co-owners after "/",
 * and some accounts carry a fuller version of the name (middle initial, suffix). Codes whose names
 * really differ are left as they are, so the check lists them for a person to decide.
 */
function chooseMemberNames(rows: MasterListRow[]): MasterListRow[] {
  const byCode = new Map<string, MasterListRow[]>();
  for (const row of rows) if (row.cifKey) byCode.set(row.cifKey.toUpperCase(), [...(byCode.get(row.cifKey.toUpperCase()) ?? []), row]);
  const chosen = new Map<string, string>();
  for (const [code, group] of byCode) {
    if (new Set(group.map(row => sameName(row.memberName))).size < 2) continue;
    const own = group.map(row => row.memberName).filter(name => !name.includes("/"));
    const candidates = [...new Set(own.length ? own : group.map(row => row.memberName.split("/")[0].trim()))];
    // The longest name, when every other one is the same name cut short.
    const longest = candidates.reduce((a, b) => (sameName(b).length > sameName(a).length ? b : a));
    if (candidates.every(name => sameName(longest).startsWith(sameName(name)))) chosen.set(code, longest);
  }
  return rows.map(row => (chosen.has(row.cifKey.toUpperCase()) ? { ...row, memberName: chosen.get(row.cifKey.toUpperCase())! } : row));
}

/** Reads a master list grid: finds the heading row (under any report title), maps the columns and picks one name per member. */
export function readMasterListGrid(grid: unknown[][], headerRow = 1): MasterListRow[] {
  const start = findHeaderIndex(grid, Object.values(COLUMNS).flat());
  return chooseMemberNames(mapMasterListRows(gridToRecords(grid.slice(start), headerRow + start)));
}

type Step = "choose" | "review" | "done";
const STEPS: Array<[Step, string]> = [["choose", "File"], ["review", "Review"], ["done", "Done"]];
const KIND_LABELS = { renamed: "Name", moved: "Branch", status: "Status" } as const;
const plural = (count: number, word: string, many = `${word}s`) => `${count.toLocaleString()} ${count === 1 ? word : many}`;

function Line({ tone, icon, title, children, aside }: { tone: "ok" | "change" | "held" | "info"; icon: ReactNode; title: ReactNode; children?: ReactNode; aside?: ReactNode }) {
  const toneClass = { ok: "bg-emerald-50 text-emerald-700", change: "bg-blue-50 text-blue-700", held: "bg-amber-50 text-amber-700", info: "bg-slate-100 text-slate-600" }[tone];
  return <div className="flex items-start gap-3 rounded-xl border border-slate-200 p-3">
    <span aria-hidden="true" className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${toneClass}`}>{icon}</span>
    <div className="min-w-0 flex-1"><p className="text-sm font-bold text-slate-900">{title}</p>{children && <div className="mt-0.5 text-sm text-slate-600">{children}</div>}</div>
    {aside}
  </div>;
}

/**
 * Super admins upload the master list of members: the one source of member codes, names, branches
 * and status. Once a branch has one, its delinquent / past due uploads are checked against it.
 * Three steps like the loan import: choose the file (checked at once, nothing saved), review, done.
 */
export function MasterListDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (message: string) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [step, setStep] = useState<Step>("choose");
  const [rows, setRows] = useState<MasterListRow[]>([]);
  const [result, setResult] = useState<MasterListResult | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const [showFormat, setShowFormat] = useState(false);
  const [open, setOpen] = useState<"" | "changes" | "errors" | "missing">("");

  function reset() {
    setStep("choose");
    setRows([]);
    setResult(null);
    setError("");
    setOpen("");
  }

  /** Reads the chosen file and asks the server what saving it would change. Nothing is saved. */
  async function pickFile(next: File | null) {
    if (!next) return;
    setFile(next);
    reset();
    setPending(true);
    try {
      const { grid, headerRow } = await readSpreadsheet(next);
      const mapped = readMasterListGrid(grid, headerRow);
      if (!mapped.length) {
        setError("This file has no member rows. Use the template's columns (CIF Key, Member Name, Branch, Status) or the savings export's (Br, CIF Key, AccountName).");
        return;
      }
      setRows(mapped);
      const preview = await apiRequest<MasterListResult>("/master-list", "POST", { rows: mapped, preview: true, fileName: next.name });
      setResult(preview);
      // Short lists of changes are shown straight away.
      if (preview.changes.length > 0 && preview.changes.length <= 8) setOpen("changes");
      setStep("review");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to read this file.");
    } finally {
      setPending(false);
    }
  }

  async function confirm() {
    setPending(true);
    setError("");
    try {
      const saved = await apiRequest<MasterListResult>("/master-list", "POST", { rows, preview: false, fileName: file?.name ?? "" });
      setResult(saved);
      setStep("done");
      onSaved(`Master list saved: ${saved.valid} member(s) listed, ${saved.inserted} new${saved.errorCount ? `, ${saved.errorCount} row(s) with errors left out` : ""}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to save the master list.");
    } finally {
      setPending(false);
    }
  }

  async function downloadTemplate() {
    const XLSX = await loadXlsx();
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([MASTER_LIST_TEMPLATE.map(([header]) => header)]), "Members");
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["Column", "What to enter", "Example"], ...MASTER_LIST_TEMPLATE]), "Instructions");
    XLSX.writeFile(workbook, "master-list-template.xlsx");
  }

  async function downloadErrors() {
    if (!result) return;
    const XLSX = await loadXlsx();
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(result.errors.map(item => ({
      Row: item.row, "CIF Key": item.cifKey, "Member Name": item.memberName, Problem: item.reason
    }))), "Rows with Errors");
    XLSX.writeFile(workbook, `master-list-errors-${(file?.name ?? "members").replace(/\.[^.]+$/, "")}.xlsx`);
  }

  const stepIndex = STEPS.findIndex(([value]) => value === step);
  const changed = result ? result.renamed + result.moved + result.statusChanged : 0;
  const missing = result?.notInList.reduce((sum, item) => sum + item.count, 0) ?? 0;
  const done = step === "done";
  const toggle = (key: typeof open) => setOpen(current => (current === key ? "" : key));
  const seeButton = (key: typeof open, label: string) => <button type="button" className="btn-muted h-9 shrink-0 px-3 text-sm" aria-expanded={open === key}
    onClick={() => toggle(key)}>{open === key ? "Hide" : label}</button>;
  const list = (label: string, children: ReactNode) => <ul aria-label={label} className="mt-2 grid max-h-56 gap-1.5 overflow-y-auto border-t border-slate-100 pt-2 text-xs text-slate-700">{children}</ul>;

  return createPortal(
    <ModalShell labelledBy="master-list-title" onClose={onClose} busy={pending}>
      <div className="modal-card flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden p-0">
        <header className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 pb-3 pt-5">
          <div className="min-w-0">
            <h3 id="master-list-title" className="text-xl font-bold text-slate-900">{done ? "Master list saved" : "Upload master list of members"}</h3>
            <p className="mt-0.5 truncate text-sm text-slate-500">
              {file && step !== "choose" ? file.name : "Sets which members exist, their names, branches and status"}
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
            <label
              className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed px-4 py-10 text-center transition ${
                dragging ? "border-brand-600 bg-brand-50" : "border-brand-200 bg-slate-50 hover:border-brand-400"} ${pending ? "pointer-events-none opacity-70" : ""}`}
              onDragOver={event => { event.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={event => { event.preventDefault(); setDragging(false); void pickFile(event.dataTransfer.files?.[0] ?? null); }}
            >
              <span aria-hidden="true" className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-100 text-brand-700"><Upload size={24} /></span>
              <span className="text-base font-extrabold text-slate-900">{pending ? `Checking ${file?.name ?? "the file"}…` : "Drop the Excel or CSV file here"}</span>
              <span className="text-sm text-slate-500">or <span className="font-bold text-brand-700 underline">choose a file</span> · checking starts right away, nothing is saved yet</span>
              <input type="file" accept=".csv,.xls,.xlsx" className="sr-only" disabled={pending} aria-label="Master list spreadsheet"
                onChange={event => { void pickFile(event.target.files?.[0] ?? null); event.target.value = ""; }} />
            </label>
            <p className="flex gap-2 text-xs text-slate-500">
              <Info size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
              Loan uploads for a branch are checked against its master list; rows that don't match are held in Upload Issues.
            </p>
          </>}

          {step !== "choose" && result && <>
            <div>
              <p className="text-2xl font-bold tracking-tight text-slate-900">{plural(result.valid, "member")} {done ? "saved" : "will be saved"}</p>
              <p className="mt-0.5 text-sm text-slate-600">
                {result.valid === result.rowsInFile ? "Every row in the file." : `${result.valid.toLocaleString()} of ${plural(result.rowsInFile, "row")} in the file.`}
                {result.duplicatesMerged ? ` ${plural(result.duplicatesMerged, "extra row")} for members listed more than once ${result.duplicatesMerged === 1 ? "was" : "were"} counted once.` : ""}
                {done ? "" : " Nothing is saved until you press Save."}
              </p>
            </div>

            <Line tone="ok" icon={<Check size={17} aria-hidden="true" />}
              title={`${result.inserted.toLocaleString()} new · ${result.unchanged.toLocaleString()} unchanged`} />

            {changed > 0 && <Line tone="change" icon={<Pencil size={16} aria-hidden="true" />}
              title={`${plural(changed, "change")} to existing members`} aside={seeButton("changes", "See changes")}>
              {[result.renamed && plural(result.renamed, "name"), result.moved && plural(result.moved, "branch", "branches"), result.statusChanged && plural(result.statusChanged, "status", "statuses")]
                .filter(Boolean).join(", ")}
              {open === "changes" && list("Changes", result.changes.map((change, index) => <li key={`${change.row}-${change.kind}-${index}`}>
                <b className="text-slate-900">Row {change.row} · {change.cifKey}</b> — {KIND_LABELS[change.kind]}: {change.from || "(blank)"} → {change.to}
              </li>))}
            </Line>}

            {result.errorCount > 0 && <Line tone="held" icon={<AlertTriangle size={17} aria-hidden="true" />}
              title={`${plural(result.errorCount, "row")} with errors, ${done ? "left out" : "will be left out"}`}
              aside={<span className="flex shrink-0 gap-1.5">{seeButton("errors", "See rows")}
                <button type="button" className="btn-muted h-9 w-9 p-0" aria-label="Download rows with errors" title="Download rows with errors"
                  onClick={() => void downloadErrors()}><Download size={15} aria-hidden="true" /></button></span>}>
              Fix them in the file and upload it again.
              {open === "errors" && list("Rows with errors", <>
                {result.errors.slice(0, 100).map(item => <li key={item.row}><b className="text-slate-900">Row {item.row}{item.cifKey ? ` · ${item.cifKey}` : ""}</b> — {item.reason}</li>)}
                {result.errorCount > 100 && <li className="text-slate-500">and {result.errorCount - 100} more in the download</li>}
              </>)}
            </Line>}

            {missing > 0 && <Line tone="info" icon={<Users size={16} aria-hidden="true" />}
              title={`${plural(missing, "member")} in the system ${missing === 1 ? "isn't" : "aren't"} in this list`} aside={seeButton("missing", "See which")}>
              They are not changed. Their loans are held in Upload Issues until they are added to the master list.
              {open === "missing" && list("Members not in this list", result.notInList.map(item => <li key={item.branchId}>
                <b className="text-slate-900">{item.branch}: {item.count}</b> — {item.examples.slice(0, 5).join(", ")}{item.count > 5 ? ", …" : ""}
              </li>))}
            </Line>}

            {!done && result.valid === 0 && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              No row can be saved. Fix the rows with errors and upload the file again.
            </p>}
          </>}

          {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          {pending && <div className="import-progress-track" role="progressbar" aria-label="Master list upload in progress" aria-valuetext="Working on the master list">
            <div className="import-progress-bar" />
          </div>}

          {step === "choose" && showFormat && <div className="grid gap-2 rounded-xl bg-slate-50 p-3 text-xs text-slate-600">
            <p>Columns: CIF Key, Member Name, Branch (code or name), Status (active, inactive, resigned or deceased; blank means active), Last Activity (optional date).</p>
            <p>The savings account export can be uploaded as it is: Br, CIF Key, AccountName and LastMoveDate are read, and the other columns are ignored. Br 001 means the branch whose code ends in 001. A member with several accounts is counted once.</p>
            <button type="button" className="btn-muted h-9 w-fit gap-1.5 px-3 text-sm" onClick={() => void downloadTemplate()} disabled={pending}>
              <Download size={15} aria-hidden="true" />Download Template
            </button>
          </div>}
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
          {step === "choose" && <button type="button" className="inline-flex items-center gap-1.5 text-sm font-bold text-brand-700" aria-expanded={showFormat}
            onClick={() => setShowFormat(value => !value)}><Info size={14} aria-hidden="true" />File format and template</button>}
          {step === "review" && <button type="button" className="text-sm font-bold text-brand-700" disabled={pending}
            onClick={() => { setFile(null); reset(); }}>Change file</button>}
          {done && <span />}
          <div className="ml-auto flex gap-2">
            {!done && <button type="button" className="btn-muted" onClick={onClose} disabled={pending}>Cancel</button>}
            {step === "review" && result && <button type="button" className="btn-primary" disabled={pending || result.valid === 0} onClick={() => void confirm()}>
              {pending ? "Saving..." : `Save ${plural(result.valid, "member")}`}
            </button>}
            {done && <button type="button" className="btn-primary" onClick={onClose}>Done</button>}
          </div>
        </footer>
      </div>
    </ModalShell>,
    document.body
  );
}
