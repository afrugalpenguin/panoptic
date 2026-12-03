// A stored procedure's right-click menu (#406), in the whole app on the preview's fake sidecar.
import { unmount } from "svelte";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import "./app/app.css";
import { mountApp } from "./preview/app";

beforeAll(() => page.viewport(1280, 800));

let mounted: Record<string, unknown> | undefined;
afterEach(() => {
  if (mounted) unmount(mounted);
  mounted = undefined;
  document.body.innerHTML = "";
});

const items = () => [...document.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitem"]')];

it("offers SSMS's scripts, and opens the chosen one in a tab named after the procedure without running it", async () => {
  mounted = await mountApp("procedure");
  await vi.waitFor(() => expect(items().length).toBeGreaterThan(0));
  expect(items().map((b) => b.textContent)).toEqual([
    "New query (Ctrl+N)",
    "Script as CREATE",
    "Script as ALTER",
    "Script as DROP",
    "Script as DROP and CREATE",
    "Script as EXECUTE",
    "Refresh",
    "Copy name",
  ]);

  items()[2].click();
  const line = () => document.querySelector(".workspace .view-line")?.textContent?.replace(/ /g, " ");
  await vi.waitFor(() => expect(line()).toBe("-- scriptAlter"), { timeout: 10_000 });
  expect(document.querySelector('.tabs [role="tab"]')!.getAttribute("aria-label")).toContain("dbo.usp_Settle");
  // Longer than the fake takes to answer a run.
  await new Promise((r) => setTimeout(r, 300));
  expect([...document.querySelectorAll(".result-tabs button")].map((b) => b.textContent!.trim())).toEqual(["Messages"]);
}, 30_000);
