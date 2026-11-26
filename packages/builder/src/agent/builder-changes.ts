/**
 * What a change did to the app, shown as it lands, and undone with a click.
 *
 * A change is whatever moved the draft in one step the author can name: a
 * turn whose tools wrote parts, or a proposal applied. The runner reads the
 * draft before and after (`readParts`), and the Host draws the difference as
 * a card — fixed Express, the parts put in as its data model — with an Undo
 * that carries only the change's handle (`c1`, `c2`…). Undo writes back what
 * the draft was before, with no model.
 *
 * Undo holds only while the app is still as that change left it: undoing over
 * a later change, an edit in the header, or an apply would lose it. So whether
 * a card's Undo stands is read from the draft each time (`states`), not kept
 * as a stack; the latest change is undoable, and once undone, the one before.
 */

import type { ComponentApi, ComposedCatalog } from "@agentic-workspace/a2ui/catalog.js";
import { createSendUi, type AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import type { AppCatalogName, LayoutNode, Widget } from "@agentic-workspace/definition/app-definition.js";
import { layoutKeys } from "@agentic-workspace/definition/layout.js";

/** The card's button; the builder answers it, not the model. */
export const UNDO_CHANGE_ACTION = "undoChange";

/** The parts of the draft a change moves, and the map the intent was written for. */
export interface DraftParts {
  readonly title: string;
  readonly intent: string;
  readonly guidance: string;
  readonly catalogs: readonly AppCatalogName[];
  readonly starters: readonly string[];
  /** What the app can show without generating, drafted in this conversation (`draftWidget`). */
  readonly widgets: readonly Widget[];
  /** Where the widgets it opens with go, as the author arranged them in the preview. */
  readonly layout: LayoutNode | undefined;
  readonly writtenFor: string | null;
}

/** The draft, as a change reads and restores it. */
export interface ChangeTarget {
  title(): string;
  intent(): string;
  guidance(): string;
  setGuidance(next: string): void;
  catalogs(): readonly AppCatalogName[];
  starters(): readonly string[];
  widgets(): readonly Widget[];
  layout(): LayoutNode | undefined;
  /** The map the intent was written for, by item id; null with no intent. */
  writtenFor(): string | null;
  setTitle(title: string): void;
  setIntent(intent: string): void;
  setCatalogs(catalogs: readonly AppCatalogName[]): void;
  setStarters(starters: readonly string[]): void;
  /** Both at once: a layout names only widgets the app has. */
  setWidgets(widgets: readonly Widget[], layout: LayoutNode | undefined): void;
  setWrittenFor(itemId: string | null): void;
}

export function readParts(draft: ChangeTarget): DraftParts {
  return { title: draft.title(), intent: draft.intent(), guidance: draft.guidance(), catalogs: draft.catalogs(), starters: draft.starters(), widgets: draft.widgets(), layout: draft.layout(), writtenFor: draft.writtenFor() };
}

function writeParts(draft: ChangeTarget, parts: DraftParts): void {
  draft.setTitle(parts.title);
  draft.setIntent(parts.intent);
  draft.setGuidance(parts.guidance);
  draft.setCatalogs(parts.catalogs);
  draft.setStarters(parts.starters);
  draft.setWidgets(parts.widgets, parts.layout);
  draft.setWrittenFor(parts.writtenFor);
}

const same = (a: DraftParts, b: DraftParts) => JSON.stringify(a) === JSON.stringify(b);

/** The parts a change shows; a proposal of the app whole leaves its widgets as they are. */
type ShownParts = Omit<DraftParts, "writtenFor" | "widgets" | "layout"> & Partial<Pick<DraftParts, "widgets" | "layout">>;

/** Each part as the author reads it, by the names the proposal card uses. */
export function shownParts(parts: ShownParts): Readonly<Record<"title" | "intent" | "guidance" | "catalogs" | "starters", string>> & { readonly widgets?: string } {
  return {
    title: parts.title,
    intent: parts.intent,
    guidance: parts.guidance,
    catalogs: parts.catalogs.join(", ") || "None",
    starters: parts.starters.map((text) => `“${text}”`).join(" · ") || "None",
    ...(parts.widgets ? {
      widgets: parts.widgets.map((widget) => `“${widget.title}”${layoutKeys(parts.layout).includes(widget.key) ? " (opens with the app)" : ""}`).join(" · ") || "None",
    } : {}),
  };
}

const PART_LABELS = { title: "Title", intent: "What it is for", guidance: "Answer preference", catalogs: "Answers can also use", starters: "Opens with", widgets: "Widgets" } as const;

/** Where a change's card stands, for its button. */
export interface ChangeState {
  readonly surfaceId: string;
  readonly undone: boolean;
  /** The app is as this change left it. */
  readonly standing: boolean;
}

export interface Changes {
  /** Keeps a change drawn on `surfaceId`; returns its handle. */
  add(before: DraftParts, after: DraftParts, surfaceId: string, onUndo?: () => void): string;
  /** Every card, against the draft as it is. */
  states(now: DraftParts): readonly ChangeState[];
  /** Writes back what the draft was before the change `context.id` names; says what happened. */
  undo(context: Readonly<Record<string, unknown>>, draft: ChangeTarget): { readonly ok: boolean; readonly text: string };
}

export function createChanges(): Changes {
  const kept = new Map<string, { before: DraftParts; after: DraftParts; surfaceId: string; undone: boolean; onUndo?: () => void }>();
  return {
    add(before, after, surfaceId, onUndo) {
      const id = `c${kept.size + 1}`;
      kept.set(id, { before, after, surfaceId, undone: false, ...(onUndo ? { onUndo } : {}) });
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
      if (!same(readParts(draft), entry.after)) return { ok: false, text: "The app has changed since, so that change cannot be undone on its own." };
      writeParts(draft, entry.before);
      entry.undone = true;
      entry.onUndo?.();
      return { ok: true, text: "Undone: the app is back to how it was before that change." };
    },
  };
}

const CARD = `label = Text($/change/label, "caption")
part = Column([partValue, partWas])
partValue = Field($label, $value)
partWas = Text($was, "caption")
parts = Column(_template($/parts, part))
undo = Button(Text($/undo/label), checks=[{condition: $/undo/fresh, message: "This change is undone."}, {condition: $/undo/standing, message: "The app has changed since."}, {condition: $/undo/idle, message: "Wait for the builder to finish."}], action=Event("${UNDO_CHANGE_ACTION}", {id: $/change/id}))
actions = Row([undo], justify="end")
root = Column([label, parts, actions])`;

const undoState = ({ undone, standing, idle }: { undone: boolean; standing: boolean; idle: boolean }) => ({
  fresh: !undone,
  standing,
  idle,
  label: undone ? "Undone" : "Undo",
});

export interface ChangeCard {
  /** What the change was, in a few words: "Changed", "Applied: …". */
  readonly label: string;
  readonly before: DraftParts;
  readonly after: DraftParts;
  /** Parts that were empty before are left out, when the change's new parts are already shown above (a proposal applied). */
  readonly onlyReplaced?: boolean;
}

/** Used by both the proposal an author reviews and the change they can undo. */
export function changedParts(before: ShownParts, after: ShownParts, onlyReplaced = false) {
  const was = shownParts(before);
  const now = shownParts(after);
  const empty = { title: before.title === "", intent: before.intent === "", guidance: before.guidance === "", catalogs: before.catalogs.length === 0, starters: before.starters.length === 0, widgets: !before.widgets?.length };
  return (Object.keys(PART_LABELS) as (keyof typeof PART_LABELS)[])
    .filter((part) => part in now && was[part] !== now[part] && !(onlyReplaced && empty[part]))
    .map((part) => ({ label: PART_LABELS[part], value: now[part], was: empty[part] ? "Was: none" : `Was: ${was[part]}` }));
}

/** The card for change `id`, drawn on `surfaceId`: each part it changed, and what it was. */
export function changeCard(catalog: ComposedCatalog<ComponentApi>, id: string, { label, before, after, onlyReplaced = false }: ChangeCard, surfaceId: string): AgentToRendererMessage[] {
  const parts = changedParts(before, after, onlyReplaced);
  const dataModel = { change: { id, label }, parts, undo: undoState({ undone: false, standing: true, idle: true }) };
  return createSendUi(catalog.catalog, { macros: catalog.macros }).parse(CARD, surfaceId)
    .map((message) => ("createSurface" in message ? { ...message, createSurface: { ...message.createSurface, dataModel } } : message));
}

/** What a card's button shows, once its change is undone, the app changed, or a turn started or ended. */
export function changeState({ surfaceId, undone, standing }: ChangeState, idle: boolean): AgentToRendererMessage[] {
  return [{ version: "1.0", updateDataModel: { surfaceId, path: "/undo", value: undoState({ undone, standing, idle }) } }];
}

export { same as sameParts };
