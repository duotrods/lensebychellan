import { describe, it, expect } from "vitest";
import { filterAdminDocuments, fillPage } from "./documents";
import { DEMO_SCHEME_ID } from "./schemes";

const docs = [
  { title: "Report A", category: "Reports", schemeIds: ["M3"] },
  { title: "Old B", category: "Maintenance", schemeId: "A417" },
  { title: "Gone", category: "Reports", schemeIds: ["M3"], deleted: true },
  { title: "Demo", category: "Reports", schemeIds: [DEMO_SCHEME_ID] },
];
const titles = (filters) => filterAdminDocuments(docs, filters).map((d) => d.title);

describe("fillPage", () => {
  const rows = Array.from({ length: 6 }, (_, i) => ({
    cursor: i + 1,
    data: { title: `${i + 1}`, schemeIds: ["M3"], deleted: i === 1 },
  }));
  const fetchBatch = async (after, n) => rows.slice(after ?? 0, (after ?? 0) + n);

  it("tops up past a deleted doc and carries the cursor to the next page", async () => {
    const first = await fillPage(fetchBatch, 3);
    expect(first.documents.map((d) => d.title)).toEqual(["1", "3", "4"]);
    const second = await fillPage(fetchBatch, 3, first.cursor);
    expect(second.documents.map((d) => d.title)).toEqual(["5", "6"]);
    expect(second.hasMore).toBe(false);
  });
});

describe("filterAdminDocuments", () => {
  it("leaves out deleted and demo docs, so the total matches the rows", () => {
    expect(titles()).toEqual(["Report A", "Old B"]);
  });
  it("filters by category, scheme (incl. legacy schemeId) and title", () => {
    expect(titles({ category: "Reports" })).toEqual(["Report A"]);
    expect(titles({ schemeId: "A417" })).toEqual(["Old B"]);
    expect(titles({ search: " report " })).toEqual(["Report A"]);
  });
});
