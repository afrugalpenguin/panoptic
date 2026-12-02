// The Settings dialog: a section list with one panel showing (docs/plans/querytabs.md, "Settings dialog"), and inside a
// panel a fixed label column, one control width, and the update status on one line with its links (#360). Measured in
// Chromium because the claims are about layout.
import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";
import "./app.css";
import type { UpdateState } from "../updates";
import type { AppSettings } from "./api";
import { BUILTIN_KINDS } from "./builtin-kinds";
import { registerKinds } from "./kinds";
import SettingsDialog from "./SettingsDialog.svelte";

const settings = {
  updateCheck: "startup",
  explorer: { showKindBadge: true, rowFont: "mono", groupByEngine: true },
  editor: { intellisense: true, keywordCase: null, autoRefreshOnDdl: true, warnUnknownNames: true, catalogSampleDocs: 100, maxRows: 100000 },
  tabs: { style: "grouped", restore: true },
  appearance: { textSize: 14 },
} as AppSettings;

// A desktop window: the default test viewport is phone-sized, which narrows the dialog.
beforeAll(() => page.viewport(1280, 800));

let mounted: Record<string, unknown> | undefined;
afterEach(() => {
  if (mounted) unmount(mounted);
  mounted = undefined;
  document.body.innerHTML = "";
});

function show(update: UpdateState | undefined, over: Record<string, unknown> = {}) {
  if (mounted) unmount(mounted);
  document.body.innerHTML = "";
  const props = {
    settings,
    update,
    onSave: vi.fn(async () => {}),
    onCheckNow: vi.fn(),
    onRestartToUpdate: vi.fn(),
    hasChangelog: true,
    onWhatsNew: vi.fn(),
    onExportConnections: vi.fn(async () => undefined),
    onImportConnections: vi.fn(async () => {}),
    onClose: vi.fn(),
    ...over,
  };
  mounted = mount(SettingsDialog, { target: document.body, props });
  flushSync();
  return { props, dialog: document.querySelector("dialog")! };
}

const tabs = () => [...document.querySelectorAll<HTMLButtonElement>('.sections [role="tab"]')];
const selected = () => tabs().filter((t) => t.getAttribute("aria-selected") === "true").map(text);
/** The one panel showing. */
const panel = () => {
  const shown = [...document.querySelectorAll<HTMLElement>('[role="tabpanel"]')].filter((p) => p.checkVisibility());
  expect(shown).toHaveLength(1);
  return shown[0];
};
/** Opens a section; the dialog remembers the last one, so tests never rely on which is open. */
function open(name: string) {
  tabs().find((t) => text(t) === name)!.click();
  flushSync();
  return panel();
}

const checkedAt = new Date(2026, 10, 9, 18, 28).getTime();
const upToDate: UpdateState = { kind: "upToDate", current: "0.2.157", checkedAt };
const rect = (el: Element) => el.getBoundingClientRect();
const text = (el: Element | null) => el!.textContent!.replace(/\s+/g, " ").trim();

describe("Settings dialog layout", () => {
  it("lists the sections, shows one panel, and names it by its section", () => {
    show(upToDate);
    expect(tabs().map(text)).toEqual(["General", "Explorer", "Editor", "Tabs"]);
    expect(document.querySelector('[role="tablist"]')!.getAttribute("aria-orientation")).toBe("vertical");
    for (const t of tabs()) {
      const p = open(text(t));
      expect(selected()).toEqual([text(t)]);
      expect([p.getAttribute("aria-labelledby"), t.getAttribute("aria-controls")]).toEqual([t.id, p.id]);
    }
  });

  it("moves through the sections with the arrow keys, and only the open one is a tab stop", async () => {
    show(upToDate);
    open("General");
    tabs()[0].focus();
    const steps = [["{ArrowDown}", "Explorer"], ["{End}", "Tabs"], ["{ArrowDown}", "General"], ["{ArrowUp}", "Tabs"], ["{Home}", "General"]];
    for (const [key, name] of steps) {
      await userEvent.keyboard(key);
      flushSync();
      expect(selected()).toEqual([name]);
      expect(text(document.activeElement)).toBe(name);
      expect(tabs().filter((t) => t.tabIndex === 0).map(text)).toEqual([name]);
    }
  });

  it("opens on the section last open, with focus on it", () => {
    show(upToDate);
    open("Explorer");
    show(upToDate);
    expect(selected()).toEqual(["Explorer"]);
    expect(text(document.activeElement)).toBe("Explorer");
  });

  it("keeps its size from one section to the next", () => {
    const { dialog } = show(upToDate);
    const sizes = ["General", "Explorer", "Editor", "Tabs"].map((n) => (open(n), [rect(dialog).width, rect(dialog).height].join()));
    expect(new Set(sizes).size).toBe(1);
    expect(Math.round(rect(dialog).width)).toBe(Math.round(1280 * 0.92));
  });

  it("keeps the buttons on screen in a small window", async () => {
    await page.viewport(800, 420);
    const { dialog } = show(upToDate);
    open("Editor");
    const save = [...dialog.querySelectorAll("button")].find((b) => text(b) === "Save")!;
    expect(rect(save).bottom).toBeLessThanOrEqual(420);
    expect(rect(dialog).right).toBeLessThanOrEqual(800);
    await page.viewport(1280, 800);
  });

  it("gives every row a left label, in one column, in the spec's order", () => {
    show(upToDate);
    const labels = ["General", "Explorer", "Editor"].map((name) => {
      const rows = [...open(name).querySelectorAll(".row")];
      const lefts = new Set(rows.map((r) => Math.round(rect(r.querySelector(":scope > .label")!).left)));
      const controlLefts = new Set(rows.map((r) => Math.round(rect(r.querySelector(":scope > .control")!).left)));
      expect([lefts.size, controlLefts.size]).toEqual([1, 1]);
      expect([...controlLefts][0] - [...lefts][0]).toBeGreaterThanOrEqual(150);
      return rows.map((r) => text(r.querySelector(":scope > .label")));
    });
    expect(labels).toEqual([
      ["Updates", "Check for updates", "Connections", "Text size"],
      ["Engine badges", "Group by engine", "Row font"],
      ["IntelliSense", "Refresh after DDL", "Unknown names", "Keyword case", "Row limit", "Cosmos sample size"],
    ]);
  });

  it("keeps Row limit and Cosmos sample size under a Results heading in Editor", () => {
    show(upToDate);
    const groups = [...open("Editor").querySelectorAll("section")];
    expect(groups.map((g) => [text(g.querySelector("h3")), g.querySelectorAll(".row").length])).toEqual([["Editor", 4], ["Results", 2]]);
  });

  it("gives every select and text input the same 240px width, with checkboxes on their left edge", () => {
    show(upToDate);
    const count = { fields: 0, boxes: 0 };
    for (const name of ["General", "Explorer", "Editor"]) {
      const p = open(name);
      const left = Math.round(rect(p.querySelector(".control")!).left);
      for (const f of p.querySelectorAll<HTMLElement>("select, input:not([type=checkbox])")) {
        count.fields++;
        expect([Math.round(rect(f).width), Math.round(rect(f).left)]).toEqual([240, left]);
      }
      for (const b of p.querySelectorAll("input[type=checkbox]")) {
        count.boxes++;
        expect(Math.abs(rect(b).left - left)).toBeLessThanOrEqual(1);
      }
    }
    expect(count).toEqual({ fields: 6, boxes: 5 });
  });

  it("saves changes made in more than one section, and nothing before Save", async () => {
    const { props, dialog } = show(upToDate);
    open("Explorer").querySelector<HTMLInputElement>("#s-badges")!.click();
    open("Editor").querySelector<HTMLInputElement>("#s-unknown")!.click();
    open("General");
    expect(props.onSave).not.toHaveBeenCalled();
    [...dialog.querySelectorAll("button")].find((b) => text(b) === "Save")!.click();
    await vi.waitFor(() => expect(props.onClose).toHaveBeenCalled());
    const saved = (props.onSave.mock.calls[0] as unknown as [AppSettings])[0];
    expect([saved.explorer.showKindBadge, saved.editor.warnUnknownNames]).toEqual([false, false]);
    expect(saved.editor.maxRows).toBe(100000);
  });

  it("shows why a save failed, whichever section is open", async () => {
    const { dialog } = show(upToDate, { onSave: vi.fn(async () => Promise.reject(new Error("disk full"))) });
    open("Explorer");
    [...dialog.querySelectorAll("button")].find((b) => text(b) === "Save")!.click();
    await vi.waitFor(() => expect(text(dialog.querySelector(".error"))).toBe("disk full"));
    expect(dialog.querySelector(".error")!.checkVisibility()).toBe(true);
  });

  it("uses the shorter checkbox descriptions", () => {
    const { dialog } = show(upToDate);
    expect([...dialog.querySelectorAll(".check")].map(text)).toEqual([
      "Show S, C, Sy badges on connections",
      "Keep each engine's connections together",
      "Complete names and show details on hover",
      "Refresh IntelliSense after CREATE, ALTER or DROP",
      "Warn before running",
      "Bring query tabs back when Panoptic starts",
    ]);
  });

  it("saves Group by engine (#385)", async () => {
    const { props, dialog } = show(upToDate);
    const box = dialog.querySelector<HTMLInputElement>("#s-group-engine")!;
    expect(box.checked).toBe(true);
    box.click();
    [...dialog.querySelectorAll("button")].find((b) => text(b) === "Save")!.click();
    await vi.waitFor(() => expect(props.onSave).toHaveBeenCalled());
    expect((props.onSave.mock.calls[0] as unknown as [AppSettings])[0].explorer).toMatchObject({ showKindBadge: true, groupByEngine: false });
  });

  it("offers text sizes from 12 to 18 px and saves a number", async () => {
    const { props, dialog } = show(upToDate);
    const select = open("General").querySelector<HTMLSelectElement>("#s-text-size")!;
    expect([...select.options].map(text)).toEqual(["12 px", "13 px", "14 px (default)", "15 px", "16 px", "17 px", "18 px"]);
    expect(text(select.selectedOptions[0])).toBe("14 px (default)");
    await userEvent.selectOptions(select, "16 px");
    expect(props.onSave).not.toHaveBeenCalled();
    [...dialog.querySelectorAll("button")].find((b) => text(b) === "Save")!.click();
    await vi.waitFor(() => expect(props.onSave).toHaveBeenCalled());
    expect((props.onSave.mock.calls[0] as unknown as [AppSettings])[0].appearance).toEqual({ textSize: 16 });
  });

  it("shows the update status and its links on one line", () => {
    show(upToDate);
    const row = open("General").querySelector(".row.updates")!;
    const status = row.querySelector(".status")!;
    // The time is in the user's locale: 18:28 in en-GB, 06:28 PM in en-US (headless Chromium's, and the longer one).
    const at = new Date(checkedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    expect(text(status)).toBe(`v0.2.157, up to date · checked ${at}`);
    const links = [...row.querySelectorAll("button.link")];
    expect(links.map(text)).toEqual(["Check now", "What's new"]);
    // One line: the status and both links share a top, and the links end at the control column's right edge.
    expect(new Set([status, ...links].map((e) => Math.round(rect(e).top))).size).toBe(1);
    expect(Math.round(rect(links[1]).right)).toBe(Math.round(rect(row.querySelector(".control")!).right));
    // The status fits beside its links: nothing ends in an ellipsis (#360).
    expect(status.scrollWidth).toBeLessThanOrEqual(status.clientWidth);
  });

  it("says Checking... while a check runs, and keeps the error text", () => {
    const { dialog, props } = show(upToDate);
    dialog.querySelector<HTMLButtonElement>(".updates button.link")!.click();
    expect(props.onCheckNow).toHaveBeenCalledOnce();
    show({ kind: "checking", current: "0.2.157" });
    expect(text(document.querySelector(".updates .status"))).toBe("Checking...");
    show({ kind: "error", current: "0.2.157", message: "offline" });
    expect(text(document.querySelector(".updates .status"))).toBe("Check failed: offline");
  });

  it("offers Restart now once an update is downloaded, and leaves Save and Check now where they were (#402)", async () => {
    const links = () => [...open("General").querySelectorAll<HTMLButtonElement>(".updates button.link")];
    const footer = () => [...document.querySelectorAll("footer button")].map(text);
    for (const kind of ["checking", "downloading"] as const) {
      show({ kind, current: "0.2.157", next: "0.2.158" } as UpdateState);
      expect(links().map(text)).toEqual(["Check now", "What's new"]);
    }
    const before = rect(links()[0]);
    const { props } = show({ kind: "ready", current: "0.2.157", next: "0.2.158", install: vi.fn(), onClose: true });
    expect(links().map(text)).toEqual(["Restart now", "Check now", "What's new"]);
    // A second click on Check now must not land on Restart now.
    expect(rect(links()[1]).left).toBe(before.left);
    expect(links()[1].disabled).toBe(true);
    expect(footer()).toEqual(["Cancel", "Save"]);
    const status = document.querySelector(".updates .status")!;
    expect(text(status)).toBe("v0.2.158 installs on close");
    // 924x577 is the default window at the largest text size.
    await page.viewport(924, 577);
    expect(status.scrollWidth).toBeLessThanOrEqual(status.clientWidth);
    await page.viewport(1280, 800);
    expect(props.onRestartToUpdate).not.toHaveBeenCalled();
    links()[0].click();
    expect(props.onRestartToUpdate).toHaveBeenCalledOnce();
    expect(props.onSave).not.toHaveBeenCalled();
  });

  it("offers Connections export and import as links", () => {
    const { dialog, props } = show(upToDate);
    const links = [...dialog.querySelectorAll<HTMLButtonElement>(".row.connections button.link")];
    expect(links.map(text)).toEqual(["Export to a file", "Import from a backup"]);
    links[0].click();
    links[1].click();
    expect(props.onExportConnections).toHaveBeenCalledOnce();
    expect(props.onImportConnections).toHaveBeenCalledOnce();
  });

  it("keeps helper text only on Connections, Text size, Row limit, Cosmos sample size and Reopen tabs", () => {
    const { dialog } = show(upToDate);
    const helped = [...dialog.querySelectorAll(".help")].map((h) => text(h.closest(".row")!.querySelector(".label")));
    expect(helped).toEqual(["Connections", "Text size", "Row limit", "Cosmos sample size", "Reopen tabs"]);
    expect(dialog.textContent).not.toContain("Checks GitHub Releases once each time");
    for (const h of dialog.querySelectorAll(".help")) expect(getComputedStyle(h).fontSize).toBe("12px");
  });

  it("has Save as its only filled button", () => {
    const { dialog } = show(upToDate);
    expect([...dialog.querySelectorAll("button.primary")].map(text)).toEqual(["Save"]);
  });

  describe("Tabs", () => {
    const radios = () => [...document.querySelectorAll<HTMLInputElement>('input[name="tab-style"]')];
    const checked = () => radios().filter((r) => r.checked).map((r) => r.value);
    const save = () => [...document.querySelectorAll("button")].find((b) => text(b) === "Save")!.click();
    /** Opens Tabs and waits for its panel, which loads on demand. */
    async function showTabs(style = "grouped", over: Record<string, unknown> = {}) {
      registerKinds(BUILTIN_KINDS);
      const shown = show(upToDate, { settings: { ...settings, tabs: { style, restore: true } }, ...over });
      open("Tabs");
      await vi.waitFor(() => expect(radios()).toHaveLength(4));
      flushSync();
      return shown;
    }
    const savedStyle = (props: { onSave: { mock: { calls: unknown[][] } } }) => (props.onSave.mock.calls[0] as [AppSettings])[0].tabs;

    it("offers the four styles in order, with the saved one chosen", async () => {
      await showTabs("engine");
      expect([...document.querySelectorAll('[role="radiogroup"] .name')].map(text)).toEqual([
        "Environment chip", "Engine badge + colour", "Two-line", "Grouped by environment Default",
      ]);
      expect(checked()).toEqual(["engine"]);
    });

    it("turns reopening tabs off on Save (#403)", async () => {
      const { props } = await showTabs();
      const box = document.querySelector<HTMLInputElement>("#s-restore-tabs")!;
      expect(box.checked).toBe(true);
      await userEvent.click(box);
      expect(props.onSave).not.toHaveBeenCalled();
      save();
      await vi.waitFor(() => expect(props.onSave).toHaveBeenCalled());
      expect(savedStyle(props)).toEqual({ style: "grouped", restore: false });
    });

    it("saves the style whose card was clicked, preview included", async () => {
      const { props } = await showTabs();
      // A real mouse press on the preview: it is inert, so the click must land on the card. Playwright's own click
      // refuses inert elements. The test page is an iframe, which may be scaled.
      const box = rect(document.querySelector('label:has([value="twoLine"]) .preview')!);
      const frame = window.frameElement!.getBoundingClientRect();
      const scale = frame.width / window.innerWidth;
      const at = { x: frame.left + (box.left + 100) * scale, y: frame.top + (box.top + 20) * scale, button: "left", clickCount: 1 };
      const session = cdp() as unknown as { send: (method: string, params: object) => Promise<unknown> };
      await session.send("Input.dispatchMouseEvent", { type: "mousePressed", ...at });
      await session.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...at });
      await vi.waitFor(() => expect(checked()).toEqual(["twoLine"]));
      expect(props.onSave).not.toHaveBeenCalled();
      save();
      await vi.waitFor(() => expect(props.onSave).toHaveBeenCalled());
      expect(savedStyle(props)).toEqual({ style: "twoLine", restore: true });
    });

    it("shows a newer version's style as grouped, and keeps it when something else is saved", async () => {
      const { props } = await showTabs("fromANewerVersion");
      expect(checked()).toEqual(["grouped"]);
      save();
      await vi.waitFor(() => expect(props.onSave).toHaveBeenCalled());
      expect(savedStyle(props)).toEqual({ style: "fromANewerVersion", restore: true });
    });

    it("previews each style with the real strip and toolbar, out of reach of keyboard and screen reader", async () => {
      await showTabs();
      const previews = [...document.querySelectorAll<HTMLElement>(".preview")];
      expect(previews.map((p) => [p.inert, p.getAttribute("aria-hidden")])).toEqual(Array(4).fill([true, "true"]));
      for (const p of previews) {
        expect(p.querySelectorAll('[role="tab"]').length).toBeGreaterThanOrEqual(4);
        expect(p.querySelector(".toolbar .endpoint")!.textContent).toContain("fabrikam-");
        // Scaled to fit: the strip and the toolbar both end inside the box.
        const box = rect(p);
        expect(Math.round(box.height)).toBe(92);
        for (const el of p.querySelectorAll('[role="tab"], .toolbar')) {
          expect(rect(el).right).toBeLessThanOrEqual(box.right + 1);
          expect(rect(el).bottom).toBeLessThanOrEqual(box.bottom + 1);
        }
      }
      expect(previews.map((p) => [p.querySelectorAll(".chip").length > 0, p.querySelectorAll(".where").length > 0, p.querySelectorAll(".env-label").length > 0])).toEqual([
        [true, false, false], [false, false, false], [false, true, false], [false, false, true],
      ]);
    });

    it("lays the cards out in two columns, and in one when the panel is narrow", async () => {
      await showTabs();
      const columns = () => new Set([...document.querySelectorAll('[role="radiogroup"] label')].map((l) => Math.round(rect(l).left))).size;
      expect(columns()).toBe(2);
      await page.viewport(1000, 800);
      expect(columns()).toBe(1);
      await page.viewport(1280, 800);
    });
  });

  it("shows no em or en dashes", () => {
    const { dialog } = show(upToDate);
    const dashes = new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`);
    expect(dialog.textContent).not.toMatch(dashes);
  });
});
