import { describe, expect, it } from "vitest";
import { collectionConflicts, isCollectionIssue } from "../src/services/collectionConflicts.js";

const since = (collected: number, settledOn: string | null = null, payments = 1) => ({ collected, payments, settledOn });
const codes = (oldBalance: number, newBalance: number, collected: ReturnType<typeof since>) =>
  collectionConflicts(oldBalance, newBalance, collected).map(issue => issue.code);

describe("collection conflicts", () => {
  it("finds nothing when no payment was collected", () => {
    expect(codes(5000, 5000, since(0, null, 0))).toEqual([]);
  });

  it("finds nothing when the balance went down by what was collected (a peso of rounding allowed)", () => {
    expect(codes(5000, 4000, since(1000))).toEqual([]);
    expect(codes(5000, 4000.5, since(1000))).toEqual([]);
    expect(codes(5000, 0, since(5000, "2026-12-10"))).toEqual([]);
  });

  it("flags a balance that did not go down", () => {
    const [issue] = collectionConflicts(5000, 5000, since(1000));
    expect(issue).toEqual({ code: "COLLECTION_BALANCE_UNCHANGED", level: "conflict",
      message: "₱1,000.00 collected since the last upload (1 payment), but the balance did not go down (₱5,000.00 → ₱5,000.00)" });
    expect(codes(5000, 5200, since(1000))).toEqual(["COLLECTION_BALANCE_UNCHANGED"]);
  });

  it("flags a balance that went down less than was collected", () => {
    const [issue] = collectionConflicts(5000, 4500, since(1500, null, 2));
    expect(issue.code).toBe("COLLECTION_DROP_SHORT");
    expect(issue.message).toBe("₱1,500.00 collected since the last upload (2 payments), but the balance went down only ₱500.00 (₱5,000.00 → ₱4,500.00)");
  });

  it("flags a loan the collector marked settled that still shows a balance", () => {
    expect(codes(3000, 1000, since(2000, "2026-12-10"))).toEqual(["COLLECTION_SETTLED_OWING"]);
    expect(collectionConflicts(3000, 3000, since(3000, "2026-12-10")).map(issue => issue.code))
      .toEqual(["COLLECTION_SETTLED_OWING", "COLLECTION_BALANCE_UNCHANGED"]);
    expect(codes(3000, 1, since(2999, "2026-12-10"))).toEqual([]);
  });

  it("tells collection conflicts from other upload issues", () => {
    expect(isCollectionIssue("COLLECTION_DROP_SHORT")).toBe(true);
    expect(isCollectionIssue(["NAME_MISMATCH"])).toBe(false);
  });
});
