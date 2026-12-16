import { useEscapeToClose } from "../hooks/useEscapeToClose";
import { ArrowUpDown, Check, ChevronDown, SlidersHorizontal, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";

export interface FilterField {
  key: string;
  label: string;
  /** Text of the empty choice, e.g. "All loan types". */
  allLabel: string;
  options: ReadonlyArray<readonly [string, string]>;
  /** Defaults to "Filter by <label>". */
  ariaLabel?: string;
  /** Sorting changes the order, not what's shown: it gets its own Sort menu and isn't counted as a filter. */
  isSort?: boolean;
  /**
   * A date filter: quick ranges as chips and "Pick dates" (which shows From/To dates).
   * Its choice is sent as dateFrom/dateTo (see applyFilters).
   */
  isDate?: boolean;
  /** Chips or a dropdown. By default, lists of up to 6 choices are chips and longer ones a dropdown. */
  display?: "chips" | "select";
}

export type FilterValues = Record<string, string>;

const CUSTOM = "custom";
const CHIP_LIMIT = 6;

const usesChips = (field: FilterField) =>
  field.isDate || field.display === "chips" || (field.display !== "select" && field.options.length <= CHIP_LIMIT);

/** What choosing nothing for a field sends: a date also drops its From/To. */
function clearedValue(field: FilterField): FilterValues {
  return field.isDate ? { [field.key]: "", dateFrom: "", dateTo: "" } : { [field.key]: "" };
}

function clearedValues(fields: FilterField[]): FilterValues {
  return Object.assign({}, ...fields.filter(field => !field.isSort).map(clearedValue));
}

/** Quick date chips: today, 7 and 30 days, this month and this year (plus an older month kept from a link). */
export function dateChipOptions(value = "", today = new Date()): Array<readonly [string, string]> {
  const thisMonth = `${today.getFullYear()}-${pad(today.getMonth() + 1)}`;
  const options: Array<readonly [string, string]> = [["today", "Today"], ["7d", "7 days"], ["30d", "30 days"], [thisMonth, "This month"], ["year", "This year"]];
  const month = /^(\d{4})-(\d{2})$/.exec(value);
  if (month && value !== thisMonth) {
    options.push([value, new Date(Number(month[1]), Number(month[2]) - 1, 1).toLocaleDateString("en-US", { month: "long", year: "numeric" })]);
  }
  return options;
}

/** Words for one filter that is on, as shown on its chip under the search box. */
export function filterChipLabel(field: FilterField, values: FilterValues): string {
  const value = values[field.key] ?? "";
  if (field.isDate) {
    const words = value === CUSTOM ? describeDate(values, field.key) : dateChipOptions(value).find(([key]) => key === value)?.[1] ?? describeDate(values, field.key);
    return field.label === "Date" ? words : `${field.label}: ${words}`;
  }
  return field.options.find(([key]) => key === value)?.[1] ?? value;
}

/** Filters button (and a Sort menu, when a field sorts). Filters open in a side panel on desktop and a bottom sheet on phones, and apply as they change. */
export function FilterButton({ fields, values, onChange, resultLabel }: {
  fields: FilterField[];
  values: FilterValues;
  onChange: (change: FilterValues) => void;
  /** What the list holds now, e.g. "38 loans": the panel's button says "Show 38 loans". */
  resultLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const filterFields = fields.filter(field => !field.isSort);
  const sortField = fields.find(field => field.isSort);
  const active = filterFields.filter(field => values[field.key]).length;
  const titleId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    if (dialog) {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    }
    const button = buttonRef.current;
    return () => {
      if (dialog?.open && typeof dialog.close === "function") dialog.close();
      else dialog?.removeAttribute("open");
      button?.focus();
    };
  }, [open]);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`btn-muted relative h-10 shrink-0 gap-1.5 px-3 ${active ? "border-brand-600 text-brand-700" : ""}`}
        aria-label={active ? `Filters (${active} active)` : "Filters"}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <SlidersHorizontal size={16} aria-hidden="true" />
        <span className="hidden sm:inline">Filters</span>
        {active > 0 && (
          <span aria-hidden="true" className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-brand-600 px-1 text-[11px] font-bold text-white">{active}</span>
        )}
      </button>
      {sortField && <SortMenu field={sortField} value={values[sortField.key] ?? ""} onChange={value => onChange({ [sortField.key]: value })} />}
      {open && typeof document !== "undefined" && createPortal(
        <dialog
          ref={dialogRef}
          aria-labelledby={titleId}
          className="filter-panel"
          onCancel={event => { event.preventDefault(); setOpen(false); }}
          // A click on the dimmed backdrop lands on the dialog itself; the panel's content covers the rest.
          onMouseDown={event => { if (event.target === event.currentTarget) setOpen(false); }}
        >
          <div className="flex h-full max-h-[inherit] flex-col">
            <span aria-hidden="true" className="mx-auto mt-2.5 h-1 w-10 shrink-0 rounded-full bg-slate-300 sm:hidden" />
            <div className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-200 px-5 pb-3 pt-3 sm:pt-5">
              <div className="min-w-0">
                <h2 id={titleId} className="text-xl font-semibold text-slate-900">Filters</h2>
                <p className="mt-0.5 text-sm text-slate-600">Changes show in the list right away.</p>
              </div>
              <button type="button" className="btn-muted h-10 w-10 shrink-0 p-0" aria-label="Close filters" onClick={() => setOpen(false)}>
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <div className="grid min-h-0 flex-1 content-start gap-5 overflow-y-auto overscroll-contain px-5 py-4">
              {filterFields.map(field => (
                <div key={field.key} className="grid gap-2">
                  {usesChips(field)
                    ? <ChipGroup field={field} values={values} onChange={onChange} />
                    : <label className="grid gap-2 text-sm font-bold text-slate-900">
                        {field.label}
                        <select className="field font-semibold" value={values[field.key] ?? ""} onChange={event => onChange({ [field.key]: event.target.value })}
                          aria-label={field.ariaLabel ?? `Filter by ${field.label.toLowerCase()}`}>
                          <option value="">{field.allLabel}</option>
                          {field.options.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                        </select>
                      </label>}
                  {field.isDate && values[field.key] === CUSTOM && (
                    <div className="grid grid-cols-2 gap-2">
                      <label className="grid gap-1 text-xs font-bold text-slate-600">
                        From
                        <input type="date" className="field" value={values.dateFrom ?? ""} max={values.dateTo || undefined}
                          onChange={event => onChange({ dateFrom: event.target.value })} aria-label={`${field.label} from`} />
                      </label>
                      <label className="grid gap-1 text-xs font-bold text-slate-600">
                        To
                        <input type="date" className="field" value={values.dateTo ?? ""} min={values.dateFrom || undefined}
                          onChange={event => onChange({ dateTo: event.target.value })} aria-label={`${field.label} to`} />
                      </label>
                    </div>
                  )}
                </div>
              ))}
            </div>
            <div className="flex shrink-0 items-center justify-between gap-3 border-t border-slate-200 px-5 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))]">
              <button type="button" className="h-11 rounded-lg px-2 text-sm font-bold text-brand-700 hover:bg-brand-50 disabled:text-slate-400 disabled:hover:bg-transparent"
                disabled={active === 0} onClick={() => onChange(clearedValues(fields))}>
                Clear all
              </button>
              <button type="button" className="btn-primary h-11 px-5" onClick={() => setOpen(false)}>
                {resultLabel ? `Show ${resultLabel}` : "Show results"}
              </button>
            </div>
          </div>
        </dialog>,
        document.body
      )}
    </>
  );
}

/** One choice per field, as chips: tapping the chosen one again clears it (a date has an "Any date" chip instead). */
function ChipGroup({ field, values, onChange }: { field: FilterField; values: FilterValues; onChange: (change: FilterValues) => void }) {
  const value = values[field.key] ?? "";
  const options: Array<readonly [string, string]> = field.isDate
    ? [["", field.allLabel], ...dateChipOptions(value), [CUSTOM, "Pick dates"]]
    : [...field.options];
  function choose(next: string) {
    if (field.isDate) onChange(next === CUSTOM ? { [field.key]: CUSTOM } : { [field.key]: next, dateFrom: "", dateTo: "" });
    else onChange({ [field.key]: next === value ? "" : next });
  }
  return (
    <fieldset className="min-w-0">
      <legend className="mb-2 text-sm font-bold text-slate-900">{field.label}</legend>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label={field.ariaLabel ?? `Filter by ${field.label.toLowerCase()}`}>
        {options.map(([key, label]) => {
          const on = value === key;
          return (
            <button key={key || "all"} type="button" aria-pressed={on} onClick={() => choose(key)}
              className={`inline-flex min-h-9 items-center gap-1 rounded-full border px-3 text-sm font-bold transition ${
                on ? "border-brand-600 bg-brand-100 text-brand-700 ring-1 ring-brand-600" : "border-slate-300 bg-white text-slate-700 hover:border-brand-300"
              }`}>
              {on && <Check size={14} strokeWidth={2.5} aria-hidden="true" />}
              {label}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

/** "Sort: Member name" button with a small menu of orders. */
function SortMenu({ field, value, onChange }: { field: FilterField; value: string; onChange: (value: string) => void }) {
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const choices: Array<readonly [string, string]> = [["", field.allLabel], ...field.options];
  const current = choices.find(([key]) => key === value)?.[1] ?? field.allLabel;

  function close() {
    setOpen(false);
    buttonRef.current?.focus();
  }
  useEscapeToClose(open, close);
  useEffect(() => {
    if (!open) return;
    const items = menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]');
    (Array.from(items ?? []).find(item => item.getAttribute("aria-checked") === "true") ?? items?.[0])?.focus();
  }, [open]);
  function handleKeys(event: React.KeyboardEvent<HTMLDivElement>) {
    if (!["ArrowDown", "ArrowUp", "Home", "End", "Tab"].includes(event.key)) return;
    if (event.key === "Tab") { setOpen(false); return; }
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitemradio"]'));
    event.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
      : (at + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  }

  return (
    <div className="relative shrink-0">
      <button ref={buttonRef} type="button" className="btn-muted h-10 gap-1.5 px-3" aria-haspopup="menu" aria-expanded={open}
        aria-controls={open ? menuId : undefined} aria-label={`Sort by: ${current}`} onClick={() => setOpen(state => !state)}>
        <ArrowUpDown size={16} aria-hidden="true" />
        <span className="hidden font-semibold text-slate-500 xl:inline">Sort:</span>
        <span className="hidden sm:inline">{current}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      {open && <>
        <div className="fixed inset-0 z-20" aria-hidden="true" onClick={() => setOpen(false)} />
        <div ref={menuRef} id={menuId} role="menu" aria-label="Sort by" onKeyDown={handleKeys}
          className="absolute right-0 top-12 z-30 grid w-60 gap-0.5 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl">
          {choices.map(([key, label]) => {
            const on = key === value;
            return (
              <button key={key || "default"} type="button" role="menuitemradio" aria-checked={on}
                className={`flex h-10 items-center justify-between gap-2 rounded-lg px-2.5 text-left text-sm ${on ? "bg-brand-100 font-bold text-brand-700" : "font-semibold text-slate-700 hover:bg-slate-50"}`}
                onClick={() => { onChange(key); close(); }}>
                {label}
                {on && <Check size={15} strokeWidth={2.5} aria-hidden="true" />}
              </button>
            );
          })}
        </div>
      </>}
    </div>
  );
}

/** The filters that are on, as chips with × under the search box, plus Clear all. Nothing shows when none are on. */
export function ActiveFilterChips({ fields, values, onChange, className = "" }: {
  fields: FilterField[];
  values: FilterValues;
  onChange: (change: FilterValues) => void;
  className?: string;
}) {
  const on = fields.filter(field => !field.isSort && values[field.key]);
  if (on.length === 0) return null;
  return (
    <div role="group" aria-label="Filters on" className={`flex flex-wrap items-center gap-1.5 ${className}`}>
      {on.map(field => {
        const label = filterChipLabel(field, values);
        return (
          <span key={field.key} className="inline-flex h-8 max-w-full items-center gap-1 rounded-full bg-brand-100 pl-3 pr-1 text-sm font-bold text-brand-700">
            <span className="truncate">{label}</span>
            <button type="button" aria-label={`Remove filter: ${label}`} onClick={() => onChange(clearedValue(field))}
              className="grid h-6 w-6 shrink-0 place-items-center rounded-full hover:bg-brand-200">
              <X size={13} strokeWidth={2.5} aria-hidden="true" />
            </button>
          </span>
        );
      })}
      {on.length > 1 && (
        <button type="button" className="h-8 rounded-lg px-2 text-sm font-bold text-brand-700 hover:bg-brand-50" onClick={() => onChange(clearedValues(fields))}>
          Clear all
        </button>
      )}
    </div>
  );
}

const pad = (value: number) => String(value).padStart(2, "0");
const isoDate = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const QUICK_DAYS: Record<string, number> = { today: 0, "7d": 6, "30d": 29, "90d": 89 };

/** First and last day ("YYYY-MM-DD") picked by a date filter's value, or null for "any date". */
export function dateRangeOf(values: FilterValues, key = "date", today = new Date()): { from: string; to: string } | null {
  const value = values[key];
  if (!value) return null;
  if (value === CUSTOM) {
    let from = values.dateFrom ?? "";
    let to = values.dateTo ?? "";
    if (!from && !to) return null;
    if (from && to && from > to) [from, to] = [to, from];
    return { from, to };
  }
  if (value === "year") return { from: `${today.getFullYear()}-01-01`, to: isoDate(today) };
  if (value in QUICK_DAYS) {
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - QUICK_DAYS[value]);
    return { from: isoDate(start), to: isoDate(today) };
  }
  const month = /^(\d{4})-(\d{2})$/.exec(value);
  if (!month) return null;
  const year = Number(month[1]);
  const index = Number(month[2]) - 1;
  return { from: isoDate(new Date(year, index, 1)), to: isoDate(new Date(year, index + 1, 0)) };
}

/** Adds each set filter to the request's query string; a date filter becomes dateFrom/dateTo. */
export function applyFilters(params: URLSearchParams, values: FilterValues, dateKey = "date") {
  for (const [key, value] of Object.entries(values)) {
    if (!value || key === dateKey || key === "dateFrom" || key === "dateTo") continue;
    params.set(key, value);
  }
  const range = dateRangeOf(values, dateKey);
  if (range?.from) params.set("dateFrom", range.from);
  if (range?.to) params.set("dateTo", range.to);
  return params;
}

/** Quick ranges, then the last 12 months by name (newest first), for a date filter. */
export function dateFilterOptions(today = new Date()): Array<readonly [string, string]> {
  const months = Array.from({ length: 12 }, (_, offset) => {
    const month = new Date(today.getFullYear(), today.getMonth() - offset, 1);
    return [`${month.getFullYear()}-${pad(month.getMonth() + 1)}`, month.toLocaleDateString("en-US", { month: "long", year: "numeric" })] as const;
  });
  return [["today", "Today"], ["7d", "Last 7 days"], ["30d", "Last 30 days"], ...months];
}

/** Plain words for a date filter's choice, for export headers. */
export function describeDate(values: FilterValues, key = "date") {
  const range = dateRangeOf(values, key);
  if (!range) return "";
  if (values[key] === CUSTOM) return range.from && range.to ? `${range.from} to ${range.to}` : range.from ? `from ${range.from}` : `until ${range.to}`;
  if (values[key] === "year") return `This year (${range.from} to ${range.to})`;
  return dateFilterOptions().find(([value]) => value === values[key])?.[1] ?? `${range.from} to ${range.to}`;
}
