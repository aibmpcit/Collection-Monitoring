import { Download, Upload } from "lucide-react";
import { useState } from "react";
import { createPortal } from "react-dom";
import { ModalShell } from "../../components/ModalShell";
import { apiRequest } from "../../services/api";
import { gridToRecords, loadXlsx, readSpreadsheet } from "../../services/spreadsheet";

export interface MasterListRow {
  row: number;
  cifKey: string;
  memberName: string;
  branch: string;
  status: string;
}

export interface MasterListResult {
  preview: boolean;
  rowsInFile: number;
  valid: number;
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
  ["Status", "active, inactive, resigned or deceased (blank = active)", "active"]
];

const headerKey = (value: string) => value.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
const COLUMNS: Record<keyof Omit<MasterListRow, "row">, string[]> = {
  cifKey: ["cifkey", "cif", "membercode", "cifno"],
  memberName: ["membername", "name", "fullname"],
  branch: ["branch", "branchcode", "branchname"],
  status: ["status", "memberstatus"]
};

/** Reads master list rows from spreadsheet records (header -> cell), keeping the spreadsheet row number. */
export function mapMasterListRows(records: Record<string, unknown>[]): MasterListRow[] {
  return records.map((record, index) => {
    const cells = new Map(Object.entries(record).map(([header, value]) => [headerKey(header), String(value ?? "").trim()]));
    const read = (field: keyof typeof COLUMNS) => COLUMNS[field].map(key => cells.get(key)).find(value => value) ?? "";
    return {
      row: Number(record.__row) > 0 ? Number(record.__row) : index + 2,
      cifKey: read("cifKey"), memberName: read("memberName"), branch: read("branch"), status: read("status")
    };
  }).filter(row => row.cifKey || row.memberName || row.branch);
}

type Step = "choose" | "review" | "done";
const KIND_LABELS = { renamed: "Name", moved: "Branch", status: "Status" } as const;

/**
 * Super admins upload the master list of members: the one source of member codes, names, branches
 * and status. Once a branch has one, its delinquent / past due uploads are checked against it.
 * The file is checked first and nothing is saved until confirmed.
 */
export function MasterListDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (message: string) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [inputKey, setInputKey] = useState(0);
  const [step, setStep] = useState<Step>("choose");
  const [rows, setRows] = useState<MasterListRow[]>([]);
  const [result, setResult] = useState<MasterListResult | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  function reset() {
    setStep("choose");
    setRows([]);
    setResult(null);
    setError("");
  }

  async function checkFile() {
    if (!file) return;
    setPending(true);
    setError("");
    try {
      const { grid, headerRow } = await readSpreadsheet(file);
      const mapped = mapMasterListRows(gridToRecords(grid, headerRow));
      if (!mapped.length) {
        setError("This file has no member rows. Use the template's columns: CIF Key, Member Name, Branch, Status.");
        return;
      }
      setRows(mapped);
      setResult(await apiRequest<MasterListResult>("/master-list", "POST", { rows: mapped, preview: true, fileName: file.name }));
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

  const counts: Array<[string, number]> = result ? [
    ["New members", result.inserted], ["Name changes", result.renamed], ["Branch changes", result.moved],
    ["Status changes", result.statusChanged], ["Unchanged", result.unchanged], ["Rows with errors", result.errorCount]
  ] : [];

  return createPortal(
    <ModalShell labelledBy="master-list-title" onClose={onClose} busy={pending}>
      <div className="modal-card max-w-2xl">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h3 id="master-list-title" className="text-lg font-semibold">Upload Master List of Members</h3>
          <button type="button" className="btn-muted" onClick={onClose} disabled={pending}>Close</button>
        </div>

        <div className="surface-soft grid gap-3 border-dashed border-black/20 p-3" aria-busy={pending}>
          {step === "choose" && <>
            <Upload size={16} className="text-black/60" />
            <p className="text-sm text-black/70">
              The master list decides which members exist, their names, branches and status. Once a branch has one, every delinquent
              and past due upload for it is checked against it, and rows that don't match are held in Upload issues.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <input key={inputKey} type="file" accept=".csv,.xls,.xlsx" className="text-sm" disabled={pending} aria-label="Master list spreadsheet"
                onChange={event => { setFile(event.target.files?.[0] ?? null); reset(); }} />
              <button type="button" className="btn-primary" onClick={() => void checkFile()} disabled={pending || !file}>
                {pending ? "Checking..." : "Check File"}
              </button>
            </div>
            <p className="text-xs text-black/70">{file ? `Selected file: ${file.name}` : "Nothing is saved until you confirm."}</p>
          </>}

          {step !== "choose" && result && <div className="grid gap-3 text-sm">
            <p className="font-semibold text-slate-900">{step === "done" ? "Saved" : "Ready to save"} {file?.name}: {result.valid} of {result.rowsInFile} row(s)</p>
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {counts.map(([label, value]) => (
                <div key={label} className={`rounded-xl border px-3 py-2 ${label === "Rows with errors" && value > 0 ? "border-red-200 bg-red-50 text-red-700" : "border-slate-200 bg-white text-slate-800"}`}>
                  <dt className="text-xs font-semibold">{label}</dt>
                  <dd className="text-xl font-bold tabular-nums">{value}</dd>
                </div>
              ))}
            </dl>

            {result.changes.length > 0 && <details className="rounded-xl border border-slate-200 bg-white" open={result.changes.length <= 8}>
              <summary className="cursor-pointer px-3 py-2 font-semibold text-slate-800">Changes to existing members ({result.renamed + result.moved + result.statusChanged})</summary>
              <ul className="max-h-56 divide-y divide-slate-100 overflow-y-auto border-t border-slate-100 text-xs">
                {result.changes.map((change, index) => <li key={`${change.row}-${change.kind}-${index}`} className="px-3 py-2 text-slate-700">
                  <span className="font-semibold text-slate-900">Row {change.row} · {change.cifKey}</span> — {KIND_LABELS[change.kind]}: {change.from || "(blank)"} → {change.to}
                </li>)}
              </ul>
            </details>}

            {result.notInList.length > 0 && <div className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700">
              <p className="font-semibold text-slate-900">Members in the system that are not in this list</p>
              <ul className="mt-1 grid gap-1">
                {result.notInList.map(item => <li key={item.branchId}>
                  {item.branch}: {item.count} (e.g. {item.examples.slice(0, 5).join(", ")}{item.count > 5 ? ", …" : ""})
                </li>)}
              </ul>
              <p className="mt-1 text-slate-600">They are not changed. Their loans will be held in Upload issues until they are added to the master list.</p>
            </div>}

            {result.errorCount > 0 && <div className="grid gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-red-700">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>{result.errorCount} row(s) have errors and {step === "done" ? "were" : "will be"} left out.</span>
                <button type="button" className="btn-muted h-8 gap-1.5 px-3 text-xs" onClick={() => void downloadErrors()}>
                  <Download size={14} /><span>Download list</span>
                </button>
              </div>
              <ul className="grid gap-1 text-xs">
                {result.errors.slice(0, 5).map(item => <li key={item.row}>Row {item.row}{item.cifKey ? ` (${item.cifKey})` : ""}: {item.reason}</li>)}
                {result.errorCount > 5 && <li>and {result.errorCount - 5} more</li>}
              </ul>
            </div>}

            <div className="flex flex-wrap justify-end gap-2">
              {step === "review" && <>
                <button type="button" className="btn-muted" disabled={pending} onClick={() => { reset(); setFile(null); setInputKey(key => key + 1); }}>Choose another file</button>
                <button type="button" className="btn-primary" disabled={pending || result.valid === 0} onClick={() => void confirm()}>
                  {pending ? "Saving..." : `Save ${result.valid} member(s)`}
                </button>
              </>}
              {step === "done" && <button type="button" className="btn-primary" onClick={onClose}>Done</button>}
            </div>
            {step === "review" && result.valid === 0 && <p className="text-xs text-red-700">No row can be saved. Fix the rows with errors and check the file again.</p>}
          </div>}

          {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          {pending && (
            <div className="import-progress-track" role="progressbar" aria-label="Master list upload in progress" aria-valuetext="Working on the master list">
              <div className="import-progress-bar" />
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-black/10 pt-3">
            <p className="text-xs text-black/70">Columns: CIF Key, Member Name, Branch, Status.</p>
            <button type="button" className="btn-muted h-9 gap-1.5 px-3 text-sm" onClick={() => void downloadTemplate()} disabled={pending}>
              <Download size={15} /><span>Download Template</span>
            </button>
          </div>
        </div>
      </div>
    </ModalShell>,
    document.body
  );
}
