// Plain words for audit_log rows, for the Activity log page. The log stores the request
// ("POST /api/loans/:id/payments") and a few safe fields; this turns them into a sentence.

export const AUDIT_KINDS = ["signin", "payments", "actions", "uploads", "loans", "members", "accounts", "branches", "settings"] as const;
export type AuditKind = typeof AUDIT_KINDS[number] | "other";

/** SQL that picks one kind's rows; it matches what kindOf() says for the same action. */
export const AUDIT_KIND_SQL: Record<typeof AUDIT_KINDS[number], string> = {
  signin: "action LIKE 'auth.%'",
  payments: "action LIKE '%/payments%'",
  actions: "action LIKE '%/remarks%'",
  uploads: "(action IN ('POST /api/loans/bulk', 'POST /api/borrowers/bulk') OR action LIKE '% /api/master-list%' OR action LIKE '% /api/upload-issues%')",
  loans: "(action LIKE '% /api/loans%' AND action NOT LIKE '%/payments%' AND action NOT LIKE '%/remarks%' AND action <> 'POST /api/loans/bulk')",
  members: "(action LIKE '% /api/borrowers%' AND action NOT LIKE '%/remarks%' AND action <> 'POST /api/borrowers/bulk')",
  accounts: "action LIKE '% /api/staff%'",
  branches: "action LIKE '% /api/branches%'",
  settings: "action LIKE '% /api/settings%'"
};

export function kindOf(action: string): AuditKind {
  if (action.startsWith("auth.")) return "signin";
  if (action.includes("/payments")) return "payments";
  if (action.includes("/remarks")) return "actions";
  if (action === "POST /api/loans/bulk" || action === "POST /api/borrowers/bulk" || / \/api\/(master-list|upload-issues)/.test(action)) return "uploads";
  if (action.includes(" /api/loans")) return "loans";
  if (action.includes(" /api/borrowers")) return "members";
  if (action.includes(" /api/staff")) return "accounts";
  if (action.includes(" /api/branches")) return "branches";
  if (action.includes(" /api/settings")) return "settings";
  return "other";
}

const ROLE_WORDS: Record<string, string> = { super_admin: "super admin", branch_admin: "admin", staff: "collector", las: "LAS" };
const money = (value: unknown) => `₱${Number(value).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const count = (value: unknown, word: string) => {
  const n = typeof value === "number" ? value : typeof value === "object" && value && "count" in value ? Number((value as { count: unknown }).count) : NaN;
  return Number.isFinite(n) ? `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}` : `${word}s`;
};
const quoted = (value: unknown) => typeof value === "string" && value ? ` "${value}"` : "";

/** One sentence for an audit row, e.g. 'Recorded a ₱500.00 payment'. `known`: the row has an account (actor). */
export function describeAudit(action: string, details: Record<string, unknown> = {}, known = false): string {
  const d = details;
  switch (action) {
    case "auth.login": return "Signed in";
    case "auth.logout": return "Signed out";
    case "auth.failed": return known ? "Failed sign-in: wrong password" : "Failed sign-in with an unknown username";
    case "auth.lockout": return `Sign-in locked for 15 minutes after repeated failures${d.username ? ` ("${d.username}")` : ""}`;

    case "POST /api/loans/:id/payments": return `Recorded a${d.amount !== undefined ? ` ${money(d.amount)}` : ""} payment${d.paymentStatus === "settled" ? " (settled)" : ""}`;
    case "PATCH /api/loans/:id/payments/:id": return `Edited a payment${d.amount !== undefined ? ` (now ${money(d.amount)})` : ""}`;
    case "DELETE /api/payments/:id": return "Deleted a payment";

    case "POST /api/loans/:id/remarks": return "Added an action taken";
    case "PATCH /api/loans/:id/remarks/:id": return "Edited an action taken";
    case "DELETE /api/loans/:id/remarks/:id": return "Deleted an action taken";
    case "POST /api/borrowers/:id/remarks": return "Added a member note";
    case "PATCH /api/borrowers/:id/remarks/:id": return "Edited a member note";
    case "DELETE /api/borrowers/:id/remarks/:id": return "Deleted a member note";
    case "DELETE /api/loans/remarks/bulk": return `Deleted ${count(d.ids, "action taken")}`.replace("action takens", "actions taken");

    case "POST /api/loans/bulk": return `Uploaded loans${quoted(d.fileName)}${d.rows !== undefined ? ` (${count(d.rows, "row")})` : ""}`;
    case "DELETE /api/loans/bulk": return `Deleted ${count(d.ids ?? d.loanIds, "loan")}`;
    case "PATCH /api/loans/:id": return "Edited a loan";
    case "PATCH /api/loans/:id/penalty": return "Changed a loan's penalty";
    case "DELETE /api/loans/:id": return "Deleted a loan";

    case "POST /api/borrowers/bulk": return `Imported members${quoted(d.fileName)}${d.rows !== undefined ? ` (${count(d.rows, "row")})` : ""}`;
    case "POST /api/borrowers": return "Added a member";
    case "PATCH /api/borrowers/:id": return "Edited a member";
    case "DELETE /api/borrowers/:id": return "Deleted a member";
    case "DELETE /api/borrowers/bulk": return `Deleted ${count(d.ids, "member")}`;

    case "POST /api/master-list": return `Uploaded a master list${quoted(d.fileName)}`;
    case "POST /api/master-list/issues/:id/ignore": return "Ignored a master list row";
    case "POST /api/master-list/issues/:id/resolve": return "Resolved a master list row";
    case "PATCH /api/upload-issues/:id": return d.status === "resolved" ? "Marked a collection conflict checked"
      : d.status === "open" ? "Reopened an upload issue" : d.status ? `Marked an upload issue ${String(d.status)}` : "Updated an upload issue";
    case "POST /api/upload-issues/:id/retry": return "Imported a held upload row";

    case "POST /api/staff": return `Created account${quoted(d.username)}${d.role ? ` (${ROLE_WORDS[String(d.role)] ?? d.role})` : ""}`;
    case "PATCH /api/staff/:id": {
      const changed = [d.role && `role to ${ROLE_WORDS[String(d.role)] ?? d.role}`, d.active === false && "turned off", d.active === true && "turned on",
        d.permissions !== undefined && "permissions", d.branchId !== undefined && "branch", d.username && `name to "${d.username}"`].filter(Boolean);
      return changed.length ? `Changed an account: ${changed.join(", ")}` : "Changed an account";
    }
    case "DELETE /api/staff/:id": return "Deleted an account";

    case "POST /api/branches": return `Added branch${quoted(d.name)}`;
    case "PATCH /api/branches/:id": return "Edited a branch";
    case "DELETE /api/branches/:id": return "Deleted a branch";

    case "POST /api/settings/remark-categories": return `Added Action Taken category${quoted(d.label)}`;
    case "PUT /api/settings/remark-categories/order": return "Reordered Action Taken categories";
  }
  if (action.startsWith("PATCH /api/settings/remark-categories/")) return d.active === false ? "Turned off an Action Taken category" : "Changed an Action Taken category";
  return action;
}
