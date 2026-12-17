/** "1 day", "92 days". */
export function dayCount(value: number | string): string {
  const days = Number(value);
  return `${days.toLocaleString()} ${days === 1 ? "day" : "days"}`;
}
