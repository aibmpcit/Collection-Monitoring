/**
 * A member name as it should be stored. The core system's savings report writes "LAST, FIRST", so a
 * blank part leaves ", FIRST" or "LAST," behind; those stray commas and doubled spaces are removed.
 */
export function cleanMemberName(value: unknown): string {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .replace(/\s*,[\s,]*/g, ", ") // " , ,", ",,", " ," -> ", "
    .replace(/^[\s,]+|[\s,]+$/g, "")
    .trim();
}
