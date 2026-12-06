import type { Permission, Role, User } from "../types/models";

/** The first page after sign-in: field roles (collectors and LAS) start on Today, admins on the Dashboard. */
export function homePath(role: Role | undefined): string {
  return role === "staff" || role === "las" ? "/today" : "/dashboard";
}

export const ACCOUNT_PERMISSIONS: { key: Permission; label: string }[] = [
  { key: "import_collections", label: "Import collections" },
  { key: "add_remarks", label: "Add loan actions taken" },
  { key: "add_payments", label: "Add loan payments" }
];

export function hasPermission(user: Pick<User, "role" | "permissions"> | null, permission: Permission): boolean {
  if (!user) return false;
  if (user.role === "super_admin") return true;
  if (typeof user.permissions?.[permission] === "boolean") return user.permissions[permission]!;
  if (permission === "import_collections") return user.role === "branch_admin";
  return user.role === "branch_admin" || user.role === "staff" || user.role === "las";
}
