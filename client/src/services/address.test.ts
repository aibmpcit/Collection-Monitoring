import { describe, expect, it } from "vitest";
import { realAddress } from "./address";

describe("realAddress", () => {
  it.each(["", "  ", "NA", "N/A", "n.a.", "None", "-", "--", "null", "0", "No address", "Unknown"])("treats %j as no address", value => {
    expect(realAddress(value)).toBe("");
  });

  it("keeps a real address as written", () => {
    expect(realAddress(" Brgy. Poblacion, Culasi ")).toBe("Brgy. Poblacion, Culasi");
    expect(realAddress(null)).toBe("");
  });
});
