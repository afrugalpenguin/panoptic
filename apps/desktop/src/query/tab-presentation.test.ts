// Query tab titles, collisions and environment segments (docs/plans/querytabs.md). Synthetic names only.
import { describe, expect, it } from "vitest";
import { presentTabs, resolveTabStyle, segmentTabs, type TabInput } from "./tab-presentation";

const host = (core: string) => ({ prefix: "fabrikam-", core, suffix: ".example.com" });
let n = 0;
const tab = (over: Partial<TabInput> = {}): TabInput => ({
  id: `t${++n}`, title: "orders", counter: n, envId: "env:prod", envName: "Prod", envColor: "#e03131", kind: "postgres", host: host("eu"), ...over,
});
/** Each tab as it reads: [badge shown, text after the title]. */
const shown = (tabs: TabInput[], engineBadge: "always" | "never" | "collision" = "collision") => {
  const map = presentTabs(tabs, { ...resolveTabStyle(), engineBadge });
  return tabs.map((t) => [map.get(t.id)!.showBadge, map.get(t.id)!.disambiguator]);
};

describe("resolveTabStyle", () => {
  it("gives each preset its spec", () => {
    expect(resolveTabStyle("chip")).toEqual({ marker: "chip", engineBadge: "collision", hostLine: false, grouped: false });
    expect(resolveTabStyle("engine")).toEqual({ marker: "edge", engineBadge: "always", hostLine: false, grouped: false });
    expect(resolveTabStyle("twoLine")).toEqual({ marker: "label", engineBadge: "never", hostLine: true, grouped: false });
    expect(resolveTabStyle("grouped")).toEqual({ marker: "label", engineBadge: "collision", hostLine: false, grouped: true });
  });

  it("falls back to grouped for a newer version's preset, or a name every object has", () => {
    for (const name of [undefined, "fromANewerVersion", "toString"]) expect(resolveTabStyle(name)).toEqual(resolveTabStyle("grouped"));
  });
});

describe("presentTabs", () => {
  it("shows the title alone when nothing collides", () => {
    expect(shown([tab(), tab({ title: "billing" }), tab({ envId: "env:uat" })])).toEqual([[false, undefined], [false, undefined], [false, undefined]]);
  });

  it("uses the engine badge when the engines differ", () => {
    expect(shown([tab(), tab({ kind: "sql" })])).toEqual([[true, undefined], [true, undefined]]);
  });

  it("uses the host when the engines are the same", () => {
    expect(shown([tab(), tab({ host: host("us") })])).toEqual([[false, "eu"], [false, "us"]]);
  });

  it("uses the counter for two tabs on one database", () => {
    expect(shown([tab({ counter: 3 }), tab({ counter: 8 })])).toEqual([[false, "3"], [false, "8"]]);
  });

  it("keeps the host when only some tabs also need the counter", () => {
    expect(shown([tab({ counter: 1 }), tab({ counter: 2 }), tab({ counter: 3, host: host("us") })])).toEqual([[false, "eu · 1"], [false, "eu · 2"], [false, "us"]]);
  });

  it("adds only what the badge leaves ambiguous", () => {
    expect(shown([tab({ counter: 1 }), tab({ counter: 2 }), tab({ kind: "sql" })])).toEqual([[true, "1"], [true, "2"], [true, undefined]]);
  });

  it("with the badge off, never relies on it", () => {
    expect(shown([tab({ counter: 1 }), tab({ counter: 2, kind: "sql" })], "never")).toEqual([[false, "1"], [false, "2"]]);
  });

  it("with the badge always on, shows it without a collision", () => {
    expect(shown([tab()], "always")).toEqual([[true, undefined]]);
  });

  it("treats connections in no environment as one group", () => {
    const loose = { envId: undefined, envName: undefined, envColor: undefined };
    expect(shown([tab({ ...loose, host: host("eu") }), tab({ ...loose, host: host("us") })])).toEqual([[false, "eu"], [false, "us"]]);
    expect(presentTabs([tab({ id: "x", ...loose })], resolveTabStyle()).get("x")).toMatchObject({ envName: "Ungrouped" });
  });

  it("picks the readable text colour for a solid environment fill", () => {
    const map = presentTabs([tab({ id: "dark", envColor: "#1971c2" }), tab({ id: "light", envColor: "#f5e663" })], resolveTabStyle());
    expect([map.get("dark")!.envOnColor, map.get("light")!.envOnColor]).toEqual(["#ffffff", "#000000"]);
  });
});

describe("segmentTabs", () => {
  const segments = (tabs: TabInput[], order: string[]) =>
    segmentTabs(tabs.map((t) => t.id), presentTabs(tabs, resolveTabStyle()), order).map((s) => [s.envName, s.tabIds]);

  it("has one segment per environment in the tree's order, tabs in open order", () => {
    const uat = { envId: "env:uat", envName: "UAT" };
    expect(segments([tab({ id: "a" }), tab({ id: "b", ...uat }), tab({ id: "c" })], ["env:uat", "env:prod"])).toEqual([["UAT", ["b"]], ["Prod", ["a", "c"]]]);
  });

  it("puts Ungrouped after the environments, even ones the order lacks", () => {
    const tabs = [tab({ id: "loose", envId: undefined, envName: undefined }), tab({ id: "gone", envId: "env:gone", envName: "Gone" }), tab({ id: "a" })];
    expect(segments(tabs, ["env:prod"])).toEqual([["Prod", ["a"]], ["Gone", ["gone"]], ["Ungrouped", ["loose"]]]);
  });

  it("keeps every tab in open order, in one segment without a label, when not grouped", () => {
    const tabs = [tab({ id: "a" }), tab({ id: "b", envId: "env:uat" }), tab({ id: "c" })];
    expect(segmentTabs(["a", "blank", "b", "c"], presentTabs(tabs, resolveTabStyle()), ["env:uat"], false)).toEqual([{ key: "all", tabIds: ["a", "blank", "b", "c"] }]);
    expect(segmentTabs([], new Map(), [], false)).toEqual([]);
  });

  it("puts tabs with no connection last, in a segment without a label", () => {
    const a = tab({ id: "a" });
    expect(segmentTabs(["whats-new", "a", "blank"], presentTabs([a], resolveTabStyle()), ["env:prod"]).map((s) => [s.envName, s.tabIds])).toEqual([
      ["Prod", ["a"]],
      [undefined, ["whats-new", "blank"]],
    ]);
  });
});
