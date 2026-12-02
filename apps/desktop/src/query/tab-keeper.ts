// Keeps the open query tabs for the next start (#403): sends them to the sidecar, which writes them encrypted. Never on
// the keystroke path: a change only restarts a timer, and the text is read when it runs out.
import type { SavedTab } from "../sidecar-types.generated";

export const SAVE_DELAY_MS = 1000;
/** Typing that never pauses is saved this often. */
export const MAX_WAIT_MS = 10_000;
/** Closing and restarting wait this long for the last save. */
export const FLUSH_TIMEOUT_MS = 2000;
/** The sidecar's limits (TabStore.cs). */
export const MAX_TEXT = 1_000_000;
const MAX_TOTAL = 5_000_000;
const MAX_TABS = 500;

/** What is kept of a QueryTab. */
export interface KeptTab {
  id: string;
  title: string;
  text: string;
  target?: { nodeId: string; label: string };
  database?: string;
}

export interface TabKeeperHost {
  tabs: () => KeptTab[];
  /** False: the sidecar has the setting off and wrote nothing. */
  save: (tabs: SavedTab[]) => Promise<boolean>;
  /** The first failure after a success. */
  failed: (error: unknown) => void;
  /** Once for each tab that is over the limits, so will not come back. */
  tooLarge: (tab: KeptTab) => void;
}

export class TabKeeper {
  private on = false;
  private dirty = false;
  /** The state last seen by changed() or start(). */
  private key: string | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private waitingSince: number | undefined;
  private saving: Promise<void> | undefined;
  private failing = false;
  private readonly reported = new Set<string>();

  constructor(private readonly host: TabKeeperHost) {}

  /**
   * Starts keeping tabs: only once the saved ones have been read, or they would be written over. With the key of what
   * is already on disk nothing is written until it changes; without one, what is open now is saved.
   */
  start(key?: string): void {
    this.on = true;
    this.key = key;
    if (key === undefined) this.schedule();
  }

  stop(): void {
    this.on = false;
    this.dirty = false;
    this.cancelTimer();
  }

  /** The tabs may have changed; key is QueryWorkspace.keepKey. */
  changed(key: string): void {
    if (!this.on || key === this.key) return;
    this.key = key;
    this.schedule();
  }

  /** The engine is back: a save that failed meanwhile is tried again. */
  retry(): void {
    if (this.on && this.dirty) this.schedule();
  }

  /** Saves now if anything changed. Resolves to the ids of the tabs that will come back, none if that failed. */
  async flush(): Promise<Set<string>> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([this.write(), new Promise((r) => (timeout = setTimeout(r, FLUSH_TIMEOUT_MS)))]);
    clearTimeout(timeout);
    if (!this.on || this.dirty || this.saving) return new Set();
    return new Set(this.choose().kept.map((t) => t.id));
  }

  private schedule(): void {
    this.dirty = true;
    const now = Date.now();
    this.waitingSince ??= now;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.write(), Math.max(0, Math.min(SAVE_DELAY_MS, this.waitingSince + MAX_WAIT_MS - now)));
  }

  private cancelTimer(): void {
    clearTimeout(this.timer);
    this.waitingSince = undefined;
  }

  private async write(): Promise<void> {
    this.cancelTimer();
    // One at a time, so an older save can never land after a newer one.
    while (this.saving) await this.saving;
    if (!this.on || !this.dirty) return;
    this.dirty = false;
    this.saving = this.send().finally(() => (this.saving = undefined));
    await this.saving;
  }

  private async send(): Promise<void> {
    const { kept, left } = this.choose();
    for (const t of left) {
      if (this.reported.has(t.id)) continue;
      this.reported.add(t.id);
      this.host.tooLarge(t);
    }
    try {
      const written = await this.host.save(kept.map((t) => ({ title: t.title, text: t.text, nodeId: t.target?.nodeId ?? null, database: t.database ?? null })));
      if (!written) this.dirty = true;
      this.failing = false;
    } catch (e) {
      this.dirty = true;
      if (!this.failing) this.host.failed(e);
      this.failing = true;
    }
  }

  private choose(): { kept: KeptTab[]; left: KeptTab[] } {
    const kept: KeptTab[] = [];
    const left: KeptTab[] = [];
    let total = 0;
    for (const t of this.host.tabs()) {
      // Read once: the text comes out of the editor. A connected tab is called by its target, whatever it was before.
      const tab = { id: t.id, title: t.target?.label ?? t.title, text: t.text, target: t.target, database: t.database };
      if (!tab.target && !tab.text.trim()) continue;
      if (tab.text.length > MAX_TEXT || total + tab.text.length > MAX_TOTAL || kept.length >= MAX_TABS) left.push(tab);
      else {
        kept.push(tab);
        total += tab.text.length;
      }
    }
    return { kept, left };
  }
}
