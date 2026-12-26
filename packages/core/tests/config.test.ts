import { describe, expect, it } from "vitest";

import { createConfig } from "../src/common/config.js";

describe("createConfig PAT parsing", () => {
  it("collects every PAT_ binding regardless of the suffix", () => {
    const { pats } = createConfig({
      PAT_1: "first",
      PAT_2: "second",
      PAT_wyf9: "third",
      "PAT_team-backup": "fourth",
    });

    expect(pats).toStrictEqual([
      { name: "PAT_1", value: "first" },
      { name: "PAT_2", value: "second" },
      { name: "PAT_wyf9", value: "third" },
      { name: "PAT_team-backup", value: "fourth" },
    ]);
  });

  it("keeps a bare PAT binding and ignores names that only contain PAT_", () => {
    const { pats } = createConfig({
      PAT_: "bare",
      PUBLIC_ONLY_PATS: "true",
      MY_PAT_work: "nested",
    });

    expect(pats).toStrictEqual([{ name: "PAT_", value: "bare" }]);
  });

  it("returns no tokens when nothing is bound", () => {
    expect(createConfig({}).pats).toStrictEqual([]);
  });
});
