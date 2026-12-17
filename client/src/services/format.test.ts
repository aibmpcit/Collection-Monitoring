import { describe, expect, it } from "vitest";
import { dayCount } from "./format";

describe("dayCount", () => {
  it("says day for one and days otherwise", () => {
    expect(dayCount(1)).toBe("1 day");
    expect(dayCount("1")).toBe("1 day");
    expect(dayCount(0)).toBe("0 days");
    expect(dayCount(92)).toBe("92 days");
    expect(dayCount(1200)).toBe("1,200 days");
  });
});
