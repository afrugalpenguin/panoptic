import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyTextSize, rememberedTextSize, TEXT_SIZES } from "./text-size";

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
});

describe("text size", () => {
  it("offers 12 to 18 px", () => expect(TEXT_SIZES).toEqual([12, 13, 14, 15, 16, 17, 18]));

  it("zooms so the 13 px body text shows at the size", async () => {
    const zoom = vi.fn(async (_: number) => {});
    await applyTextSize(13, zoom);
    await applyTextSize(18, zoom);
    expect(zoom.mock.calls.map(([z]) => z * 13)).toEqual([13, 18]);
  });

  it("is 14 px until one has been applied, then the last one, for the next start's first paint", async () => {
    expect(rememberedTextSize()).toBe(14);
    await applyTextSize(16, async () => {});
    expect(rememberedTextSize()).toBe(16);
  });

  it("ignores a remembered value that is not a size", () => {
    for (const bad of ["", "big", "200", "0", "-14", "14.5"]) {
      store.set("panoptic.textSize", bad);
      expect(rememberedTextSize()).toBe(14);
    }
  });

  it("falls back to the default for a size out of range, so the window can never become unusable", async () => {
    const zoom = vi.fn(async (_: number) => {});
    await applyTextSize(400, zoom);
    expect(zoom).toHaveBeenCalledWith(14 / 13);
  });

  it("never rejects: a failed zoom must not stop start-up", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(applyTextSize(15, () => Promise.reject(new Error("no webview")))).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
    vi.stubGlobal("localStorage", undefined);
    expect(rememberedTextSize()).toBe(14);
    await applyTextSize(15, async () => {});
  });
});
