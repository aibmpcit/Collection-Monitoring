import type { QueryClient } from "../config/db.js";
import type { HeldUploadRow } from "./loanUploadIssues.js";
import type { UploadIssue } from "./loanUploadValidation.js";

type Runner = Pick<QueryClient, "query">;

/**
 * Collection conflicts: a weekly upload's figures for a loan that don't agree with the payments
 * collectors recorded since the last upload. The upload still updates the loan (the core system is
 * the record); each conflict waits in Upload Issues until someone marks it checked.
 *
 * Each payment is compared with one upload only: the first whose report date ("Date As Of") is on or
 * after the day it was collected. `collections.upload_checked_at` marks payments already compared.
 */
export const COLLECTION_CODES = ["COLLECTION_SETTLED_OWING", "COLLECTION_BALANCE_UNCHANGED", "COLLECTION_DROP_SHORT"] as const;
export const isCollectionIssue = (codes: string | string[]) =>
  (Array.isArray(codes) ? codes : codes.split(",")).some(code => code.startsWith("COLLECTION_"));

/** Differences of a peso or less are rounding, not a conflict. */
const TOLERANCE = 1;
const peso = (value: number) => `₱${value.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export interface CollectedSince {
  /** Sum of the payments recorded since the last upload. */
  collected: number;
  payments: number;
  /** Day of the latest payment marked "settled", if any. */
  settledOn: string | null;
}

/** The conflicts between an updated loan's old and new balance and what was collected in between. */
export function collectionConflicts(oldBalance: number, newBalance: number, since: CollectedSince): UploadIssue[] {
  if (since.payments === 0) return [];
  const issues: UploadIssue[] = [];
  const add = (code: (typeof COLLECTION_CODES)[number], message: string) => issues.push({ code, level: "conflict", message });
  const change = `${peso(oldBalance)} → ${peso(newBalance)}`;
  const collected = `${peso(since.collected)} collected since the last upload (${since.payments} payment${since.payments === 1 ? "" : "s"})`;
  const dropped = oldBalance - newBalance;
  if (since.settledOn && newBalance > TOLERANCE) {
    add("COLLECTION_SETTLED_OWING", `Marked settled by the collector on ${since.settledOn}, but the upload still shows a balance of ${peso(newBalance)}`);
  }
  if (dropped <= TOLERANCE) add("COLLECTION_BALANCE_UNCHANGED", `${collected}, but the balance did not go down (${change})`);
  else if (dropped + TOLERANCE < since.collected) add("COLLECTION_DROP_SHORT", `${collected}, but the balance went down only ${peso(dropped)} (${change})`);
  return issues;
}

export interface UpdatedLoan {
  loanId: number;
  oldBalance: number;
  newBalance: number;
  row: number;
  loanAccountNo: string;
  cifKey: string;
  memberName: string;
  data: Record<string, unknown>;
}

/** Payments not yet compared with an upload, per loan, up to the report date (or all of them without one). */
async function paymentsSince(runner: Runner, loanIds: number[], asOf: string | null) {
  const since = new Map<number, CollectedSince & { ids: number[] }>();
  for (let start = 0; start < loanIds.length; start += 500) {
    const chunk = loanIds.slice(start, start + 500);
    const marks = chunk.map((_, index) => `$${index + 1}`).join(", ");
    const result = await runner.query<{ id: number; loan_id: number; amount: number | string; payment_status: string | null; collected_on: string }>(
      `SELECT id, loan_id, amount, payment_status, DATE_FORMAT(collected_at, '%Y-%m-%d') AS collected_on
       FROM collections
       WHERE loan_id IN (${marks}) AND upload_checked_at IS NULL
         ${asOf ? `AND collected_at < DATE_ADD($${chunk.length + 1}, INTERVAL 1 DAY)` : ""}
       ORDER BY collected_at`,
      asOf ? [...chunk, asOf] : chunk
    );
    for (const payment of result.rows) {
      const loanId = Number(payment.loan_id);
      if (!loanId) continue;
      const entry = since.get(loanId) ?? { collected: 0, payments: 0, settledOn: null, ids: [] };
      entry.collected += Number(payment.amount) || 0;
      entry.payments += 1;
      entry.ids.push(Number(payment.id));
      if (payment.payment_status === "settled") entry.settledOn = payment.collected_on;
      since.set(loanId, entry);
    }
  }
  return since;
}

/**
 * Compares each updated loan with the payments collected since the last upload. Returns the
 * conflicts as Upload Issues rows. Unless `preview`, marks the compared payments (of updated and
 * closed loans) so the next upload doesn't compare them again.
 */
export async function checkCollections(runner: Runner, params: {
  updated: UpdatedLoan[]; closedLoanIds: number[]; asOf: string | null; preview: boolean;
}): Promise<HeldUploadRow[]> {
  const loanIds = Array.from(new Set([...params.updated.map(loan => loan.loanId), ...params.closedLoanIds]));
  if (loanIds.length === 0) return [];
  const since = await paymentsSince(runner, loanIds, params.asOf);
  const conflicts: HeldUploadRow[] = [];
  for (const loan of params.updated) {
    const payments = since.get(loan.loanId);
    if (!payments) continue;
    const issues = collectionConflicts(loan.oldBalance, loan.newBalance, payments);
    if (issues.length) {
      conflicts.push({
        row: loan.row, loanAccountNo: loan.loanAccountNo, cifKey: loan.cifKey, memberName: loan.memberName, masterName: "",
        level: "conflict", issues, data: { kind: "collection", loanId: loan.loanId, row: loan.data }
      });
    }
  }
  const paymentIds = [...since.values()].flatMap(entry => entry.ids);
  if (!params.preview) {
    for (let start = 0; start < paymentIds.length; start += 500) {
      const chunk = paymentIds.slice(start, start + 500);
      await runner.query(`UPDATE collections SET upload_checked_at = NOW() WHERE id IN (${chunk.map((_, index) => `$${index + 1}`).join(", ")})`, chunk);
    }
  }
  return conflicts;
}
