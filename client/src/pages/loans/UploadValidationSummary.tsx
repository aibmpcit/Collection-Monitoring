import type { UploadIssueLevel, UploadValidationSummary as Summary } from "./types";

const ROWS_SHOWN = 50;

export const LEVEL_LABELS: Record<UploadIssueLevel, string> = { error: "Error", conflict: "Conflict", warning: "Warning" };
// Text label plus colour, so the level never depends on colour alone.
export const LEVEL_BADGE: Record<UploadIssueLevel, string> = {
  error: "border-red-200 bg-red-50 text-red-700",
  conflict: "border-amber-200 bg-amber-50 text-amber-800",
  warning: "border-slate-200 bg-slate-50 text-slate-700"
};

export function LevelBadge({ level }: { level: UploadIssueLevel }) {
  return <span className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-xs font-semibold ${LEVEL_BADGE[level]}`}>{LEVEL_LABELS[level]}</span>;
}

/**
 * What the upload checks found, shown before the import is confirmed: rows ready to import, rows
 * held for errors or conflicts with the master list, and rows imported with a warning.
 */
export function UploadValidationSummary({ validation, done }: { validation: Summary; done: boolean }) {
  const held = validation.errors + validation.conflicts;
  const flagged = validation.rows.filter(row => row.level);
  const stats: Array<[label: string, value: number, tone: string]> = [
    ["Ready to import", validation.ready, "border-emerald-200 bg-emerald-50 text-emerald-800"],
    ["Conflicts", validation.conflicts, LEVEL_BADGE.conflict],
    ["Errors", validation.errors, LEVEL_BADGE.error],
    ["Warnings", validation.warnings, LEVEL_BADGE.warning]
  ];

  return (
    <section className="grid gap-2" aria-label="Data validation">
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {stats.map(([label, value, tone]) => (
          <div key={label} className={`rounded-xl border px-3 py-2 ${tone}`}>
            <dt className="text-xs font-semibold">{label}</dt>
            <dd className="text-xl font-bold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {validation.fileIssues.map(issue => (
        <p key={issue.code} className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700">{issue.message}</p>
      ))}
      {held > 0 && (
        <p className="text-xs text-slate-700">
          Rows with errors or conflicts {done ? "were not imported. They are" : "are not imported. After you confirm, they are"} listed
          in the <strong>Upload issues</strong> tab, where you can fix the master list and retry them.
        </p>
      )}
      {flagged.length > 0 && (
        <details className="rounded-xl border border-slate-200 bg-white" open={flagged.length <= 10}>
          <summary className="cursor-pointer px-3 py-2 text-sm font-semibold text-slate-800">Rows to check ({flagged.length})</summary>
          <ul className="max-h-64 divide-y divide-slate-100 overflow-y-auto border-t border-slate-100">
            {flagged.slice(0, ROWS_SHOWN).map(row => (
              <li key={`${row.row}-${row.loanAccountNo}`} className="grid gap-1 px-3 py-2">
                <span className="flex flex-wrap items-center gap-2">
                  <LevelBadge level={row.level!} />
                  <span className="text-xs font-semibold text-slate-900">Row {row.row}</span>
                  <span className="min-w-0 truncate text-xs text-slate-600">
                    {[row.loanAccountNo, row.cifKey, row.memberName].filter(Boolean).join(" · ") || "No account or member"}
                  </span>
                </span>
                <ul className="list-disc pl-5 text-xs text-slate-700">
                  {row.issues.map((issue, index) => <li key={`${issue.code}-${index}`}>{issue.message}</li>)}
                </ul>
              </li>
            ))}
          </ul>
          {flagged.length > ROWS_SHOWN && (
            <p className="border-t border-slate-100 px-3 py-2 text-xs text-slate-600">
              Showing the first {ROWS_SHOWN} of {flagged.length}. Download the list to see them all.
            </p>
          )}
        </details>
      )}
    </section>
  );
}
