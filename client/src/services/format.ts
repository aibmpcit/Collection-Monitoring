/** "1 day", "92 days". */
const DATE_OPTIONS: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", year: "numeric" };
const TIME_OPTIONS: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" };

/** One date style for the whole app: "Dec 21, 2026". "-" for empty or unreadable values. */
export function formatDate(value: string | Date | null | undefined): string {
  const parsed = value instanceof Date ? value : new Date(value ?? "");
  return value && !Number.isNaN(parsed.getTime()) ? parsed.toLocaleDateString("en-US", DATE_OPTIONS) : "-";
}

/** Date and time without seconds: "Dec 21, 2026, 10:00 AM". */
export function formatDateTime(value: string | Date | null | undefined): string {
  const parsed = value instanceof Date ? value : new Date(value ?? "");
  return value && !Number.isNaN(parsed.getTime()) ? parsed.toLocaleString("en-US", { ...DATE_OPTIONS, ...TIME_OPTIONS }) : "-";
}

/** The name to show for a person: their full name, or the username when none is set. */
export function displayName(person: { username: string; fullName?: string | null }): string {
  return person.fullName?.trim() || person.username;
}

export function dayCount(value: number | string): string {
  const days = Number(value);
  return `${days.toLocaleString()} ${days === 1 ? "day" : "days"}`;
}
