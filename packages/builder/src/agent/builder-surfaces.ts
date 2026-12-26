/**
 * Surfaces the app's assistant makes for the builder (`draftSurfaces`): all asked at once, each on a still session of its
 * own, written to the draft as it lands, its row on the build card set from what its making returned; and the builder's
 * one round, once a turn, on what is still flagged or what the app's surfaces do not let its users do.
 */

import { reportRefusal } from "@agentic-workspace/core/model/refusals.js";
import { reportSurfaceTrial, type SurfaceFlag, type SurfaceMeasure } from "@agentic-workspace/core/model/surface-measures.js";
import { answerCatalog } from "@agentic-workspace/app-agent/answer-catalog.js";
import { createSurfaceAgent, measureLines } from "@agentic-workspace/app-agent/surface-agent.js";
import { trySurface } from "@agentic-workspace/app-agent/surface-trial.js";
import {
  coverageOf, INTERACTION_KINDS, INTERACTION_WORDS, missingKinds, type Coverage, type InteractionKind,
} from "@agentic-workspace/app-agent/surface-interactions.js";
import { proseOf, sharedWords, withProse } from "@agentic-workspace/app-agent/surface-kernel.js";
import type { SurfaceBrief } from "@agentic-workspace/app-agent/surface-prompt.js";
import { MAX_OPEN_SURFACES, MAX_SURFACES, tooManyOpen, type SavedSurface } from "@agentic-workspace/definition/app-definition.js";
import type { MapPort } from "@agentic-workspace/map/port.js";
import {
  checkPanelAt, describeLayout, gridKeys as gridKeysOf, layoutKeys, usableAt, movedPanel, surfaceAdded, surfaceReplaced, type PanelAt,
  type SurfacesAndLayout,
} from "@agentic-workspace/definition/layout.js";
import { createSchemaIndex } from "@agentic-workspace/map/schema-index.js";
import { createMapSession } from "@agentic-workspace/map/session.js";
import { ASK_AUTHOR_TOOL } from "./builder-ask.js";
import { DECLINE_INTERACTIONS_TOOL, DRAFT_SURFACE_TOOL, type BuilderMapContext } from "./builder-prompt.js";
import type { BuildRow, DraftParts, HeldSurface } from "./builder-changes.js";
import { questionWords } from "@agentic-workspace/map/conditions.js";
import type { ReadingQuestion } from "@agentic-workspace/map/results.js";
import { PLACING, shortName, type BuilderContext, type SurfaceEntry, type Submission } from "./builder-context.js";

/**
 * The builder's one round for surfaces still flagged once made: each one's measure, what the app's assistant did with
 * its advice, and what the builder may do. A preference, not a rule: whatever it does, the next surfaces written end the
 * turn, and what is still flagged then is the author's, on its row.
 */
export function stillFlagged(surfaces: readonly {
  readonly key: string; readonly title: string; readonly measure: SurfaceMeasure; readonly advised: readonly SurfaceFlag[] | undefined;
  readonly kept: string | undefined; readonly shows: string | undefined;
  /** Flagged only once all were written, on what it says that another says too: the app's assistant was not advised. */
  readonly unadvised?: boolean;
}[]): string {
  return [
    `${surfaces.length === 1 ? "A surface" : "Surfaces"} may show the app's users little, measured on the results ${surfaces.length === 1 ? "it" : "each"} opened with, or say more in words than a panel needs:`,
    ...surfaces.map(({ key, title, measure, advised, kept, shows, unadvised }) => [
      `"${key}" (${title}):`,
      ...measureLines(measure).map((line) => `- ${line}`),
      unadvised ? "Made side by side with the others, the app's assistant was not advised."
        : advised ? "The app's assistant was advised and sent it again; this is as it was sent again." : `The app's assistant was advised and kept it${kept ? `, answering: ${kept}` : "."}`,
      ...(shows ? [`The plan the author built says it shows: ${shows}`] : []),
    ].join("\n")),
    `You have one round for ${surfaces.length === 1 ? "it" : "them"}: change one with ${DRAFT_SURFACE_TOOL}, by its key, with instructions for a query that shows more`
      + " and still shows what it was asked to, or for fewer words, naming those to leave out; or, when the only fix changes what it shows or puts another surface in its place, ask the author with"
      + ` ${ASK_AUTHOR_TOOL}; or keep it, when a thin result is right, and say why in a sentence. A thin result may be true only today. The next surfaces`
      + " written end your turn; whatever is still flagged then is left to the author, with Try again and Remove on its row.",
  ].join("\n\n");
}

/**
 * The builder's advice on what the app's surfaces let its users do, the Host's reading of them (`coverageOf`): what
 * they offer, by surface title, and the kinds `missing`, each told once a conversation. A preference, not a rule.
 */
export function coverageAdvice(coverage: Coverage, missing: readonly InteractionKind[], alone: boolean): string {
  const offered = INTERACTION_KINDS.filter((kind) => coverage[kind].length > 0);
  return [
    offered.length > 0
      ? `The app lets its users ${offered.map((kind) => `${INTERACTION_WORDS[kind].does} (${coverage[kind].map(({ title, by }) => `“${title}”: ${by.join(", ")}`).join("; ")})`).join(", and ")}.`
      : "No surface of the app lets its users act on the map or with it.",
    `It does not let them ${missing.map((kind) => `${INTERACTION_WORDS[kind].does} (${kind}: ${INTERACTION_WORDS[kind].by})`).join(", nor ")}.`,
    `The author has not asked for ${missing.length === 1 ? "it" : "them"}: where the intent calls for ${missing.length === 1 ? "it" : "one"}, ask the author with ${ASK_AUTHOR_TOOL},`
      + ` recommending the surface you would add or the change you would make; where it does not, say so with ${DECLINE_INTERACTIONS_TOOL}, a sentence for each.`
      + ` Until the author answers, ${DRAFT_SURFACE_TOOL} is refused${alone ? "" : " but for the surfaces still flagged"}. You are told this once; the author's card shows what`
      + " the app lets its users do, and why not where you said.",
  ].join("\n");
}

/**
 * Refuses, once the builder was advised this turn of what the app lets its users do, a surface written but for one still
 * flagged then: the author has not asked for another, nor for one to be changed, so a kind of use is theirs to decide.
 */
export function unaskedSurfaces(asked: readonly SurfaceEntry[], submission: { readonly onlyFlagged?: ReadonlySet<string> }): string | undefined {
  const only = submission.onlyFlagged;
  if (!only || asked.every(({ key }) => key !== undefined && only.has(key))) return undefined;
  return `${DRAFT_SURFACE_TOOL} was refused: the author has not asked for a surface to be added or changed for a kind of use the app lacks.`
    + (only.size > 0 ? ` This turn it may change only the surfaces still flagged: ${[...only].map((key) => JSON.stringify(key)).join(", ")}.` : "")
    + ` Ask the author with ${ASK_AUTHOR_TOOL}, recommending the surface you would add or the change you would make, or say why the app does without it with ${DECLINE_INTERACTIONS_TOOL}.`;
}

/** A held surface written as it was made, where it was asked to go, as the author chose what it compares. */
export function heldWritten(parts: SurfacesAndLayout, { made, at, replaces }: HeldSurface): SurfacesAndLayout {
  if (replaces && parts.surfaces.some((surface) => surface.key === made.key)) return surfaceReplaced(parts, made);
  const usable = usableAt(parts.layout, at, made.key);
  const { surfaces, layout } = surfaceAdded(parts, made, { ...PLACING, ...(usable ? { at: usable } : {}) });
  return { surfaces, layout };
}

/** Makes and writes the surfaces a tool asks for, over the builder's draft. */
export function createSurfaceDrafting(context: BuilderContext) {
  const { draft, options, report, surfaceKeys } = context;

  /**
   * The surface agent making one surface from `instructions` — or changing `revise` — for the app
   * `app` says, told its surfaces `have`: the surface, and what it said; or why it made none.
   */
  async function makeSurface(
    map: BuilderMapContext & { readonly port: MapPort }, app: Pick<DraftParts, "intent" | "guidance" | "catalogs">,
    instructions: string, brief: SurfaceBrief, revise: SavedSurface | undefined, have: readonly SavedSurface[], asked: readonly ReadingQuestion[],
  ): Promise<{ readonly saved: SavedSurface; readonly said: string; readonly measure?: SurfaceMeasure; readonly advised?: readonly SurfaceFlag[]; readonly kept?: string; readonly unasked?: readonly ReadingQuestion[]; readonly tried?: readonly string[] } | { readonly problem: string }> {
    const schema = createSchemaIndex(map.layers);
    const catalog = answerCatalog(app.catalogs, [], options.arcade);
    // Its own session, so nothing it asks is this conversation's, another run's, or moves the preview's map; let go once
    // the surface is made. What was asked and answered before is not asked again.
    const session = createMapSession(map.port, { describeFirst: schema.describeFirst, still: true, asked });
    const agent = createSurfaceAgent({
      catalog, session, intent: app.intent,
      ...(app.guidance ? { guidance: app.guidance } : {}),
      ...(options.connection ? { connection: options.connection } : {}), ...(options.model ? { model: options.model } : {}),
      onCalled: report, ...(options.onActivity ? { onActivity: options.onActivity } : {}),
    });
    try {
      const outcome = await agent.generate({
        instructions, brief, schema: await schema.describe(instructions), mapState: await session.describeState(),
        surfaceId: "builder-surface", have, ...(revise ? { revise } : {}),
      });
      if (!outcome.saved) return { problem: `The app's assistant said: ${outcome.text || "nothing"}` };
      session.dispose();
      // The agent's session let go, its inputs tried once, on the surface as saved, by the Host alone: what fails is the author's, on its row.
      const trial = await trySurface(outcome.saved, { port: map.port, describeFirst: schema.describeFirst, catalog });
      reportSurfaceTrial({ key: outcome.saved.key, title: outcome.saved.title, tried: trial.tried });
      return {
        saved: outcome.saved, said: outcome.text, ...(outcome.measure ? { measure: outcome.measure } : {}), ...(outcome.advised ? { advised: outcome.advised } : {}),
        ...(outcome.kept ? { kept: outcome.kept } : {}), ...(outcome.unasked ? { unasked: outcome.unasked } : {}), ...(trial.lines.length > 0 ? { tried: trial.lines } : {}),
      };
    } catch (error) {
      const detail = error instanceof Error && "detail" in error && error.detail ? ` (${String(error.detail)})` : "";
      return { problem: `${error instanceof Error ? error.message : String(error)}${detail}` };
    } finally {
      session.dispose();
    }
  }

  /**
   * Asks the app's assistant for each surface asked — new, or one to change by key — all at once, and writes each to
   * the draft as it is made. Every one written ends the turn (`Submission.drafted`).
   */
  async function draftSurfaces(asked: readonly SurfaceEntry[], submission: Submission, tool = DRAFT_SURFACE_TOOL, dropped?: Submission["dropped"]): Promise<string> {
    const map = draft.map()!;
    const port = map.port;
    if (!port) return `${tool} was refused: the map is still opening. Try again once it has.`;
    const have = draft.get().surfaces;
    const unknown = asked.find(({ key }) => key !== undefined && !have.some((surface) => surface.key === key));
    if (unknown) return `${tool} was refused: the app has no surface "${unknown.key}". Its surfaces: ${surfaceKeys()}.`;
    const keys = asked.flatMap(({ key }) => key ?? []);
    if (new Set(keys).size < keys.length) return `${tool} was refused: a surface is changed once per call; give all its changes in one instructions.`;
    if (have.length + asked.length - keys.length > MAX_SURFACES) {
      return `${tool} was refused: the app would have more than ${MAX_SURFACES} surfaces, the most it may. Ask for fewer, or remove one first.`;
    }
    // A new one opens with the app: refused before any is made, rather than made and then refused by the layout's check.
    const opening = layoutKeys(draft.get().layout).length + asked.length - keys.length;
    if (opening > MAX_OPEN_SURFACES) {
      const reason = tooManyOpen(opening);
      reportRefusal({ conversation: "builder", agent: "builder", tool, reason });
      return `${tool} was refused: ${reason}`;
    }
    // Where each goes is checked against what opens with the app now, before any is made.
    let places: (PanelAt | undefined)[];
    // One placed by a new one named earlier in the call (its tabWith or of): which, and the at asked, the name in it.
    const byName: ({ readonly index: number; readonly field: "tabWith" | "of"; readonly at: Record<string, unknown> } | undefined)[] = [];
    const paneStarted = new Map<string, string>();
    const at0 = (at: PanelAt | Record<string, unknown> | undefined) => (at && "side" in at && at["pane"] ? JSON.stringify(at) : undefined);
    const newPane = (index: number) => at0(places[index] ?? byName[index]?.at);
    try {
      const named = new Map<string, number>();
      asked.forEach(({ name, key }, index) => {
        if (name === undefined) return;
        if (key !== undefined) throw new Error(`surfaces[${index}] has a key and a name: a name is for a new surface; one being changed is named by its key.`);
        if (named.has(name) || layoutKeys(draft.get().layout).includes(name)) throw new Error(`surfaces[${index}].name "${name}" is already a surface's name or key; give each new one its own.`);
        named.set(name, index);
      });
      places = asked.map(({ at, key }, index) => {
        if (at === undefined) return undefined;
        const where = `surfaces[${index}].at`;
        const given = (at && typeof at === "object" && !Array.isArray(at) ? at : {}) as Record<string, unknown>;
        const field = (["tabWith", "of"] as const).find((each) => typeof given[each] === "string" && named.has(given[each] as string));
        if (!field) return checkPanelAt(at, draft.get().layout, key, where);
        const target = named.get(given[field] as string)!;
        if (target >= index) throw new Error(`${where}.${field} "${given[field]}" is ${target === index ? "this surface" : "asked after this one"}: name one asked before it in this call.`);
        // Its shape is checked now, as if by the map; where it goes, once the named one is written.
        if (field === "of") checkPanelAt({ ...given, of: "map" }, draft.get().layout, key, where);
        else if (given["pane"] !== undefined && given["pane"] !== true) throw new Error(`${where}.pane must be true, to make the group a dock, or left out.`);
        else if (given["collapsed"] !== undefined && typeof given["collapsed"] !== "boolean") throw new Error(`${where}.collapsed must be true or false, or left out.`);
        else if (Object.keys(given).some((name) => !["tabWith", "pane", "collapsed"].includes(name))) throw new Error(`${where}: give one of {side, of, share?, pane?, collapsed?}, {tabWith, pane?, collapsed?}, {edge, collapsed?} or {controller}.`);
        byName[index] = { index: target, field, at: given };
        return undefined;
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      reportRefusal({ conversation: "builder", agent: "builder", tool, reason });
      return `${tool} was refused: ${reason}`;
    }
    // Each is written as soon as it is made, so the Design view opens it while the others are still being made; the runner
    // reads the turn's writes as one change. Each one's key once written, or none when it was not made, is for the ones
    // asked beside it by name.
    const writtenKeys = asked.map(() => {
      let resolve!: (key: string | undefined) => void;
      return { promise: new Promise<string | undefined>((done) => (resolve = done)), resolve: (key: string | undefined) => resolve(key) };
    });
    // A row each, in the order asked, after the turn's earlier ones; each set as its surface's making ends. One this turn
    // made already, changed again, keeps its row.
    const slots = asked.map(({ name, key, instructions }) => {
      const row: BuildRow = { state: "making", name: name ?? have.find((surface) => surface.key === key)?.title ?? shortName(instructions) };
      const earlier = key === undefined ? -1 : submission.rows.findIndex((each) => "key" in each && each.key === key);
      if (earlier >= 0) {
        submission.rows[earlier] = row;
        return earlier;
      }
      return submission.rows.push(row) - 1;
    });
    const setRow = (index: number, row: BuildRow) => {
      submission.rows[slots[index]!] = row;
      submission.onBuild?.([...submission.rows]);
    };
    submission.onBuild?.([...submission.rows]);
    const made = await Promise.all(asked.map(async ({ instructions, key: revised }, index) => {
      try {
        return await makeOne(instructions, revised, index, (key) => writtenKeys[index]!.resolve(key));
      } finally {
        writtenKeys[index]!.resolve(undefined);
      }
    }));
    async function makeOne(instructions: string, revised: string | undefined, index: number, wrote: (key: string) => void) {
      // Its brief: the author's own words this turn, and, for one of the plan the author built, its entry and the reads it
      // rests on; otherwise what the turn read.
      const plannedFor = (entry: SurfaceEntry) => entry.key === undefined ? submission.built?.surfaces.find((surface) => surface.name === entry.name) : undefined;
      const planned = plannedFor(asked[index]!);
      const reads = planned?.basis ?? submission.reads;
      // The others asked beside it, so that it shows what they do not: each by name, and its plan entry or the builder's words.
      const beside = asked.flatMap((entry, other) => other === index ? [] : [{
        name: entry.name ?? have.find((surface) => surface.key === entry.key)?.title ?? shortName(entry.instructions),
        shows: plannedFor(entry)?.shows ?? entry.instructions,
      }]);
      // What was asked and answered of it: a held surface made again with its author's choice (by its key or name, or the one
      // asked alone), and what the users of an answer the author referenced chose.
      const entry = asked[index]!;
      const again = submission.again && (entry.key === submission.again.key || entry.name === submission.again.title || entry.name === submission.again.key || asked.length === 1)
        ? submission.again.readings : [];
      const readings = [...again, ...submission.referenced?.start.readings ?? []];
      const brief: SurfaceBrief = {
        ...(submission.authorSaid ? { authorSaid: submission.authorSaid } : {}), ...(submission.referenced ? { referenced: submission.referenced } : {}),
        ...(planned ? { planned: { name: planned.name, shows: planned.shows } } : {}), ...(reads.length > 0 ? { reads } : {}),
        ...(beside.length > 0 ? { beside } : {}), ...(readings.length > 0 ? { readings } : {}),
      };
      const outcome = await makeSurface({ ...map!, port: port! }, draft.get(), instructions, brief, have.find((surface) => surface.key === revised), have, submission.answered);
      if ("problem" in outcome) {
        setRow(index, { state: "notMade", name: submission.rows[slots[index]!]!.name, problem: outcome.problem });
        reportRefusal({ conversation: "builder", agent: "builder", tool, reason: `"${instructions}": ${outcome.problem}`, notMade: true });
        dropped?.push({ name: asked[index]!.name ?? instructions, problem: outcome.problem });
        return { ...outcome, line: `For "${instructions}", ${tool} made no surface: ${outcome.problem}` };
      }
      // Made side by side, two new ones may choose one key; a new one opens with the app where it was asked to go, or
      // where a new panel goes, until it is moved; a changed one stays where it is, unless it was asked to go elsewhere.
      // A part the place names that went meanwhile places it as if none was named.
      // Ones asked together with the same new pane share it: the first written starts it, the rest join it.
      // One placed by a new one's name is written once that one is, by its key; as if no place was named when it was not made.
      const by = byName[index];
      const target = by ? await writtenKeys[by.index]!.promise : undefined;
      const resolved = (() => {
        if (!by || !target) return places[index];
        try { return checkPanelAt({ ...by.at, [by.field]: target }, draft.get().layout, revised, `surfaces[${index}].at`); } catch { return undefined; }
      })();
      const shared = newPane(index);
      const starter = shared ? paneStarted.get(shared) : undefined;
      const at = starter && gridKeysOf(draft.get().layout).includes(starter) ? { tabWith: starter } : resolved;
      // Its comparisons have other readings: held out of the app, its author asked on its row which they mean; nothing
      // placed by its name, and it shares no dock it would have started.
      if (outcome.unasked) {
        const { saved } = outcome;
        submission.heldSurfaces.push({ made: saved, questions: outcome.unasked, ...(at ? { at } : {}), replaces: revised !== undefined });
        setRow(index, { state: "held", name: saved.title, key: saved.key, questions: outcome.unasked, ...(outcome.tried ? { tried: outcome.tried } : {}) });
        return {
          ...outcome, key: saved.key, title: saved.title, flags: [] as readonly SurfaceFlag[],
          line: [
            `Made surface "${saved.key}": ${JSON.stringify(saved.title)}, and held out of the app: the author is asked on its row ${outcome.unasked.map(questionWords).join(" ")}`
            + " It is written once they choose, as they choose; until then the app does not have it, and Save waits.",
            ...(outcome.said ? [`The app's assistant said: ${outcome.said}`] : []),
          ].join("\n"),
        };
      }
      const usable = usableAt(draft.get().layout, at, outcome.saved.key);
      const written = revised
        ? (() => {
          const replaced = surfaceReplaced(draft.get(), outcome.saved);
          const layout = usable ? movedPanel(replaced.layout, revised, usable) ?? replaced.layout : replaced.layout;
          return { surfaces: replaced.surfaces, layout, surface: outcome.saved };
        })()
        : surfaceAdded(draft.get(), outcome.saved, { ...PLACING, ...(usable ? { at: usable } : {}) });
      const { surface } = written;
      draft.update({ surfaces: written.surfaces, layout: written.layout });
      wrote(surface.key);
      if (shared && !paneStarted.has(shared)) paneStarted.set(shared, surface.key);
      const opens = layoutKeys(written.layout).includes(surface.key);
      const flags = outcome.measure?.flags ?? [];
      const fixed = (outcome.advised ?? []).filter((flag) => !flags.includes(flag));
      const forAuthor = outcome.tried ? { tried: outcome.tried } : {};
      setRow(index, flags.length > 0 || fixed.length > 0
        ? { state: flags.length > 0 ? "flagged" : "fixed", name: surface.title, key: surface.key, opens, fixed, flags, ...forAuthor }
        : { state: "made", name: surface.title, key: surface.key, opens, ...forAuthor });
      return {
        ...outcome, key: surface.key, title: surface.title, flags,
        line: [
          `${revised ? "Changed" : "Drafted"} surface "${surface.key}": ${JSON.stringify(surface.title)} — ${surface.purpose}`,
          `It asks: ${surface.data.map(({ id, query }) => String(query["description"] ?? id)).join("; ")}.`,
          opens ? `It opens with the app, arranged ${describeLayout(written.layout)}; the Design view shows it.` : "It does not open with the app: it is on demand, opened when the app's assistant finds it answers what a user asks.",
          ...(outcome.said ? [`The app's assistant said: ${outcome.said}`] : []),
        ].join("\n"),
      };
    }
    // Made side by side, each was measured alone: once all are written, words one says that a surface before it in the
    // app says too flag the later one, which the builder's round and the author's row are told.
    const surfaces = draft.get().surfaces;
    const measured = made.map((outcome, index) => {
      if (!("saved" in outcome) || !outcome.measure?.prose) return outcome;
      const at = surfaces.findIndex((surface) => surface.key === outcome.key);
      const repeated = surfaces.slice(0, Math.max(0, at)).flatMap((other) => {
        const words = sharedWords(outcome.measure!.prose!.said, proseOf(other.ui));
        return words ? [{ words, in: other.title }] : [];
      });
      if (repeated.length === 0) return outcome;
      const measure = withProse(outcome.measure, { ...outcome.measure.prose, repeated });
      const fixed = (outcome.advised ?? []).filter((flag) => !measure.flags.includes(flag));
      setRow(index, {
        state: "flagged", name: outcome.title, key: outcome.key, opens: layoutKeys(draft.get().layout).includes(outcome.key), fixed, flags: measure.flags,
        ...(outcome.tried ? { tried: outcome.tried } : {}),
      });
      return { ...outcome, measure, flags: measure.flags, ...(outcome.flags.length === 0 ? { unadvised: true } : {}) };
    });
    // Ones still flagged once made, after the app's assistant's advice, and what the app's surfaces do not let its users
    // do, each kind once a conversation, give the builder one more round, once a turn.
    const flagged = submission.reviewed ? [] : measured.flatMap((outcome, index) => ("flags" in outcome && outcome.flags.length > 0 ? [{ outcome, index }] : []));
    const coverage = coverageOf(draft.get().surfaces);
    const { advised, declined } = submission.interactions;
    // Judged once what is held is written: until its author chooses, the app's surfaces are not what they will be.
    const unadvised = submission.reviewed || !measured.some((outcome) => "saved" in outcome) || submission.heldSurfaces.length > 0 ? []
      : missingKinds(coverage).filter((kind) => !advised.has(kind) && !declined.has(kind) && !submission.advised.includes(kind));
    const lines = measured.map((outcome) => outcome.line);
    if (flagged.length > 0 || unadvised.length > 0) {
      submission.reviewed = true;
      if (flagged.length > 0) lines.push(stillFlagged(flagged.map(({ outcome, index }) => ({
        key: outcome.key, title: outcome.title, measure: outcome.measure!, advised: outcome.advised, kept: outcome.kept, unadvised: "unadvised" in outcome,
        shows: submission.built?.surfaces.find((planned) => planned.name === asked[index]!.name)?.shows,
      }))));
      if (unadvised.length > 0) {
        submission.advised.push(...unadvised);
        submission.onlyFlagged = new Set(flagged.map(({ outcome }) => outcome.key));
        lines.push(coverageAdvice(coverage, unadvised, flagged.length === 0));
      }
      // All written and none flagged, what the app's assistant said stays the turn's, should the builder do without.
      if (flagged.length === 0 && measured.every((outcome) => "saved" in outcome)) {
        submission.drafted.push(...measured.map((outcome) => ("said" in outcome ? [outcome.said, outcome.kept].filter(Boolean).join(" ") : "")));
      }
    } else if (measured.every((outcome) => "saved" in outcome)) {
      // All written, the turn ends on what the app's assistant said; one that was not is for the builder to explain.
      // One kept after the advice, with why.
      submission.drafted.push(...measured.map((outcome) => ("said" in outcome ? [outcome.said, outcome.kept].filter(Boolean).join(" ") : "")));
      submission.ended = true;
    }
    return lines.join("\n\n");
  }

  return { draftSurfaces };
}
