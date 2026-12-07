import { describe, expect, it } from "vitest";
import { STATUS_COLORS, WORKLOAD_PALETTE } from "./contracts";

describe("contracts", () => {
  it("has enough distinct workload colors", () => {
    expect(new Set(WORKLOAD_PALETTE).size).toBe(WORKLOAD_PALETTE.length);
    expect(WORKLOAD_PALETTE.length).toBeGreaterThanOrEqual(10);
  });
  it("defines every status color", () => {
    expect(Object.values(STATUS_COLORS).every((c) => /^#[0-9A-F]{6}$/i.test(c))).toBe(true);
  });
});
