// Messages and errors can be selected with the mouse, copied with Ctrl+C, and copied from a right-click menu (#392).
// Real mouse and keyboard input in headless Chromium: whether text can be dragged over is the browser's decision.
import { flushSync, mount, unmount } from "svelte";
import { cdp, userEvent } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../app/app.css";
import StatusBar from "../app/StatusBar.svelte";
import Messages from "./Messages.svelte";
import QueryToolbar from "./QueryToolbar.svelte";
import { QueryWorkspace, type QueryMessage } from "./store.svelte";

// Synthetic names only.
const target = {
  nodeId: "conn:c1/db:Orders", label: "Orders", connection: "sql-dev", readOnly: false, language: "sql" as const,
  capabilities: { databasePicker: false, unknownNameWarnings: false, ddlRefresh: false },
  scope: { connection: "conn:c1", database: "Orders", label: "Orders", connectionLabel: "sql-dev" },
};
const placed: QueryMessage = { id: 1, kind: "error", text: "Line 1: Invalid object name 'Ordres'.", elapsedMs: 20, at: { start: 0, end: 3 } };
const info: QueryMessage = { id: 2, kind: "info", text: "(3 rows affected)", elapsedMs: 30 };
const plain: QueryMessage = { id: 3, kind: "error", text: "Login failed for user 'reader'.", elapsedMs: 40 };

const session = cdp() as unknown as { send: (method: string, params: object) => Promise<unknown> };
const mouse = (type: string, x: number, y: number, over = {}) => session.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: 1, clickCount: 1, ...over });

let mounted: Record<string, unknown> | undefined;
let host: HTMLElement;
let writeText: ReturnType<typeof vi.fn>;
beforeEach(() => {
  writeText = vi.fn(async () => {});
  vi.spyOn(navigator.clipboard, "writeText").mockImplementation(writeText as unknown as (t: string) => Promise<void>);
  host = document.createElement("div");
  host.style.cssText = "width: 400px; height: 200px;";
  document.body.append(host);
});
afterEach(() => {
  if (mounted) unmount(mounted);
  mounted = undefined;
  getSelection()?.removeAllRanges();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function show(messages: QueryMessage[], error?: string) {
  const onReveal = vi.fn();
  mounted = mount(Messages, { target: host, props: { messages, error, onReveal } });
  flushSync();
  return { onReveal };
}
const row = (text: string) => [...host.querySelectorAll<HTMLElement>(".message")].find((r) => r.textContent!.includes(text))!;

/** Where a row's text starts and ends on screen. */
function ends(text: string) {
  const node = [...row(text).childNodes].find((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.includes(text))!;
  const range = document.createRange();
  range.selectNodeContents(node);
  const rects = [...range.getClientRects()].filter((r) => r.width > 0);
  const [first, last] = [rects[0], rects.at(-1)!];
  return { from: [first.left + 0.5, first.top + first.height / 2] as const, to: [last.right + 3, last.top + last.height / 2] as const };
}
async function drag(from: readonly [number, number], to: readonly [number, number]) {
  await mouse("mousePressed", ...from);
  await mouse("mouseMoved", (from[0] + to[0]) / 2, (from[1] + to[1]) / 2);
  await mouse("mouseMoved", ...to);
  await mouse("mouseReleased", ...to, { buttons: 0 });
}
/** What Ctrl+C puts on the clipboard. */
async function ctrlC(): Promise<string | undefined> {
  let copied: string | undefined;
  const on = () => (copied = getSelection()!.toString());
  document.addEventListener("copy", on, { once: true });
  await userEvent.keyboard("{Control>}c{/Control}");
  document.removeEventListener("copy", on);
  return copied?.replace(/\r\n/g, "\n").trim();
}
function rightClick(el: Element) {
  const e = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 20, clientY: 20 });
  el.dispatchEvent(e);
  flushSync();
  return e;
}
const menuItems = () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];

describe("Messages", () => {
  it.each([["an error with a place", placed], ["an info message", info], ["an error without a place", plain]])("%s can be dragged over and copied, without its time", async (_, m) => {
    const { onReveal } = show([placed, info, plain]);
    const { from, to } = ends(m.text);
    await drag(from, to);
    expect(await ctrlC()).toBe(m.text);
    expect(onReveal).not.toHaveBeenCalled();
  });

  it("copies several messages dragged over together, one per line", async () => {
    show([placed, info, plain]);
    await drag(ends(placed.text).from, ends(plain.text).to);
    expect((await ctrlC())!.split(/\n+/)).toEqual([placed.text, info.text, plain.text]);
  });

  it("still moves to an error's place on a click, Enter or Space", async () => {
    const { onReveal } = show([placed]);
    const [x, y] = ends(placed.text).from;
    await mouse("mousePressed", x + 20, y);
    await mouse("mouseReleased", x + 20, y, { buttons: 0 });
    expect(onReveal).toHaveBeenCalledTimes(1);
    row(placed.text).focus();
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard(" ");
    expect(onReveal).toHaveBeenCalledTimes(3);
    expect(onReveal).toHaveBeenLastCalledWith(placed);
  });

  it("offers Copy on right-click: the message under the pointer when nothing is selected", () => {
    const { onReveal } = show([placed, info], undefined);
    for (const m of [placed, info]) {
      expect(rightClick(row(m.text)).defaultPrevented).toBe(true);
      expect(menuItems().map((i) => i.textContent)).toEqual(["Copy"]);
      menuItems()[0].click();
      flushSync();
      expect(writeText).toHaveBeenLastCalledWith(m.text);
      expect(menuItems()).toHaveLength(0);
    }
    expect(onReveal).not.toHaveBeenCalled();
  });

  it("copies the selection from the menu when there is one", async () => {
    show([placed, info, plain]);
    await drag(ends(placed.text).from, ends(info.text).to);
    rightClick(row(info.text));
    menuItems()[0].click();
    expect((writeText.mock.calls[0][0] as string).trim().split(/\s*\n+/)).toEqual([placed.text, info.text]);
  });

  it("offers Copy on an error that came without a message", () => {
    show([], "The database engine stopped.");
    rightClick(row("The database engine stopped."));
    menuItems()[0].click();
    expect(writeText).toHaveBeenCalledWith("The database engine stopped.");
  });
});

describe("other errors", () => {
  it("offers Copy on the toolbar's errors whose detail is only a tooltip", () => {
    const workspace = new QueryWorkspace({ executeQuery: async () => ({}) as never, cancelQuery: async () => true });
    const tab = workspace.open(target, "");
    tab.databasesError = "permission denied";
    tab.catalogError = "login timed out";
    mounted = mount(QueryToolbar, { target: host, props: { tab, workspace, elapsed: 0, onRun: () => {} } });
    flushSync();
    for (const [selector, text] of [[".databases-error", "Could not list databases: permission denied"], [".link", "login timed out"]]) {
      rightClick(host.querySelector(selector)!);
      menuItems()[0].click();
      flushSync();
      expect(writeText).toHaveBeenLastCalledWith(text);
    }
    // No error, nothing to copy.
    tab.catalogError = undefined;
    flushSync();
    rightClick(host.querySelector(".link")!);
    expect(menuItems()).toHaveLength(0);
  });

  it("lets the status bar's errors be selected", () => {
    const lastLoad = { id: "x", label: "Orders", count: 0, ms: 0, error: "connection refused" };
    const props = { sidecar: "connected" as const, sidecarText: "", inFlight: undefined, lastLoad, startup: "", problems: 0 };
    const none = () => {};
    const update = { kind: "installFailed" as const, current: "0.2.1", next: "0.2.2", message: "no space" };
    mounted = mount(StatusBar, { target: host, props: { ...props, update: update as never, onRestartToUpdate: none, onOpenProblems: none, onCancelLoad: none, onSettings: none } });
    const errors = [...host.querySelectorAll(".bad")];
    expect(errors.map((e) => [e.textContent, getComputedStyle(e).userSelect])).toEqual([["Orders: connection refused", "text"], ["Update failed: no space", "text"]]);
  });
});
