import { describe, expect, it } from "vitest";
import { everyDay, overdueRateOf } from "./ReportsPage";

describe("everyDay", () => {
  it("fills the days of the period that had no collections with 0", () => {
    const days = everyDay([{ day: "2026-12-08", amount: 500, payments: 2 }], "2026-12-07", "2026-12-10");
    expect(days.map(row => [row.day, row.amount])).toEqual([
      ["2026-12-07", 0], ["2026-12-08", 500], ["2026-12-09", 0], ["2026-12-10", 0]
    ]);
  });

  it("crosses month ends", () => {
    expect(everyDay([], "2026-11-30", "2026-12-01").map(row => row.day)).toEqual(["2026-11-30", "2026-12-01"]);
  });

  it("keeps only the days with collections for open-ended or long periods", () => {
    const byDay = [{ day: "2026-01-05", amount: 1, payments: 1 }, { day: "2026-12-05", amount: 2, payments: 1 }];
    expect(everyDay(byDay, "2026-01-01", "2026-12-31")).toBe(byDay);
    expect(everyDay(byDay, null, null)).toBe(byDay);
  });
});

describe("overdueRateOf", () => {
  it("divides the overdue balance by the balance of all open loans, overdue ones included", () => {
    expect(overdueRateOf({ activeBalance: 600, overdueBalance: 400 })).toBe(40);
    expect(overdueRateOf({ activeBalance: 0, overdueBalance: 500 })).toBe(100);
    expect(overdueRateOf({ activeBalance: 0, overdueBalance: 0 })).toBeNull();
  });
});
