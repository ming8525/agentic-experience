/** The app written whole (`writeApp`): its parts held to the saved definition's checks, then its surfaces made. */

import { sentenceOf } from "@agentic-workspace/a2ui/express.js";
import { catalogsDrawn } from "@agentic-workspace/app-agent/answer-catalog.js";
import {
  checkCatalogs, checkGuidance, checkIntent, checkStarters, checkTitle, MAX_OPEN_SURFACES, MAX_SURFACES, tooManyOpen, type AppCatalogName,
  type SavedSurface,
} from "@agentic-workspace/definition/app-definition.js";
import { layoutKeys, surfacesKept } from "@agentic-workspace/definition/layout.js";
import { BUILD_PLAN_LABEL, checkAgainstPlan, PROPOSE_PLAN_TOOL } from "./builder-plan.js";
import { WRITE_APP_TOOL } from "./builder-prompt.js";
import type { BuilderTurn } from "./builder-agent.js";
import { NO_MAP, surfaceEntries, type BuilderContext, type Submission } from "./builder-context.js";
import type { createSurfaceDrafting } from "./builder-surfaces.js";

/** The parts of an app written whole, each held to the saved definition's checks. */
function checkParts(value: unknown) {
  const args = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const title = checkTitle(args["title"]);
  if (!title) throw new Error("title is empty; give the app a few words.");
  return {
    title,
    intent: checkIntent(args["intent"]),
    guidance: checkGuidance(args["guidance"] ?? ""),
    catalogs: checkCatalogs(args["catalogs"] ?? []),
    starters: checkStarters(args["starters"] ?? []),
  };
}

/** A surface is made with the app's catalogs and opens only with them: one it draws with stays while it does. */
export function checkDrawnWith(catalogs: readonly AppCatalogName[], surfaces: readonly SavedSurface[], advice: string): void {
  const leftOut = surfaces.flatMap((surface) => {
    const missing = catalogsDrawn(surface.ui).filter((name) => !catalogs.includes(name));
    return missing.length > 0 ? [`surface "${surface.key}" draws with ${missing.join(", ")}`] : [];
  });
  if (leftOut.length > 0) throw new Error(`catalogs leaves out what the app's surfaces draw with: ${leftOut.join("; ")}. ${advice}`);
}

/** Writes the app whole over the builder's draft, its surfaces made by `draftSurfaces`. */
export function createWriteWhole(context: BuilderContext, draftSurfaces: ReturnType<typeof createSurfaceDrafting>["draftSurfaces"]) {
  const { draft, written, surfaceKeys } = context;

  /**
   * Writes the app whole for the open map, `sourceMap` when the turn began: its parts, then the app's surfaces it keeps,
   * at once, so the Design view opens it; then each new or changed surface as it is made. Says what was written, and why
   * one was not made; refused, writes nothing.
   */
  async function writeWhole(args: unknown, sourceMap: string | undefined, submission: Submission, plan: BuilderTurn["plan"]): Promise<string> {
    const map = draft.map();
    if (!map) return `${WRITE_APP_TOOL} was refused: ${NO_MAP}`;
    const now = draft.get();
    const own = written() && now.writtenFor === map.itemId ? now.surfaces : [];
    let entries = surfaceEntries(args);
    const planned = !written();
    // A new app is written only from the plan the author built: its surfaces, by name, in its order, where it put them.
    if (planned) {
      try {
        if (!plan) throw new Error(`a new app is written only from a plan the author built: propose one with ${PROPOSE_PLAN_TOOL}, and write it once they click ${BUILD_PLAN_LABEL}.`);
        if (!plan.built) throw new Error(`the author has not built the latest plan (${plan.plan.id}): wait for them to click ${BUILD_PLAN_LABEL} on its card, or propose a changed plan with ${PROPOSE_PLAN_TOOL}.`);
        if (plan.plan.mapId !== map.itemId) throw new Error(`the plan built (${plan.plan.id}) was made for another web map; propose one for this map with ${PROPOSE_PLAN_TOOL}.`);
        if (entries.some(({ key }) => key !== undefined)) throw new Error("a new app has no surfaces to keep by key: give each of the plan's surfaces its name and instructions.");
        checkAgainstPlan(plan.plan, entries.map(({ name }) => name));
      } catch (error) {
        return submission.attempts.refuse(WRITE_APP_TOOL, error);
      }
      const order = plan.plan.surfaces.map((surface) => surface.name);
      entries = [...entries].sort((one, other) => order.indexOf(one.name!) - order.indexOf(other.name!)).map((entry) => {
        const planned = plan.plan.surfaces.find((surface) => surface.name === entry.name)!;
        return entry.at === undefined && planned.at ? { ...entry, at: planned.at } : entry;
      });
    }
    let parts: ReturnType<typeof checkParts>;
    try {
      if (sourceMap !== map.itemId) throw new Error("The open map changed while considering this request.");
      parts = checkParts(args);
      if (entries.length === 0 || entries.some(({ instructions, key }) => !instructions && !key)) {
        throw new Error("surfaces is missing or has an empty entry; give the surfaces the app opens with, each with instructions that say what it shows, or the key of one the app has.");
      }
      const unknown = entries.find(({ key }) => key && !own.some((surface) => surface.key === key));
      if (unknown) throw new Error(`the app has no surface "${unknown.key}" made for this map. Its surfaces: ${own.map((surface) => `"${surface.key}" (${surface.title})`).join(", ") || "none"}.`);
      const keys = entries.flatMap(({ key }) => key ?? []);
      if (new Set(keys).size < keys.length) throw new Error("surfaces names one surface more than once.");
      if (entries.length > MAX_SURFACES) throw new Error(`surfaces has ${entries.length} entries; an app has at most ${MAX_SURFACES}.`);
      const opening = entries.filter(({ instructions, key }) => instructions && !key).length
        + layoutKeys(now.layout).filter((key) => entries.some((entry) => entry.key === key)).length;
      if (opening > MAX_OPEN_SURFACES) throw new Error(tooManyOpen(opening));
      if (!map.port && entries.some(({ instructions }) => instructions)) throw new Error("the map is still opening, so no surface can be made yet. Try again once it has.");
      checkDrawnWith(parts.catalogs, own.filter((surface) => entries.some(({ instructions, key }) => !instructions && key === surface.key)),
        "Keep those catalogs, or give the surface instructions so it is made again, or leave it out.");
    } catch (error) {
      return submission.attempts.refuse(WRITE_APP_TOOL, error);
    }
    const kept = new Set(entries.flatMap(({ key }) => key ?? []));
    // The app's surfaces it keeps stay where the author arranged them; the others go with the app they were made for.
    draft.update({ ...parts, ...surfacesKept({ surfaces: own, layout: now.layout }, (key) => kept.has(key)), writtenFor: map.itemId });
    const asked = entries.filter(({ instructions }) => instructions);
    const lines = [
      `Wrote the app "${parts.title}" for this map; the Design view shows it.`,
      ...(kept.size > asked.filter(({ key }) => key).length ? [`It keeps: ${surfaceKeys()}.`] : []),
      ...(asked.length > 0 ? [await draftSurfaces(asked, submission, WRITE_APP_TOOL, planned ? submission.dropped : undefined)] : []),
    ];
    // The intent and starters were written for the plan's surfaces: one not made, they would promise what it showed. They
    // are held back, so the app has no intent, and Save waits, until they are given again knowing it.
    submission.held.clear();
    if (submission.dropped.length > 0) {
      draft.update({ intent: "", starters: [] });
      submission.held.add("intent").add("starters");
      const names = submission.dropped.map(({ name }) => `“${name}”`).join(", ");
      lines.push(`Not made: ${names}, so the intent and starters you gave, written for the plan, are held back: the app has no intent until`
        + ` you give them again with setIntent and setStarters, promising nothing ${names} would have shown. The author is told which was not made and why.`);
    }
    if (asked.length === 0) submission.ended = true;
    if (submission.ended) submission.said = sentenceOf(args) ?? "";
    // All written, given a round only on what the app lets its users do: its sentence stays the turn's, should the builder do without.
    else if (submission.drafted.length > 0) submission.wroteSaid = sentenceOf(args) ?? "";
    return lines.join("\n\n");
  }

  return writeWhole;
}
