// Wording for ConfirmDialog (docs/explorer-ux.md, "Destructive actions").

export interface ConfirmText {
  title: string;
  /** One line. */
  body: string;
  /** The destructive button's label. */
  action: string;
}

/** count: the environment's connections; ignored for a connection. */
export function confirmText(kind: "environment" | "connection", name: string, count: number): ConfirmText {
  if (kind === "connection") return { title: "Remove connection", body: `Remove "${name}" from Panoptic?`, action: "Remove" };
  const body =
    count === 0 ? `Delete "${name}"? It has no connections.` : `Delete "${name}" and its ${count} connection${count === 1 ? "" : "s"}?`;
  return { title: "Delete environment", body, action: "Delete" };
}

/**
 * Restarting into an update stops queries, and loses the text of tabs that are not kept for the next start (#402, #403).
 * The question to ask first, or undefined when there is nothing to lose.
 */
export function restartText(tabs: { text: string; running: boolean; saving: boolean; kept: boolean }[]): ConfirmText | undefined {
  const written = tabs.filter((t) => !t.kept && t.text.trim()).length;
  const running = tabs.some((t) => t.running || t.saving);
  if (!written && !running) return undefined;
  const closes = written === 1 ? "closes 1 query tab, and its SQL is not saved" : `closes ${written} query tabs, and their SQL is not saved`;
  const body = !running
    ? `Restarting ${closes}.`
    : `A query is still running. Restarting stops it${written ? ` and ${closes}` : ""}.`;
  return { title: "Restart to update?", body, action: "Restart" };
}

/**
 * Read-only is an environment's setting, so moving a connection out of a read-only environment (into a writable one
 * or none) quietly lifts the guard. The question to ask first, or undefined when the move needs no asking.
 */
export function readOnlyMoveText(
  connection: string,
  from: { name: string; readOnly: boolean } | undefined,
  to: { name: string; readOnly: boolean } | undefined,
): ConfirmText | undefined {
  if (!from?.readOnly || to?.readOnly) return undefined;
  const body = to
    ? `Move "${connection}" from ${from.name} to ${to.name}? ${from.name} is read-only and ${to.name} is not, so its queries will no longer be rolled back.`
    : `Move "${connection}" out of ${from.name}? ${from.name} is read-only, so its queries will no longer be rolled back.`;
  return { title: "Leave read-only", body, action: "Move" };
}
