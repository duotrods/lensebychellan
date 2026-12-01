import { describe, it, expect } from "vitest";
import { createRequire } from "module";

// The Live Map access rule lives in functions/ (CommonJS), enforced by the Cloud Function.
const require = createRequire(import.meta.url);
const { canViewResponders } = require("../../../functions/responderAccess.js");

describe("canViewResponders", () => {
  it("allows admin and internal staff", () => {
    expect(canViewResponders({ role: "admin" })).toBe(true);
    expect(canViewResponders({ role: "staff" })).toBe(true);
    expect(canViewResponders({ role: "staff", schemeIds: ["M3"] })).toBe(true);
  });

  it("refuses demo staff, by either scheme field", () => {
    expect(canViewResponders({ role: "staff", schemeIds: ["M3", "DMO1"] })).toBe(false);
    expect(canViewResponders({ role: "staff", schemeId: "DMO1" })).toBe(false);
  });

  it("refuses third party staff and every other role", () => {
    for (const role of [
      "thirdpartystaff",
      "thirdpartyclient",
      "thirdpartyliveoperator",
      "thirdpartycctvoperator",
      "client",
      "liveoperator",
      "cctvfaultoperator",
    ]) {
      expect(canViewResponders({ role })).toBe(false);
    }
  });

  it("refuses archived and missing users", () => {
    expect(canViewResponders({ role: "staff", isArchived: true })).toBe(false);
    expect(canViewResponders({ role: "admin", isArchived: true })).toBe(false);
    expect(canViewResponders(undefined)).toBe(false);
  });
});
