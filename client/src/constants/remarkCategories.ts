import { useSyncExternalStore } from "react";
import { apiRequest } from "../services/api";
export const IMPORT_REMARK_CATEGORIES = [
  {
    "value": "other_source_of_income",
    "label": "Other Source of Income"
  },
  {
    "value": "personal_visit",
    "label": "Personal Visit"
  },
  {
    "value": "reminder_letter",
    "label": "Reminder Letter"
  },
  {
    "value": "demand_letter",
    "label": "Demand Letter"
  },
  {
    "value": "branch_final_demand",
    "label": "Branch Final Demand"
  },
  {
    "value": "branch_compromise_agreement",
    "label": "Branch Compromise Agreement"
  },
  {
    "value": "mediated",
    "label": "Mediated"
  },
  {
    "value": "letter_for_non_compliance",
    "label": "Letter for Non-Compliance"
  },
  {
    "value": "atty_s_final_demand",
    "label": "Atty's Final Demand"
  },
  {
    "value": "attys_demand_for_blocked_atm",
    "label": "Attys Demand for Blocked ATM"
  },
  {
    "value": "notice_for_co_makership",
    "label": "Notice for Co-Makership"
  },
  {
    "value": "final_notice_for_small_claims",
    "label": "Final Notice for Small Claims"
  },
  {
    "value": "small_claims",
    "label": "Small Claims"
  },
  {
    "value": "bp22_estafa",
    "label": "BP22/ESTAFA"
  },
  {
    "value": "foreclosed",
    "label": "Foreclosed"
  },
  {
    "value": "endorsed_to_rmu",
    "label": "Endorsed to RMU"
  }
] as const;

/**
 * Payment type chosen when a payment is recorded. The loan's field status is the type of its
 * newest payment; loans with no payment yet have no status.
 */
export const PAYMENT_STATUSES = [
  { value: "partial", label: "Partially Paid" },
  { value: "settled", label: "Settled" }
] as const;

export type PaymentStatus = (typeof PAYMENT_STATUSES)[number]["value"];

export function paymentStatusLabel(status: string | null | undefined): string {
  return PAYMENT_STATUSES.find(item => item.value === status)?.label ?? "";
}

/** Badge colour for a payment status. */
export function actionStatusClass(status: string | null | undefined): string {
  if (status === "settled") return "status-success";
  if (status === "partial") return "status-warning";
  return "status-pill bg-slate-100 text-slate-500";
}

/** The categories the app shipped with; used until the list from Settings has loaded. */
export const BUILT_IN_REMARK_CATEGORIES = [
  { value: "visited", label: "Visited" },
  ...IMPORT_REMARK_CATEGORIES,
  { value: "follow_up_collection", label: "Follow-up Collection" },
  { value: "with_small_claims", label: "With Small Claims" },
  { value: "partially_paid", label: "Partially Paid" },
  { value: "fully_paid", label: "Fully Paid" },
  { value: "rescheduled_payment", label: "Rescheduled Payment" },
  { value: "sent_legal_notice", label: "Sent Legal Notice" },
  { value: "promised_to_pay", label: "Promised to Pay" },
  { value: "others", label: "Others" }
] as const;

/** A category's stored value. Super admins can add categories in Settings, so any string. */
export type RemarkCategory = string;

export const DEFAULT_REMARK_CATEGORY: RemarkCategory = "follow_up_collection";

export interface RemarkCategoryOption {
  value: string;
  label: string;
  /** Hidden categories stay readable on old records but aren't offered for new ones. */
  active: boolean;
  /** Used by the app itself (Record visit, quick choices, the default), so it can't be hidden. */
  locked?: boolean;
  builtIn?: boolean;
  sortOrder?: number;
}

// The current list, managed in Settings. Pages read it through useRemarkCategories() so they
// update when it loads or an admin changes it.
const BUILT_IN_OPTIONS: RemarkCategoryOption[] = BUILT_IN_REMARK_CATEGORIES.map(item => ({ ...item, active: true, builtIn: true }));
let categories: RemarkCategoryOption[] = BUILT_IN_OPTIONS;
const listeners = new Set<() => void>();

export function getRemarkCategories(): RemarkCategoryOption[] {
  return categories;
}

export function setRemarkCategories(rows: RemarkCategoryOption[]) {
  categories = rows.length ? rows : BUILT_IN_OPTIONS;
  listeners.forEach(listener => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useRemarkCategories(): RemarkCategoryOption[] {
  return useSyncExternalStore(subscribe, getRemarkCategories, getRemarkCategories);
}

/** Categories to offer in a picker: the shown ones, plus the one an edited record already has. */
export function pickableRemarkCategories(list: RemarkCategoryOption[], current?: string | null): RemarkCategoryOption[] {
  return list.filter(item => item.active || item.value === current);
}

/** Fetches the list from Settings; on failure the current (built-in) list stays. */
export async function loadRemarkCategories() {
  try {
    setRemarkCategories(await apiRequest<RemarkCategoryOption[]>("/settings/remark-categories"));
  } catch {
    // Labels and pickers keep working with the built-in list.
  }
}

export function getRemarkCategoryLabel(category: string | null | undefined): string {
  const match = categories.find(item => item.value === category) ?? BUILT_IN_OPTIONS.find(item => item.value === category);
  return match ? match.label : "Follow-up Collection";
}
