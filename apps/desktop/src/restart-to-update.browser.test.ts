// Restart now in Settings, in the whole app on the preview's fake sidecar (#402): it asks first when query text would be
// lost, over the open dialog, and Cancel leaves everything as it was. Tabs that are kept for the next start (#403) are
// not lost, so it saves them and asks nothing.
import { unmount } from "svelte";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import "./app/app.css";
import { mountApp } from "./preview/app";
import { fake } from "./preview/fake-sidecar";
import type { UpdateState } from "./updates";

const install = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("./updates", () => ({
  currentVersion: async () => "0.2.157",
  installPendingUpdate: async () => false,
  createUpdateChecker: (onState: (s: UpdateState) => void) => async () =>
    onState({ kind: "ready", current: "0.2.157", next: "0.2.158", install, onClose: true }),
}));

beforeAll(() => page.viewport(1280, 800));

let mounted: Record<string, unknown> | undefined;
afterEach(() => {
  if (mounted) unmount(mounted);
  mounted = undefined;
  document.body.innerHTML = "";
  install.mockClear();
  fake.tabs = [];
});

const dialogs = () => [...document.querySelectorAll("dialog")].map((d) => d.querySelector("h2")!.textContent);

it("saves the tabs, then restarts without asking", async () => {
  mounted = await mountApp("query");
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "General" }));
  await userEvent.click(page.getByRole("button", { name: "Check now" }));
  // Whatever the last second's saves did, the text is safe by the time the installer runs.
  let atInstall: string[] = [];
  install.mockImplementationOnce(async () => void (atInstall = fake.tabs.map((t) => t.text)));
  await userEvent.click(page.elementLocator(document.querySelector("dialog")!).getByRole("button", { name: "Restart now" }));
  await vi.waitFor(() => expect(install).toHaveBeenCalledOnce());
  expect(atInstall).toEqual([expect.stringContaining("SELECT TOP (1000)")]);
  expect(dialogs()).toEqual(["Settings"]);
});

it("asks over Settings before closing a tab that is not kept, and Cancel keeps both", async () => {
  mounted = await mountApp("query");
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "Tabs" }));
  await userEvent.click(page.getByLabelText("Bring query tabs back when Panoptic starts"));
  await userEvent.click(page.getByRole("button", { name: "Save", exact: true }));
  await vi.waitFor(() => expect(dialogs()).toEqual([]));
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "General" }));
  await userEvent.click(page.getByRole("button", { name: "Check now" }));
  const restart = page.elementLocator(document.querySelector("dialog")!).getByRole("button", { name: "Restart now" });
  expect(install).not.toHaveBeenCalled();

  await userEvent.click(restart);
  await vi.waitFor(() => expect(dialogs()).toContain("Restart to update?"));
  expect(install).not.toHaveBeenCalled();
  // Real clicks: they fail if Settings covers the question.
  const question = page.elementLocator([...document.querySelectorAll("dialog")].find((d) => d.textContent!.includes("Restart to update?"))!);
  await userEvent.click(question.getByRole("button", { name: "Cancel" }));
  expect(dialogs()).toEqual(["Settings"]);
  expect(document.querySelectorAll(".strip [role=tab], .tabs [role=tab]").length).toBeGreaterThan(0);
  expect(install).not.toHaveBeenCalled();

  await userEvent.click(restart);
  await vi.waitFor(() => expect(dialogs()).toContain("Restart to update?"));
  const again = page.elementLocator([...document.querySelectorAll("dialog")].find((d) => d.textContent!.includes("Restart to update?"))!);
  await userEvent.click(again.getByRole("button", { name: "Restart", exact: true }));
  await vi.waitFor(() => expect(install).toHaveBeenCalledOnce());
});

it("restarts straight away when there is nothing to lose", async () => {
  mounted = await mountApp("environment");
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "General" }));
  await userEvent.click(page.getByRole("button", { name: "Check now" }));
  await userEvent.click(page.elementLocator(document.querySelector("dialog")!).getByRole("button", { name: "Restart now" }));
  await vi.waitFor(() => expect(install).toHaveBeenCalledOnce());
  expect(dialogs()).toEqual(["Settings"]);
});
