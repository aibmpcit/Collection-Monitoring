import { AlertTriangle, Check, Info, Upload, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ModalShell } from "../../components/ModalShell";
import { apiRequest } from "../../services/api";
import { gridToRecords, readSpreadsheet } from "../../services/spreadsheet";
import type { Branch, BorrowerPayload } from "../../types/models";

interface ImportResult { inserted: number; updated: number; skipped?: number; skippedRows?: Array<{ cifKey: string; reason: string }> }

/** A file row that cannot be imported, with its spreadsheet row number and what is missing. */
interface HeldRow { row: number; label: string; reason: string }

type Step = "choose" | "review" | "done";
const STEPS: Array<[Step, string]> = [["choose", "File"], ["review", "Review"], ["done", "Done"]];
const REQUIRED: Array<[keyof BorrowerPayload, string]> = [["cifKey", "CIF key"], ["memberName", "member name"], ["contactInfo", "contact info"], ["address", "address"]];

const plural = (count: number, word: string) => `${count.toLocaleString()} ${count === 1 ? word : `${word}s`}`;

/** Reads the file into member rows; rows missing a required column are set aside with the reason. */
function readMembers(records: Array<Record<string, unknown>>) {
  const ready: BorrowerPayload[] = [];
  const held: HeldRow[] = [];
  records.forEach((record, index) => {
    const normalized = Object.fromEntries(Object.entries(record).map(([key, value]) => [key.trim().toLowerCase(), String(value ?? "").trim()]));
    const member: BorrowerPayload = {
      cifKey: normalized["cif key"] || normalized["cifkey"] || "",
      memberName: normalized["member name"] || normalized["membername"] || "",
      contactInfo: normalized["contact info"] || normalized["contactinfo"] || "",
      address: normalized["address"] || ""
    };
    const missing = REQUIRED.filter(([key]) => !String(member[key] ?? "").trim()).map(([, label]) => label);
    if (missing.length === 0) ready.push(member);
    // Spreadsheet row: the header is row 1.
    else held.push({ row: Number(record.__row ?? index + 2), label: member.memberName || member.cifKey || "No name or CIF key", reason: `Missing ${missing.join(", ")}` });
  });
  return { ready, held };
}

function Line({ tone, icon, title, children, aside }: { tone: "ok" | "held"; icon: ReactNode; title: ReactNode; children?: ReactNode; aside?: ReactNode }) {
  return <div className="flex items-start gap-3 rounded-xl border border-slate-200 p-3">
    <span aria-hidden="true" className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${tone === "ok" ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}`}>{icon}</span>
    <div className="min-w-0 flex-1"><p className="text-sm font-bold text-slate-900">{title}</p>{children && <div className="mt-0.5 text-sm text-slate-600">{children}</div>}</div>
    {aside}
  </div>;
}

/**
 * Member import in three steps like the loan import: choose the file (read at once, nothing saved),
 * review what will be imported and which rows are missing details, then Done with the result.
 */
export function MemberImportDialog({ isSuperAdmin, branches, importBranchId, setImportBranchId, onClose, onImported }: {
  isSuperAdmin: boolean;
  branches: Branch[];
  importBranchId: number;
  setImportBranchId: (branchId: number) => void;
  onClose: () => void;
  /** Called after saving, with a one-line summary for the page. */
  onImported: (message: string) => void;
}) {
  const [step, setStep] = useState<Step>("choose");
  const [file, setFile] = useState<File | null>(null);
  const [ready, setReady] = useState<BorrowerPayload[]>([]);
  const [held, setHeld] = useState<HeldRow[]>([]);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [showHeld, setShowHeld] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);

  const branch = branches.find(item => item.id === importBranchId);
  const branchName = isSuperAdmin ? (branch?.name ?? "the selected branch") : "your branch";
  const stepIndex = STEPS.findIndex(([value]) => value === step);
  const notSaved = [...held, ...(result?.skippedRows ?? []).map((row, index) => ({ row: index, label: row.cifKey, reason: row.reason }))];

  async function pickFile(next: File | null) {
    if (!next) return;
    if (isSuperAdmin && importBranchId <= 0) { setError("Choose the branch first."); return; }
    setFile(next);
    setPending(true);
    setError("");
    setShowHeld(false);
    try {
      const { grid } = await readSpreadsheet(next);
      const records = gridToRecords(grid);
      const members = readMembers(records);
      if (records.length === 0) throw new Error("This file has no data rows.");
      setReady(members.ready);
      setHeld(members.held);
      setStep("review");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to read this file.");
    } finally {
      setPending(false);
    }
  }

  async function importMembers() {
    setPending(true);
    setError("");
    try {
      const rows = ready.map(member => (isSuperAdmin ? { ...member, branchId: importBranchId } : member));
      const saved = await apiRequest<ImportResult>("/borrowers/bulk", "POST", { rows });
      setResult(saved);
      setStep("done");
      const skipped = (saved.skipped ?? 0) + held.length;
      onImported(`Imported members: ${saved.inserted} new, ${saved.updated} updated${skipped ? `, ${skipped} not imported` : ""}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to import this file.");
    } finally {
      setPending(false);
    }
  }

  const heldList = (rows: HeldRow[]) => <ul aria-label="Rows not imported" className="mt-2 grid max-h-56 gap-1.5 overflow-y-auto border-t border-slate-100 pt-2 text-xs">
    {rows.slice(0, 100).map((item, index) => <li key={`${item.row}-${index}`} className="grid grid-cols-[4rem_minmax(0,1fr)_minmax(0,1.4fr)] gap-2">
      <span className="text-slate-500">{item.row > 0 ? `Row ${item.row}` : "—"}</span><b className="truncate text-slate-900">{item.label}</b><span className="text-slate-700">{item.reason}</span>
    </li>)}
    {rows.length > 100 && <li className="text-slate-500">and {rows.length - 100} more</li>}
  </ul>;

  return createPortal(
    <ModalShell labelledBy="member-import-title" onClose={onClose} busy={pending}>
      <div className="modal-card flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden p-0">
        <header className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 pb-3 pt-5">
          <div className="min-w-0">
            <h3 id="member-import-title" className="text-xl font-bold text-slate-900">{step === "done" ? "Members imported" : "Import members"}</h3>
            <p className="mt-0.5 truncate text-sm text-slate-500">{file && step !== "choose" ? `${file.name} into ${branchName}` : "Member records with CIF key, name, contact info and address"}</p>
            <ol aria-label="Steps" className="mt-2.5 flex flex-wrap items-center gap-2 text-xs font-bold">
              {STEPS.map(([value, label], index) => <li key={value} aria-current={value === step ? "step" : undefined}
                className={`flex items-center gap-1.5 ${index <= stepIndex ? "text-slate-900" : "text-slate-400"}`}>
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
            {isSuperAdmin && <label className="flex flex-wrap items-center gap-2 text-sm font-bold text-slate-800">Branch
              <select className="field h-10 w-56 font-normal" value={importBranchId} disabled={pending} aria-label="Select branch for member import"
                onChange={event => { setImportBranchId(Number(event.target.value)); setError(""); }}>
                <option value={0}>Choose a branch</option>
                {branches.map(item => <option key={item.id} value={item.id}>{item.code} - {item.name}</option>)}
              </select>
            </label>}
            <label
              className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed px-4 py-10 text-center transition ${
                dragging ? "border-brand-600 bg-brand-50" : "border-brand-200 bg-slate-50 hover:border-brand-400"} ${pending ? "pointer-events-none opacity-70" : ""}`}
              onDragOver={event => { event.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={event => { event.preventDefault(); setDragging(false); void pickFile(event.dataTransfer.files?.[0] ?? null); }}
            >
              <span aria-hidden="true" className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-100 text-brand-700"><Upload size={24} /></span>
              <span className="text-base font-extrabold text-slate-900">{pending ? `Reading ${file?.name ?? "the file"}…` : "Drop the Excel or CSV file here"}</span>
              <span className="text-sm text-slate-500">or <span className="font-bold text-brand-700 underline">choose a file</span> · nothing is saved until you press Import</span>
              <input type="file" accept=".csv,.xls,.xlsx" className="sr-only" disabled={pending} aria-label="Member spreadsheet"
                onChange={event => { void pickFile(event.target.files?.[0] ?? null); event.target.value = ""; }} />
            </label>
            <p className="flex gap-2 text-xs text-slate-500"><Info size={14} className="mt-0.5 shrink-0" aria-hidden="true" />Columns: CIF Key, Member Name, Contact Info, Address. Members already in the list are updated by CIF key.</p>
          </>}

          {step === "review" && <>
            <div>
              <p className="text-2xl font-bold tracking-tight text-slate-900">{plural(ready.length, "member")} will be imported</p>
              <p className="mt-0.5 text-sm text-slate-600">New members are added and existing ones (same CIF key) are updated. Nothing is saved until you press Import.</p>
            </div>
            <Line tone="ok" icon={<Check size={17} aria-hidden="true" />} title={`${plural(ready.length, "row")} with every detail`}>Into {branchName}.</Line>
            {held.length > 0 && <Line tone="held" icon={<AlertTriangle size={17} aria-hidden="true" />}
              title={`${plural(held.length, "row")} missing details, not imported`}
              aside={<button type="button" className="btn-muted h-9 shrink-0 px-3 text-sm" aria-expanded={showHeld} onClick={() => setShowHeld(open => !open)}>{showHeld ? "Hide rows" : "See rows"}</button>}>
              Fill in the missing details in the file and import it again.
              {showHeld && heldList(held)}
            </Line>}
          </>}

          {step === "done" && result && <>
            <div className="flex items-center gap-3">
              <span aria-hidden="true" className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-700"><Check size={26} strokeWidth={3} /></span>
              <div>
                <p className="text-2xl font-bold tracking-tight text-slate-900">{plural(result.inserted + result.updated, "member")} imported</p>
                <p className="mt-0.5 text-sm text-slate-600">{result.inserted.toLocaleString()} new · {result.updated.toLocaleString()} updated</p>
              </div>
            </div>
            {notSaved.length > 0 && <Line tone="held" icon={<AlertTriangle size={17} aria-hidden="true" />}
              title={`${plural(notSaved.length, "row")} not imported`}
              aside={<button type="button" className="btn-muted h-9 shrink-0 px-3 text-sm" aria-expanded={showHeld} onClick={() => setShowHeld(open => !open)}>{showHeld ? "Hide rows" : "See rows"}</button>}>
              Fix them in the file and import it again; rows already imported are only updated.
              {showHeld && heldList(notSaved)}
            </Line>}
          </>}

          {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          {pending && <div className="import-progress-track" role="progressbar" aria-label="Member import in progress" aria-valuetext="Working on the member file"><div className="import-progress-bar" /></div>}
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
          {step === "review" ? <button type="button" className="text-sm font-bold text-brand-700" disabled={pending}
            onClick={() => { setFile(null); setStep("choose"); setReady([]); setHeld([]); }}>Change file</button> : <span />}
          <div className="ml-auto flex gap-2">
            {step !== "done" && <button type="button" className="btn-muted" onClick={onClose} disabled={pending}>Cancel</button>}
            {step === "review" && <button type="button" className="btn-primary" disabled={pending || ready.length === 0} onClick={() => void importMembers()}>
              {pending ? "Importing..." : `Import ${plural(ready.length, "member")}`}
            </button>}
            {step === "done" && <button type="button" className="btn-primary" onClick={onClose}>Done</button>}
          </div>
        </footer>
      </div>
    </ModalShell>,
    document.body
  );
}
