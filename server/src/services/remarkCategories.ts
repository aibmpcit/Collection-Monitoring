import { query } from "../config/db.js";

// Action Taken categories, managed by super admins on the Settings page.
// A category's value is stored on every action taken, so it never changes and is never deleted:
// admins rename it (label), hide it from the pickers (active) or move it (sort_order).

export interface RemarkCategoryRow {
  value: string;
  label: string;
  active: boolean;
  builtIn: boolean;
  /** Used by the app itself (Record visit, quick choices, the default), so it can't be hidden. */
  locked: boolean;
  sortOrder: number;
}

export const DEFAULT_CATEGORY = "follow_up_collection";
export const LOCKED_CATEGORIES = new Set(["visited", "promised_to_pay", DEFAULT_CATEGORY, "rescheduled_payment", "others"]);

/** The categories the app shipped with, in their original order. */
export const BUILT_IN_CATEGORIES: ReadonlyArray<readonly [string, string]> = [
  ["visited", "Visited"],
  ["other_source_of_income", "Other Source of Income"],
  ["personal_visit", "Personal Visit"],
  ["reminder_letter", "Reminder Letter"],
  ["demand_letter", "Demand Letter"],
  ["branch_final_demand", "Branch Final Demand"],
  ["branch_compromise_agreement", "Branch Compromise Agreement"],
  ["mediated", "Mediated"],
  ["letter_for_non_compliance", "Letter for Non-Compliance"],
  ["atty_s_final_demand", "Atty's Final Demand"],
  ["attys_demand_for_blocked_atm", "Attys Demand for Blocked ATM"],
  ["notice_for_co_makership", "Notice for Co-Makership"],
  ["final_notice_for_small_claims", "Final Notice for Small Claims"],
  ["small_claims", "Small Claims"],
  ["bp22_estafa", "BP22/ESTAFA"],
  ["foreclosed", "Foreclosed"],
  ["endorsed_to_rmu", "Endorsed to RMU"],
  ["follow_up_collection", "Follow-up Collection"],
  ["with_small_claims", "With Small Claims"],
  ["partially_paid", "Partially Paid"],
  ["fully_paid", "Fully Paid"],
  ["rescheduled_payment", "Rescheduled Payment"],
  ["sent_legal_notice", "Sent Legal Notice"],
  ["promised_to_pay", "Promised to Pay"],
  ["others", "Others"]
];

const BUILT_IN_VALUES = new Set(BUILT_IN_CATEGORIES.map(([value]) => value));

function builtInRows(): RemarkCategoryRow[] {
  return BUILT_IN_CATEGORIES.map(([value, label], index) => ({
    value, label, active: true, builtIn: true, locked: LOCKED_CATEGORIES.has(value), sortOrder: (index + 1) * 10
  }));
}

export async function ensureRemarkCategoryTable() {
  await query(`CREATE TABLE IF NOT EXISTS remark_categories (
    value VARCHAR(64) NOT NULL,
    label VARCHAR(120) NOT NULL,
    sort_order INT NOT NULL DEFAULT 0,
    active TINYINT(1) NOT NULL DEFAULT 1,
    built_in TINYINT(1) NOT NULL DEFAULT 0,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (value)
  ) ENGINE=InnoDB`);
  // Built-in categories are added once; an admin's later renames, hiding and order are kept.
  for (const row of builtInRows()) {
    await query("INSERT IGNORE INTO remark_categories (value, label, sort_order, active, built_in) VALUES ($1, $2, $3, 1, 1)",
      [row.value, row.label, row.sortOrder]);
  }
  cache = null;
}

let cache: RemarkCategoryRow[] | null = null;

/** Every category, hidden ones included, in display order. Falls back to the built-in list if the table can't be read. */
export async function listRemarkCategories(): Promise<RemarkCategoryRow[]> {
  if (cache) return cache;
  try {
    const result = await query<{ value: string; label: string; sort_order: number; active: number; built_in: number }>(
      "SELECT value, label, sort_order, active, built_in FROM remark_categories ORDER BY sort_order, label");
    const rows = (Array.isArray(result?.rows) ? result.rows : [])
      .filter(row => typeof row?.value === "string" && typeof row?.label === "string")
      .map(row => ({
      value: String(row.value), label: String(row.label), active: Number(row.active) === 1,
      builtIn: Number(row.built_in) === 1 || BUILT_IN_VALUES.has(String(row.value)),
      locked: LOCKED_CATEGORIES.has(String(row.value)), sortOrder: Number(row.sort_order)
    }));
    if (rows.length === 0) return builtInRows();
    cache = rows;
    return rows;
  } catch {
    return builtInRows();
  }
}

export function clearRemarkCategoryCache() {
  cache = null;
}

/** Whether a value is any known category (hidden ones too): for filters and old records. */
export async function isKnownRemarkCategory(value: string) {
  return (await listRemarkCategories()).some(row => row.value === value);
}

/**
 * The category to save for a new or edited action taken. New entries need a shown category; an
 * edit may keep the category it already had even if an admin has since hidden it. Anything else
 * becomes the default, as before.
 */
export async function resolveRemarkCategory(candidate: string | undefined, current?: string | null): Promise<string> {
  const value = (candidate ?? "").trim();
  if (!value) return DEFAULT_CATEGORY;
  const rows = await listRemarkCategories();
  const match = rows.find(row => row.value === value);
  if (match?.active) return value;
  if (match && current && value === current) return value;
  return DEFAULT_CATEGORY;
}

/** A stored value for a new category: lowercase words joined by underscores, unique. */
export function categoryValueFromLabel(label: string, taken: Set<string>): string {
  const base = label.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 50) || "category";
  let value = base;
  for (let suffix = 2; taken.has(value); suffix += 1) value = `${base}_${suffix}`;
  return value;
}
