/**
 * The address as stored, or "" when it is only a placeholder. Imports and Add Member save "NA" when
 * a member has no address; "N/A", "none", "-" and the like mean the same.
 */
export function realAddress(value: string | null | undefined): string {
  const address = String(value ?? "").trim();
  const bare = address.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!bare || ["na", "none", "null", "nil", "0", "noaddress", "notavailable", "notapplicable", "unknown"].includes(bare)) return "";
  return address;
}
