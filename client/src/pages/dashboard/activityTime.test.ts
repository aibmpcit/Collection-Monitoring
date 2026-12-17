import { describe, expect, it } from "vitest";
import { timeOf } from "./AdminDashboard";

describe("Latest activity times", () => {
  const now = new Date(2026, 11, 17, 13, 0);
  it("shows only the time for today, and the day for older entries", () => {
    expect(timeOf("2026-12-17 10:41:00", now)).toBe("10:41 AM");
    expect(timeOf("2026-12-16 16:00:00", now)).toBe("Yesterday, 4:00 PM");
    expect(timeOf("2026-12-08 08:20:00", now)).toBe("Dec 8, 8:20 AM");
    expect(timeOf("2025-12-30 08:20:00", now)).toBe("Dec 30, 2025, 8:20 AM");
    expect(timeOf("not a date", now)).toBe("");
  });
});
