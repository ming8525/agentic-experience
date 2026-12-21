/**
 * What a change did to the app, shown as it lands, and undone with a click.
 *
 * A change is whatever moved the draft in one step the author can name: a
 * turn whose tools wrote parts, the app written whole among them. The runner reads the
 * draft before and after (`ChangeTarget.get`), and the Host draws the difference as
 * a card — fixed Express, the parts put in as its data model — with an Undo
 * that carries only the change's handle (`c1`, `c2`…). Undo writes back what
 * the draft was before, with no model.
 *
 * There is no step before a write: the card shows what was written, the
 * Design view shows the app, and Undo takes it back. Save is the author's one
 * confirmation.
 *
 * A turn that makes surfaces draws its card as they start (`buildCard`): one row per surface, how its making stands,
 * kept by the Host from what each one's making returned, never a model's word. Its Undo waits for the turn, and its
 * parts come in when the turn ends (`builtChange`): the same card, now the change. A row of a surface made shows it in
 * the Design view, with no model. A surface still flagged when the turn ended is listed with Try again, a turn in the
 * Host's words, and Remove, a change of its own with no model, while the app holds it as it was made (`buildFixes`).
 * A surface whose comparisons have other readings is held out of the app until its author says which they mean
 * (`buildHeld`): the Host's options, the same as a user's in the chat, and Remove. Choosing what it compares writes it as
 * made, a change with no model; another choice makes it again, a turn in the Host's words with the choice. Save waits.
 *
 * A card whose change touched the surfaces says what the app's surfaces now let its users do and what not, as the Host
 * reads them (`coverageLines`), with why where the builder did without one: the author may ask for it all the same.
 *
 * Undo holds only while the app is still as that change left it: undoing over
 * a later change or an edit in the header would lose it. So whether
 * a card's Undo stands is read from the draft each time (`states`), not kept
 * as a stack; the latest change is undoable, and once undone, the one before.
 */

import type { ComponentApi, ComposedCatalog } from "@agentic-workspace/a2ui/catalog.js";
import { createSendUi, type AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import type { AppCatalogName, LayoutNode, SavedSurface } from "@agentic-workspace/definition/app-definition.js";
import { layoutKeys, placeOf, resizedKeys, type SurfacesAndLayout } from "@agentic-workspace/definition/layout.js";
import type { SurfaceFlag } from "@agentic-workspace/core/model/surface-measures.js";
import { INTERACTION_KINDS, missingKinds, type Coverage, type InteractionKind } from "@agentic-workspace/app-agent/surface-interactions.js";
import type { PanelAt } from "@agentic-workspace/definition/layout.js";
import { questionWords, readingOptions } from "@agentic-workspace/map/conditions.js";
import type { ReadingQuestion } from "@agentic-workspace/map/results.js";

/** The card's button; the builder answers it, not the model. */
export const UNDO_CHANGE_ACTION = "undoChange";
/** A build row: the page shows that surface in the Design view. */
export const SHOW_SURFACE_ACTION = "showSurface";
/** A surface still flagged when its turn ended: the builder is asked to try it again, in the Host's words. */
export const TRY_AGAIN_ACTION = "trySurfaceAgain";
/** A surface still flagged when its turn ended: the runner takes it away, with no model, as a change of its own. */
export const REMOVE_FLAGGED_ACTION = "removeFlaggedSurface";
/** A held surface's author answers the Host's question: `{key, q, c}`, the question and its option by position. */
export const CHOOSE_HELD_ACTION = "chooseHeldReading";
/** A held surface is not written, with no model. */
export const REMOVE_HELD_ACTION = "removeHeldSurface";

/** How one surface's making stands, on the build card. */
export type BuildRowState =
  | { readonly state: "making" }
  | { readonly state: "made"; readonly key: string; readonly opens: boolean }
  /** Advised on its flags and sent again: those it no longer has, and those it still has. */
  | { readonly state: "flagged" | "fixed"; readonly key: string; readonly opens: boolean; readonly fixed: readonly SurfaceFlag[]; readonly flags: readonly SurfaceFlag[] }
  | { readonly state: "notMade"; readonly problem: string }
  /** Made, and held out of the app until its author says which reading its comparisons mean (`HeldSurface`). */
  | { readonly state: "held"; readonly key: string; readonly questions: readonly ReadingQuestion[] };

/** `tried`: a line for each problem the Host's trial of its inputs found (`app-agent/surface-trial.ts`), the card's alone. */
export type BuildRow = BuildRowState & { readonly name: string; readonly tried?: readonly string[] };

/**
 * A surface made whose comparisons have other readings (`MapResult.unasked`), held out of the app until its author says
 * which they mean: what it was made as, where it would go, and whether it replaces the one on its key.
 */
export interface HeldSurface {
  readonly made: SavedSurface;
  readonly questions: readonly ReadingQuestion[];
  readonly at?: PanelAt;
  readonly replaces: boolean;
}

const FLAG_WORDS: Readonly<Record<SurfaceFlag, string>> = {
  empty: "nothing matched", single: "a single value", mostlyNull: "mostly empty", wordy: "many words", repeated: "words another surface says",
};
const SAYS_MUCH: readonly SurfaceFlag[] = ["wordy", "repeated"];
/** The flags by name: "nothing matched, many words". */
export const flagNames = (flags: readonly SurfaceFlag[]) => flags.map((flag) => FLAG_WORDS[flag]).join(", ");
/** What the flags say of a surface: "may show little: a single value; says much: many words". */
export function flagWords(flags: readonly SurfaceFlag[]): string {
  const little = flags.filter((flag) => !SAYS_MUCH.includes(flag)), much = flags.filter((flag) => SAYS_MUCH.includes(flag));
  return [little.length > 0 ? `may show little: ${flagNames(little)}` : "", much.length > 0 ? `says much: ${flagNames(much)}` : ""].filter(Boolean).join("; ");
}

/** A row as the card shows it; `place`, where its surface sits once the turn ended. */
function shownRow(row: BuildRow, place?: (key: string) => string) {
  const where = !("opens" in row) ? "" : place ? place(row.key) : row.opens ? "opens with the app" : "on demand";
  const parts = row.state === "making" ? ["Making…"]
    : row.state === "notMade" ? [`Not made: ${row.problem}`]
    : row.state === "held" ? ["Held until you choose", ...row.questions.map(questionWords)]
    : [
      "Made", where,
      ...(row.state !== "made" && row.fixed.length > 0 ? [`fixed: ${flagNames(row.fixed)}`] : []),
      ...(row.state !== "made" && row.flags.length > 0 ? [flagWords(row.flags)] : []),
    ];
  // As the turn reads it: what became of it and where, then what was fixed or may show little.
  const detail = parts[0] === "Made" ? [`Made${place ? " · " : "; "}${where}`, ...parts.slice(2)].join("; ") : parts.join("; ");
  // On the card, a line each: what became of it, where it sits, what was fixed or may show little, and what the trial of
  // its inputs found, the card's alone, never in `detail`: no model is told it.
  const lines = [...parts.map((part) => part.charAt(0).toUpperCase() + part.slice(1)), ...(row.tried ?? [])].join("\n");
  // Only one that opens with the app is in the Design view to show.
  return { label: row.name, detail, lines, key: "key" in row ? row.key : "", shows: "opens" in row && row.opens };
}

/**
 * What the app's surfaces let its users do, in the Host's words, a line each: the kinds offered, those not, and each the
 * builder did without with its sentence. None for an app without surfaces.
 */
export function coverageLines(coverage: Coverage, declined: ReadonlyMap<InteractionKind, string>, surfaces: number): { readonly text: string }[] {
  if (surfaces === 0) return [];
  const offered = INTERACTION_KINDS.filter((kind) => coverage[kind].length > 0);
  const missing = missingKinds(coverage);
  const open = missing.filter((kind) => !declined.has(kind));
  return [
    offered.length > 0 ? `Lets its users ${offered.join(", ")}` : `Lets its users none of ${INTERACTION_KINDS.join(", ")}`,
    ...(open.length > 0 && offered.length > 0 ? [`Not ${open.join(", ")}`] : []),
    ...missing.filter((kind) => declined.has(kind)).map((kind) => `Not ${kind}: the builder says ${declined.get(kind)}`),
  ].map((text) => ({ text }));
}

/** The parts of the draft a change moves, and the map the intent was written for. */
export interface DraftParts {
  readonly title: string;
  readonly intent: string;
  readonly guidance: string;
  readonly catalogs: readonly AppCatalogName[];
  readonly starters: readonly string[];
  /** What the app can show without generating, drafted in this conversation (`draftSurface`). */
  readonly surfaces: readonly SavedSurface[];
  /** Where the surfaces it opens with go, as the author arranged them in the Design view. */
  readonly layout: LayoutNode | undefined;
  readonly writtenFor: string | null;
}

/** The draft, as a change reads and restores it. */
export interface ChangeTarget {
  get(): DraftParts;
  /** Writes the parts given and leaves the rest; surfaces and layout go together, as a layout names only surfaces the app has. */
  update(next: Partial<Omit<DraftParts, "surfaces" | "layout">> & ({ readonly surfaces?: never; readonly layout?: never } | SurfacesAndLayout)): void;
}

const same = (a: DraftParts, b: DraftParts) => JSON.stringify(a) === JSON.stringify(b);

/** Each part as the author reads it; the surfaces and where they sit are rows of their own (`surfaceChanges`). */
function shownParts(parts: DraftParts): Readonly<Record<keyof typeof PART_LABELS, string>> {
  return {
    title: parts.title,
    intent: parts.intent,
    guidance: parts.guidance,
    catalogs: parts.catalogs.join(", ") || "None",
    starters: parts.starters.map((text) => `“${text}”`).join(" · ") || "None",
  };
}

const PART_LABELS = { title: "Title", intent: "What it is for", guidance: "Guidance", catalogs: "Answers can also use", starters: "Starters" } as const;

/** Where `key` sits in `parts`, the other surfaces named by title. */
export function placeIn(parts: Pick<DraftParts, "surfaces" | "layout">, key: string): string {
  return placeOf(parts.layout, key, (other) => `“${parts.surfaces.find((surface) => surface.key === other)?.title ?? other}”`);
}

/**
 * A row per surface a change moved, in the Host's words: added and where, removed, made again, moved and where to,
 * taken out to on demand or put back, or resized. One `skip` names is the build card's row already.
 */
export function surfaceChanges(before: DraftParts, after: DraftParts, skip: ReadonlySet<string> = new Set()): { readonly title: string; readonly detail: string }[] {
  const keys = [...after.surfaces.map((surface) => surface.key), ...before.surfaces.map((surface) => surface.key).filter((key) => !after.surfaces.some((surface) => surface.key === key))];
  const resized = resizedKeys(before.layout, after.layout);
  return keys.filter((key) => !skip.has(key)).flatMap((key) => {
    const was = before.surfaces.find((surface) => surface.key === key);
    const now = after.surfaces.find((surface) => surface.key === key);
    if (!was) return [{ title: now!.title, detail: `Added · ${placeIn(after, key)}` }];
    if (!now) return [{ title: was.title, detail: "Removed" }];
    const from = placeIn(before, key), to = placeIn(after, key);
    const words = [
      ...(JSON.stringify(was) !== JSON.stringify(now) ? ["Made again"] : []),
      ...(from !== to ? [to === "On demand" ? "Now on demand" : from === "On demand" ? `Put back · ${to}` : `Moved · ${to}`]
        : resized.includes(key) ? ["Resized"] : []),
    ];
    return words.length > 0 ? [{ title: now.title, detail: words.join(" · ") }] : [];
  });
}

/** Where a change's card stands, for its button. */
export interface ChangeState {
  readonly surfaceId: string;
  readonly undone: boolean;
  /** The app is as this change left it. */
  readonly standing: boolean;
}

export interface Changes {
  /** Keeps a change drawn on `surfaceId`; returns its handle. */
  add(before: DraftParts, after: DraftParts, surfaceId: string): string;
  /** Every card, against the draft as it is. */
  states(now: DraftParts): readonly ChangeState[];
  /** Writes back what the draft was before the change `context.id` names; says what happened. */
  undo(context: Readonly<Record<string, unknown>>, draft: ChangeTarget): { readonly ok: boolean; readonly text: string };
}

export function createChanges(): Changes {
  const kept = new Map<string, { before: DraftParts; after: DraftParts; surfaceId: string; undone: boolean }>();
  return {
    add(before, after, surfaceId) {
      const id = `c${kept.size + 1}`;
      kept.set(id, { before, after, surfaceId, undone: false });
      return id;
    },
    states(now) {
      return [...kept.values()].map(({ surfaceId, undone, after }) => ({ surfaceId, undone, standing: !undone && same(now, after) }));
    },
    undo(context, draft) {
      const id = context["id"];
      const entry = typeof id === "string" ? kept.get(id) : undefined;
      if (!entry) return { ok: false, text: "That change is no longer here." };
      if (entry.undone) return { ok: false, text: "That change is already undone." };
      if (!same(draft.get(), entry.after)) return { ok: false, text: "The app has changed since, so that change cannot be undone on its own." };
      draft.update(entry.before);
      entry.undone = true;
      return { ok: true, text: "Undone: the app is back to how it was before that change." };
    },
  };
}

const CARD = `label = Text($/change/label, "caption")
build = Column(_template($/build, buildRow))
buildRow = ChoiceRow($label, $lines, $shows, Event("${SHOW_SURFACE_ACTION}", {key: $key}))
part = Column([partValue, partWas])
partValue = Field($label, $value)
partWas = Text($was, "caption")
parts = Column(_template($/parts, part))
surface = ListItem(title=$title, subtitle=$detail)
surfaces = Column(_template($/surfaces, surface))
fix = Row([fixLabel, tryAgain, remove])
fixLabel = Text($label, "caption")
tryAgain = Button(Text("Try again"), checks=[{condition: $idle, message: "Wait for the builder to finish."}], action=Event("${TRY_AGAIN_ACTION}", {key: $key}))
remove = Button(Text("Remove"), checks=[{condition: $idle, message: "Wait for the builder to finish."}], action=Event("${REMOVE_FLAGGED_ACTION}", {key: $key}))
fixes = Column(_template($/fixes, fix))
heldSurface = Column([heldLabel, heldQuestions, heldRemove])
heldLabel = Text($label, "caption")
heldQuestions = Column(_template($questions, heldQuestion))
heldQuestion = Column([heldWords, heldOptions, heldChosen])
heldWords = Text($question)
heldOptions = Column(_template($options, heldOption))
heldOption = Button(Text($label), checks=[{condition: $idle, message: "Wait for the builder to finish."}], action=Event("${CHOOSE_HELD_ACTION}", {key: $key, q: $q, c: $c}))
heldChosen = Text($chosen, "caption")
heldRemove = Button(Text("Remove"), checks=[{condition: $idle, message: "Wait for the builder to finish."}], action=Event("${REMOVE_HELD_ACTION}", {key: $key}))
held = Column(_template($/held, heldSurface))
coverageLine = Text($text, "caption")
coverage = Column(_template($/coverage, coverageLine))
undo = Button(Text($/undo/label), checks=[{condition: $/undo/fresh, message: "This change is undone."}, {condition: $/undo/standing, message: "The app has changed since."}, {condition: $/undo/idle, message: "Wait for the builder to finish."}], action=Event("${UNDO_CHANGE_ACTION}", {id: $/change/id}))
actions = Row([undo], justify="end")
body = Column([label, build, coverage, held, fixes, surfaces, parts])
root = ActionCard(body, actions)`;

const undoState = ({ undone, standing, idle }: { undone: boolean; standing: boolean; idle: boolean }) => ({
  fresh: !undone,
  standing,
  idle,
  label: undone ? "Undone" : "Undo",
});

export interface ChangeCard {
  /** What the change was, in a few words. */
  readonly label: string;
  readonly before: DraftParts;
  readonly after: DraftParts;
}

/** Each part a change moved: what it is now, and what it was. */
function changedParts(before: DraftParts, after: DraftParts) {
  const was = shownParts(before);
  const now = shownParts(after);
  const empty = { title: before.title === "", intent: before.intent === "", guidance: before.guidance === "", catalogs: before.catalogs.length === 0, starters: before.starters.length === 0 };
  return (Object.keys(PART_LABELS) as (keyof typeof PART_LABELS)[])
    .filter((part) => was[part] !== now[part])
    .map((part) => ({ label: PART_LABELS[part], value: now[part], was: empty[part] ? "" : `Was: ${was[part]}` }));
}

/**
 * The card for change `id`, drawn on `surfaceId`: each part it changed, and what it was, and the `coverage` lines once it
 * touched the surfaces. Undo stays in sight when the parts fold.
 */
export function changeCard(catalog: ComposedCatalog<ComponentApi>, id: string, { label, before, after }: ChangeCard, surfaceId: string, coverage: readonly { readonly text: string }[] = []): AgentToRendererMessage[] {
  const parts = changedParts(before, after);
  const dataModel = { change: { id, label }, build: [], coverage, held: [], fixes: [], surfaces: surfaceChanges(before, after), parts, undo: undoState({ undone: false, standing: true, idle: true }) };
  return createSendUi(catalog.catalog, { macros: catalog.macros }).parse(CARD, surfaceId)
    .map((message) => ("createSurface" in message ? { ...message, createSurface: { ...message.createSurface, dataModel } } : message));
}

const BUILDING = "Making the surfaces";

/** The card for a turn's surfaces as they are made, drawn on `surfaceId`: its rows, and an Undo that waits for the turn. */
export function buildCard(catalog: ComposedCatalog<ComponentApi>, rows: readonly BuildRow[], surfaceId: string): AgentToRendererMessage[] {
  const dataModel = { change: { id: "", label: BUILDING }, build: rows.map((row) => shownRow(row)), coverage: [], held: [], fixes: [], surfaces: [], parts: [], undo: undoState({ undone: false, standing: true, idle: false }) };
  return createSendUi(catalog.catalog, { macros: catalog.macros }).parse(CARD, surfaceId)
    .map((message) => ("createSurface" in message ? { ...message, createSurface: { ...message.createSurface, dataModel } } : message));
}


/** A build card's rows, as the making now stands; once the turn ended, each made one saying where it sits. */
export function buildRows(surfaceId: string, rows: readonly BuildRow[], place?: (key: string) => string): AgentToRendererMessage[] {
  return [{ version: "1.0", updateDataModel: { surfaceId, path: "/build", value: rows.map((row) => shownRow(row, place)) } }];
}

/**
 * A build card once its turn ended: change `id`, its rows saying where each surface sits, what the app's surfaces let
 * its users do (`coverage`), the other surfaces it moved, and each part it changed and what it was.
 */
export function builtChange(surfaceId: string, id: string, { label, before, after }: ChangeCard, rows: readonly BuildRow[], coverage: readonly { readonly text: string }[] = []): AgentToRendererMessage[] {
  const own = new Set(rows.flatMap((row) => ("key" in row ? [row.key] : [])));
  return [
    ...buildRows(surfaceId, rows, (key) => placeIn(after, key)),
    { version: "1.0", updateDataModel: { surfaceId, path: "/coverage", value: coverage } },
    { version: "1.0", updateDataModel: { surfaceId, path: "/change", value: { id, label } } },
    { version: "1.0", updateDataModel: { surfaceId, path: "/surfaces", value: surfaceChanges(before, after, own) } },
    { version: "1.0", updateDataModel: { surfaceId, path: "/parts", value: changedParts(before, after) } },
  ];
}

/** A build card whose turn changed nothing: no Undo to give. */
export function builtNothing(surfaceId: string): AgentToRendererMessage[] {
  return [
    { version: "1.0", updateDataModel: { surfaceId, path: "/change", value: { id: "", label: "Nothing was changed" } } },
    { version: "1.0", updateDataModel: { surfaceId, path: "/undo", value: { fresh: false, standing: false, idle: true, label: "Nothing to undo" } } },
  ];
}

/** A surface still flagged when its turn ended, as the app holds it now. */
export interface FlaggedSurface {
  readonly key: string;
  readonly title: string;
  readonly flags: readonly SurfaceFlag[];
}

/** A build card's surfaces still flagged, each with Try again and Remove, while the app holds them as made. */
export function buildFixes(surfaceId: string, flagged: readonly FlaggedSurface[], idle: boolean): AgentToRendererMessage[] {
  return [{ version: "1.0", updateDataModel: {
    surfaceId, path: "/fixes", value: flagged.map(({ key, title, flags }) => ({ key, idle, label: `“${title}” ${flagWords(flags)}.` })),
  } }];
}

/** A build card's held surfaces, each question with the Host's options and what was chosen of it, and Remove. */
export function buildHeld(surfaceId: string, held: readonly (HeldSurface & { readonly chosen: readonly (number | undefined)[] })[], idle: boolean): AgentToRendererMessage[] {
  return [{ version: "1.0", updateDataModel: {
    surfaceId, path: "/held", value: held.map(({ made, questions, chosen }) => ({
      key: made.key, idle, label: `“${made.title}” is held out of the app until you choose:`,
      questions: questions.map((question, q) => {
        const options = readingOptions(question);
        const c = chosen[q];
        return {
          question: questionWords(question), chosen: c === undefined ? "" : `Chosen: ${options[c]!.label}`,
          options: options.map(({ label }, index) => ({ label, key: made.key, q, c: index, idle })),
        };
      }),
    })),
  } }];
}

/** What the builder is asked to do when a held surface's author chose another reading than it compares, in the Host's words. */
export function heldAgainText({ made }: HeldSurface, chosen: string): string {
  return `Make “${made.title}” (${made.key}) again: the author chose, on the Host's question, ${chosen}.`;
}

/** What the author asks with a flagged surface's Try again, in the Host's words. */
export function tryAgainText({ key, title, flags }: FlaggedSurface): string {
  return `Try “${title}” (${key}) again: it ${flagWords(flags)}.`;
}

/** The rows as the next turns read them. */
export function buildText(rows: readonly BuildRow[], place?: (key: string) => string): string {
  return rows.map((row) => { const { label, detail } = shownRow(row, place); return `${label}: ${detail}`; }).join("\n");
}

/** What a card's button shows, once its change is undone, the app changed, or a turn started or ended. */
export function changeState({ surfaceId, undone, standing }: ChangeState, idle: boolean): AgentToRendererMessage[] {
  return [{ version: "1.0", updateDataModel: { surfaceId, path: "/undo", value: undoState({ undone, standing, idle }) } }];
}

export { same as sameParts };
