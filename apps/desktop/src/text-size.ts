// Text size (docs/design-tokens.md, "Text size"): the whole webview is zoomed, so text, rows, icons and the SQL editor
// keep their proportions and no component needs to know.
import { getCurrentWebview } from "@tauri-apps/api/webview";

/** --fs-md, the body text's size in app.css, which the setting is expressed in. */
const BODY_PX = 13;
export const DEFAULT_TEXT_SIZE = 14;
/** As the sidecar accepts (AppearanceSettings). */
export const TEXT_SIZES = [12, 13, 14, 15, 16, 17, 18];
const KEY = "panoptic.textSize";

const valid = (size: number) => (TEXT_SIZES.includes(size) ? size : DEFAULT_TEXT_SIZE);

/**
 * The size last applied. The setting itself comes from the sidecar, well after the first paint; starting on this one
 * keeps the window from resizing its contents on every launch.
 */
export function rememberedTextSize(): number {
  try {
    return valid(Number(localStorage.getItem(KEY) ?? DEFAULT_TEXT_SIZE));
  } catch {
    return DEFAULT_TEXT_SIZE;
  }
}

/** Never rejects: at worst the app shows at the size it had. */
export async function applyTextSize(size: number, setZoom: (factor: number) => Promise<void> = (f) => getCurrentWebview().setZoom(f)): Promise<void> {
  try {
    await setZoom(valid(size) / BODY_PX);
  } catch (e) {
    console.warn("Setting the text size failed:", e);
    return;
  }
  try {
    localStorage.setItem(KEY, String(valid(size)));
  } catch {}
}
