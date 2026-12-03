import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SavedTab } from "../sidecar-types.generated";
import { FLUSH_TIMEOUT_MS, MAX_TEXT, MAX_WAIT_MS, SAVE_DELAY_MS, TabKeeper, type KeptTab } from "./tab-keeper";

const tab = (id: string, text = `SELECT '${id}'`, over: Partial<KeptTab> = {}): KeptTab => ({ id, title: id, text, target: { nodeId: "conn:c1", label: id }, database: undefined, ...over });

function setup(open: KeptTab[]) {
  const tabs = { open };
  const save = vi.fn(async (_: SavedTab[]) => true);
  const failed = vi.fn();
  const tooLarge = vi.fn();
  const keeper = new TabKeeper({ tabs: () => tabs.open, save, failed, tooLarge });
  const saved = () => save.mock.calls.map(([t]) => t.map((s) => s.text));
  return { keeper, tabs, save, failed, tooLarge, saved };
}

describe("TabKeeper (#403)", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("saves once, a moment after the last change", async () => {
    const { keeper, tabs, save, saved } = setup([tab("a")]);
    keeper.start("0");
    for (let i = 1; i <= 5; i++) {
      tabs.open = [tab("a", `SELECT ${i}`)];
      keeper.changed(String(i));
      await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS - 1);
    }
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(saved()).toEqual([["SELECT 5"]]);
  });

  it("saves during typing that never pauses", async () => {
    const { keeper, save } = setup([tab("a")]);
    keeper.start("0");
    for (let t = 0, i = 1; t <= MAX_WAIT_MS; t += 500) {
      keeper.changed(String(i++));
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(save).toHaveBeenCalledOnce();
  });

  it("never writes before it is started, or when nothing changed since", async () => {
    const { keeper, save } = setup([tab("a")]);
    keeper.changed("1");
    await keeper.flush();
    keeper.start("1");
    keeper.changed("1");
    await vi.advanceTimersByTimeAsync(MAX_WAIT_MS);
    await keeper.flush();
    expect(save).not.toHaveBeenCalled();
  });

  it("started without a baseline, saves what is open already", async () => {
    const { keeper, saved } = setup([tab("a")]);
    keeper.start();
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(saved()).toEqual([["SELECT 'a'"]]);
  });

  it("keeps the node and the picker's database, and leaves out an unconnected tab with nothing in it", async () => {
    const { keeper, save } = setup([tab("a", "", { database: "Sales" }), tab("Query 1", " \n", { target: undefined }), tab("Query 2", "x", { target: undefined })]);
    keeper.start();
    await keeper.flush();
    expect(save.mock.calls[0][0]).toEqual([
      { title: "a", text: "", nodeId: "conn:c1", database: "Sales" },
      { title: "Query 2", text: "x", nodeId: null, database: null },
    ]);
  });

  it("names a tab connected since it was opened by its connection", async () => {
    const { keeper, save } = setup([tab("a", "x", { title: "Query 1", target: { nodeId: "conn:c1", label: "Orders" } })]);
    keeper.start();
    await keeper.flush();
    expect(save.mock.calls[0][0][0].title).toBe("Orders");
  });

  it("flush saves at once and says which tabs are safe", async () => {
    const { keeper, save } = setup([tab("a"), tab("b")]);
    keeper.start("0");
    expect([...(await keeper.flush())]).toEqual(["a", "b"]);
    expect(save).not.toHaveBeenCalled();
    keeper.changed("1");
    expect([...(await keeper.flush())]).toEqual(["a", "b"]);
    expect(save).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(MAX_WAIT_MS);
    expect(save).toHaveBeenCalledOnce();
  });

  it("one save at a time: a change during one is saved after it", async () => {
    const { keeper, tabs, save, saved } = setup([tab("a", "1")]);
    let finish!: (ok: boolean) => void;
    save.mockImplementationOnce(() => new Promise((r) => (finish = r)));
    keeper.start("0");
    keeper.changed("1");
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    tabs.open = [tab("a", "2")];
    keeper.changed("2");
    const flushed = keeper.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(saved()).toEqual([["1"]]);
    finish(true);
    expect([...(await flushed)]).toEqual(["a"]);
    expect(saved()).toEqual([["1"], ["2"]]);
  });

  it("reports a failure once, calls nothing safe, and tries again when the engine is back", async () => {
    const { keeper, save, failed } = setup([tab("a")]);
    save.mockRejectedValue(new Error("disk full"));
    keeper.start("0");
    keeper.changed("1");
    expect((await keeper.flush()).size).toBe(0);
    keeper.changed("2");
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(failed).toHaveBeenCalledOnce();
    save.mockResolvedValue(true);
    keeper.retry();
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect((await keeper.flush()).has("a")).toBe(true);
    expect(save).toHaveBeenCalledTimes(3);
  });

  it("does not hold up closing when the engine does not answer", async () => {
    const { keeper, save } = setup([tab("a")]);
    save.mockImplementation(() => new Promise(() => {}));
    keeper.start("0");
    keeper.changed("1");
    const flushed = keeper.flush();
    await vi.advanceTimersByTimeAsync(FLUSH_TIMEOUT_MS);
    expect((await flushed).size).toBe(0);
  });

  it("stopped, writes nothing and calls nothing safe", async () => {
    const { keeper, save } = setup([tab("a")]);
    keeper.start("0");
    keeper.changed("1");
    keeper.stop();
    await vi.advanceTimersByTimeAsync(MAX_WAIT_MS);
    expect((await keeper.flush()).size).toBe(0);
    expect(save).not.toHaveBeenCalled();
  });

  it("leaves out a script that is too large, says so once, and keeps the others", async () => {
    const big = tab("big", "x".repeat(MAX_TEXT + 1));
    const { keeper, saved, tooLarge } = setup([big, tab("a")]);
    keeper.start();
    expect([...(await keeper.flush())]).toEqual(["a"]);
    keeper.changed("2");
    await keeper.flush();
    expect(saved()).toEqual([["SELECT 'a'"], ["SELECT 'a'"]]);
    expect(tooLarge.mock.calls).toEqual([[big]]);
  });

  it("stays within the total the engine accepts", async () => {
    const { keeper, save } = setup(Array.from({ length: 7 }, (_, i) => tab(`t${i}`, "x".repeat(MAX_TEXT))));
    keeper.start();
    expect((await keeper.flush()).size).toBe(5);
    expect(save.mock.calls[0][0]).toHaveLength(5);
  });
});
