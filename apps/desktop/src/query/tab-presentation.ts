// How query tabs read (docs/plans/querytabs.md): titles, what tells two alike tabs apart, and their environment
// segments. Pure, and computed when the tabs, the config or the tree's order change; the tab strip only reads the result.
import { textOn } from "../app/env-pane";
import { kindBadge, type KindBadge } from "../app/kinds";
import type { LabelSegments } from "../app/labels";

export interface TabStyleSpec {
  /** When a tab carries its engine's badge; collision: only where it tells alike tabs apart. */
  engineBadge: "always" | "never" | "collision";
}

/** The only place that knows the presets. Grouped by environment is the only one so far. */
export function resolveTabStyle(): TabStyleSpec {
  return { engineBadge: "collision" };
}

export interface TabInput {
  id: string;
  title: string;
  /** Unique among connected tabs: the last resort for telling two apart. */
  counter: number;
  /** The environment's node id, name and colour; absent for a connection in no environment. */
  envId?: string;
  envName?: string;
  envColor?: string;
  kind: string;
  host: LabelSegments;
}

export interface TabPresentation {
  envId?: string;
  envName: string;
  /** A CSS colour: the environment's, or the muted text colour without one. */
  envColor: string;
  /** Text on a solid envColor. */
  envOnColor: string;
  badge: KindBadge;
  host: LabelSegments;
  title: string;
  showBadge: boolean;
  /** Dim text after the title, where title and badge do not tell the tab from another. */
  disambiguator?: string;
}

export interface TabSegment {
  key: string;
  /** Undefined for the tabs that belong to no connection: unconnected queries, Problems, What's new. */
  envName?: string;
  envColor?: string;
  envOnColor?: string;
  tabIds: string[];
}

/** The tree's name for connections in no environment. */
const UNGROUPED = "Ungrouped";

function groupBy<T>(items: T[], key: (item: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const group = groups.get(k);
    if (group) group.push(item);
    else groups.set(k, [item]);
  }
  return [...groups.values()];
}

/**
 * Presentations by tab id. Tabs with one environment and title are told apart by engine badge, then host, then
 * counter, each added only to the tabs the ones before it leave alike.
 */
export function presentTabs(tabs: TabInput[], spec: TabStyleSpec): Map<string, TabPresentation> {
  const result = new Map<string, TabPresentation>();
  for (const alike of groupBy(tabs, (t) => JSON.stringify([t.envId, t.title]))) {
    const byKind = groupBy(alike, (t) => t.kind);
    const showBadge = spec.engineBadge === "always" || (spec.engineBadge === "collision" && byKind.length > 1);
    for (const sameBadge of showBadge ? byKind : [alike]) {
      const byHost = groupBy(sameBadge, (t) => t.host.core);
      for (const sameHost of byHost) {
        for (const t of sameHost) {
          const extra = [...(byHost.length > 1 ? [t.host.core] : []), ...(sameHost.length > 1 ? [String(t.counter)] : [])];
          result.set(t.id, {
            envId: t.envId,
            envName: t.envName ?? UNGROUPED,
            envColor: t.envColor ?? "var(--text-muted)",
            envOnColor: t.envColor ? textOn(t.envColor) : "var(--bg)",
            badge: kindBadge(t.kind),
            host: t.host,
            title: t.title,
            showBadge,
            disambiguator: extra.length ? extra.join(" · ") : undefined,
          });
        }
      }
    }
  }
  return result;
}

/**
 * The tab strip's segments: environments in the tree's order (envOrder: node ids), then any it lacks, then Ungrouped,
 * then the tabs with no presentation. Tabs keep their open order within one.
 */
export function segmentTabs(tabIds: string[], presentations: Map<string, TabPresentation>, envOrder: string[]): TabSegment[] {
  const keyOf = (id: string) => {
    const p = presentations.get(id);
    return p ? `env|${p.envId ?? ""}` : "other";
  };
  const rank = (s: TabSegment) => {
    const p = presentations.get(s.tabIds[0]);
    if (!p) return envOrder.length + 2;
    if (p.envId === undefined) return envOrder.length + 1;
    const at = envOrder.indexOf(p.envId);
    return at < 0 ? envOrder.length : at;
  };
  return groupBy(tabIds, keyOf)
    .map((ids): TabSegment => {
      const p = presentations.get(ids[0]);
      const look = p && { envName: p.envName, envColor: p.envColor, envOnColor: p.envOnColor };
      return { key: keyOf(ids[0]), ...look, tabIds: ids };
    })
    .sort((a, b) => rank(a) - rank(b));
}
