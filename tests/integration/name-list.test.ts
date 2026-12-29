import { describe, expect, it } from "vitest";

import { nameListChanges, nameListSchema } from "@/lib/schema/task";

const saved = [
  { id: "h", name: "Home" },
  { id: "w", name: "Work" },
];
const asRows = saved.map(({ id, name }) => ({ savedId: id, name }));

describe("what an edited list of types or tags sends to the server", () => {
  it("sends nothing for a list that hasn't changed, ignoring spaces at the ends", () => {
    expect(nameListChanges(saved, asRows)).toEqual({ items: [], removed: [] });
    expect(nameListChanges(saved, [{ savedId: "h", name: " Home " }, asRows[1]!])).toEqual({ items: [], removed: [] });
  });

  it("sends only the rows that are new, renamed or taken out", () => {
    const rows = [{ savedId: "h", name: "House" }, { name: " Errands " }];
    expect(nameListChanges(saved, rows)).toEqual({
      items: [{ id: "h", name: "House" }, { name: "Errands" }],
      removed: ["w"],
    });
  });

  it("treats a row taken out and typed in again as the same row, so its tasks keep it", () => {
    expect(nameListChanges(saved, [asRows[0]!, { name: "Work" }])).toEqual({ items: [], removed: [] });
    expect(nameListChanges(saved, [asRows[0]!, { name: "WORK" }])).toEqual({
      items: [{ id: "w", name: "WORK" }],
      removed: [],
    });
  });

  it("lets another saved row take the name of one that was taken out", () => {
    expect(nameListChanges(saved, [{ savedId: "h", name: "Work" }])).toEqual({
      items: [{ id: "h", name: "Work" }],
      removed: ["w"],
    });
  });
});

describe("checking a list before it is saved", () => {
  it("puts a repeat on the row that repeats, whatever the case", () => {
    const result = nameListSchema("tag").safeParse({ rows: [{ name: "Work" }, { name: "Home" }, { name: " work " }] });
    expect(result.error?.issues).toMatchObject([
      { path: ["rows", 2, "name"], message: "You already have a tag called “work”." },
    ]);
  });

  it("puts a blank on its own row, in the right words for the kind", () => {
    const result = nameListSchema("type").safeParse({ rows: [{ name: "Work" }, { name: "  " }] });
    expect(result.error?.issues).toMatchObject([{ path: ["rows", 1, "name"], message: "Enter a type" }]);
  });
});
