import { describe, expect, it } from "vitest";
import { dayCount, displayName, formatDate, formatDateTime } from "./format";

describe("dayCount", () => {
  it("says day for one and days otherwise", () => {
    expect(dayCount(1)).toBe("1 day");
    expect(dayCount("1")).toBe("1 day");
    expect(dayCount(0)).toBe("0 days");
    expect(dayCount(92)).toBe("92 days");
    expect(dayCount(1200)).toBe("1,200 days");
  });
});

describe("displayName", () => {
  it("prefers the full name and falls back to the username", () => {
    expect(displayName({ username: "mcruz", fullName: "Maria Cruz" })).toBe("Maria Cruz");
    expect(displayName({ username: "mcruz", fullName: "   " })).toBe("mcruz");
    expect(displayName({ username: "mcruz" })).toBe("mcruz");
  });
});

describe("formatDate and formatDateTime", () => {
  it("write every date the same way, without seconds", () => {
    expect(formatDate("2026-12-21")).toMatch(/^Dec 2[01], 2026$/);
    expect(formatDateTime("2026-12-21T10:00:20")).toBe("Dec 21, 2026, 10:00 AM");
    expect(formatDateTime(new Date(2026, 0, 5, 15, 7))).toBe("Jan 5, 2026, 3:07 PM");
  });

  it("shows a dash for empty or unreadable values", () => {
    expect(formatDate("")).toBe("-");
    expect(formatDateTime(null)).toBe("-");
    expect(formatDateTime("not a date")).toBe("-");
  });
});
