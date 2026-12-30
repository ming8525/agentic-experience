/**
 * A saved workspace's conversation: its transcript as it was, each answer drawn in the chat with its components as they were
 * compiled and accepted, and the results it still needs. An answer keeps what it showed then and is never asked again; one
 * placed as a panel keeps only its words and that it was placed, as its panel is asked again (`WorkspacePanel`).
 *
 * Read back strictly, what it names among itself included: every result an answer draws is held in the record, and every
 * other handle is of a result held or lapsed. A button a model gave a handle there never was is kept as it is: it was
 * refused as it was pressed, and is again. Whether an answer's components are the catalog's, their addresses and what
 * their buttons send, is whoever draws them's to check (`WorkspaceStore`'s `check`), as this package knows no catalog.
 */

import { LAYER_COLUMNS, LEGEND_COLUMNS } from "@agentic-workspace/map/data-model.js";
import type { SavedResults } from "@agentic-workspace/map/saved-state.js";
import { isRecord } from "./app-definition.js";
import { flag, list, oneOf, once, only, optional, refuse, string, text } from "./record-reading.js";
import { handle } from "./workspace-map-state.js";
import { savedResults } from "./workspace-results.js";

/** A component as a surface holds it: its id, its kind, its properties. */
export type SavedComponent = Readonly<Record<string, unknown>> & { readonly id: string; readonly component: string };

/** An answer drawn in the chat. */
export interface SavedAnswer {
  readonly title: string;
  readonly components: readonly SavedComponent[];
  /** The map's layers as they were then, where it draws them. */
  readonly layers?: { readonly rows: readonly Readonly<Record<string, unknown>>[] };
}

/** An answer placed as a panel: under what key and title, and the results it was answered with. */
export interface SavedPlaced {
  readonly key: string;
  readonly title: string;
  readonly shows: readonly string[];
}

/** An answer's words, as a reply to it carries them, and what "these" are in one. */
export interface SavedQuote {
  readonly question: string;
  readonly answer: string;
  readonly targets: readonly string[];
}

/** The Host's question which reading was meant: which of the conversation's questions it asks, and the option chosen of each, null for none. */
export interface SavedQuestion {
  readonly asked: readonly number[];
  readonly chosen: readonly (number | null)[];
  /** The reply the turn that asked was. */
  readonly replyTo?: SavedQuote;
}

export type SavedSurfaceEntry = {
  /** The id of the surface it was drawn on. */
  readonly id: string;
  /** What the next turns are told it drew. */
  readonly dialogueText?: string;
} & ({ readonly answer: SavedAnswer } | { readonly placed: SavedPlaced } | { readonly question: SavedQuestion });

export type SavedEntry =
  | { readonly kind: "user"; readonly text: string; readonly replyTo?: Omit<SavedQuote, "targets">; readonly dialogueText?: string }
  | {
    readonly kind: "assistant"; readonly text: string; readonly at: string; readonly quote?: SavedQuote;
    readonly conditions?: { readonly heading: "Counted" | "Asked this turn"; readonly lines: readonly string[] }; readonly surface?: SavedSurfaceEntry;
  }
  | { readonly kind: "step"; readonly name: string; readonly text: string }
  | { readonly kind: "note" | "error"; readonly text: string };

export interface SavedConversation {
  readonly entries: readonly SavedEntry[];
  readonly results: SavedResults;
}

/** The results `components` draw, wherever they bind them, at a path or in a template's text; and those their buttons name by a handle. */
export function resultsNamed(components: readonly unknown[]): { readonly drawn: string[]; readonly buttons: string[] } {
  const found = new Set<string>();
  const pressed = new Set<string>();
  const walk = (node: unknown): void => {
    if (typeof node === "string") {
      for (const match of node.matchAll(/(?:^|\$\{)\/results\/(r[1-9]\d*)(?![\w])/g)) found.add(match[1]!);
    } else if (Array.isArray(node)) {
      node.forEach(walk);
    } else if (isRecord(node)) {
      const context = isRecord(node["event"]) && isRecord(node["event"]["context"]) ? node["event"]["context"] : {};
      for (const name of ["ref", "result"]) if (typeof context[name] === "string") pressed.add(context[name].trim().split("/")[0]!);
      Object.values(node).forEach(walk);
    }
  };
  walk(components);
  return { drawn: [...found], buttons: [...pressed] };
}

/** Whether they draw the map's layers, bound at a path or in a template's text. */
const drawsLayers = (components: readonly unknown[]): boolean => /(?:"|\$\{)\/layers(?![\w])/.test(JSON.stringify(components));

function quote(value: unknown, at: string): SavedQuote {
  const given = only(value, at, ["question", "answer", "targets"]);
  return { question: string(given["question"], `${at}.question`), answer: string(given["answer"], `${at}.answer`), targets: list(given["targets"], `${at}.targets`, handle) };
}

function answer(value: unknown, at: string): SavedAnswer {
  const given = only(value, at, ["title", "components", "layers?"]);
  const components = list(given["components"], `${at}.components`, (entry, where): SavedComponent => {
    if (!isRecord(entry)) refuse(`${where} is not a component.`);
    return { ...entry, id: text(entry["id"], `${where}.id`), component: text(entry["component"], `${where}.component`) };
  });
  once(components.map(({ id }) => id), `${at}.components`);
  if (!components.some(({ id }) => id === "root")) refuse(`${at}.components has no root.`);
  if (drawsLayers(components) !== (given["layers"] !== undefined)) refuse(`${at}.layers is ${given["layers"] === undefined ? "missing, and its components draw them" : "there, and its components draw none"}.`);
  return {
    title: string(given["title"], `${at}.title`), components,
    ...optional("layers", given["layers"], at, (layers, where) => ({
      rows: list(only(layers, where, ["rows"])["rows"], `${where}.rows`, (entry, each) => {
        const row = only(entry, each, LAYER_COLUMNS);
        return {
          layer: string(row["layer"], `${each}.layer`), title: string(row["title"], `${each}.title`), group: string(row["group"], `${each}.group`), shown: flag(row["shown"], `${each}.shown`),
          legend: list(row["legend"], `${each}.legend`, (drawn, one) => {
            const symbol = only(drawn, one, LEGEND_COLUMNS);
            return { label: string(symbol["label"], `${one}.label`), symbol: string(symbol["symbol"], `${one}.symbol`) };
          }),
        };
      }),
    })),
  };
}

const position = (value: unknown, at: string): number => (Number.isInteger(value) && (value as number) >= 0 ? value as number : refuse(`${at} is not a position.`));

function surface(value: unknown, at: string): SavedSurfaceEntry {
  const given = only(value, at, ["id", "dialogueText?", "answer?", "placed?", "question?"]);
  const id = given["id"];
  if (typeof id !== "string" || !/^turn-[1-9]\d*$/.test(id)) refuse(`${at}.id is not a turn's.`);
  const own = { id, ...optional("dialogueText", given["dialogueText"], at, text) };
  const of = ["answer", "placed", "question"].filter((name) => given[name] !== undefined);
  if (of.length !== 1) refuse(`${at} is ${of.length === 0 ? "none" : "more than one"} of an answer, one placed, and a question.`);
  if (of[0] === "answer") return { ...own, answer: answer(given["answer"], `${at}.answer`) };
  if (of[0] === "placed") {
    const placed = only(given["placed"], `${at}.placed`, ["key", "title", "shows"]);
    return { ...own, placed: { key: text(placed["key"], `${at}.placed.key`), title: text(placed["title"], `${at}.placed.title`), shows: list(placed["shows"], `${at}.placed.shows`, handle) } };
  }
  const question = only(given["question"], `${at}.question`, ["asked", "chosen", "replyTo?"]);
  const asked = list(question["asked"], `${at}.question.asked`, position);
  const chosen = list(question["chosen"], `${at}.question.chosen`, (each, where) => (each === null ? null : position(each, where)));
  if (asked.length === 0 || chosen.length !== asked.length) refuse(`${at}.question has ${asked.length} questions and ${chosen.length} choices.`);
  return { ...own, question: { asked, chosen, ...optional("replyTo", question["replyTo"], `${at}.question`, quote) } };
}

function entry(value: unknown, at: string): SavedEntry {
  if (!isRecord(value)) refuse(`${at} is not an entry.`);
  const kind = oneOf(value["kind"], ["user", "assistant", "step", "note", "error"] as const, `${at}.kind`);
  if (kind === "user") {
    const given = only(value, at, ["kind", "text", "replyTo?", "dialogueText?"]);
    return {
      kind, text: string(given["text"], `${at}.text`), ...optional("dialogueText", given["dialogueText"], at, text),
      ...optional("replyTo", given["replyTo"], at, (reply, where) => {
        const { question, answer: said } = only(reply, where, ["question", "answer"]);
        return { question: string(question, `${where}.question`), answer: string(said, `${where}.answer`) };
      }),
    };
  }
  if (kind === "assistant") {
    const given = only(value, at, ["kind", "text", "at", "quote?", "conditions?", "surface?"]);
    const time = given["at"];
    if (typeof time !== "string" || Number.isNaN(Date.parse(time))) refuse(`${at}.at is not a time.`);
    return {
      kind, text: string(given["text"], `${at}.text`), at: time, ...optional("quote", given["quote"], at, quote),
      ...optional("conditions", given["conditions"], at, (block, where) => {
        const counted = only(block, where, ["heading", "lines"]);
        return { heading: oneOf(counted["heading"], ["Counted", "Asked this turn"] as const, `${where}.heading`), lines: list(counted["lines"], `${where}.lines`, string) };
      }),
      ...optional("surface", given["surface"], at, surface),
    };
  }
  if (kind === "step") {
    const given = only(value, at, ["kind", "name", "text"]);
    return { kind, name: text(given["name"], `${at}.name`), text: string(given["text"], `${at}.text`) };
  }
  return { kind, text: string(only(value, at, ["kind", "text"])["text"], `${at}.text`) };
}

const surfaces = (entries: readonly SavedEntry[]): SavedSurfaceEntry[] => entries.flatMap((each) => (each.kind === "assistant" && each.surface ? [each.surface] : []));

/** The answers drawn in the chat, each with the id of its surface. */
export function answersDrawn({ entries }: Pick<SavedConversation, "entries">): { readonly id: string; readonly answer: SavedAnswer }[] {
  return surfaces(entries).flatMap((each) => ("answer" in each ? [{ id: each.id, answer: each.answer }] : []));
}

export function savedConversation(value: unknown, at: string): SavedConversation {
  const given = only(value, at, ["entries", "results"]);
  const entries = list(given["entries"], `${at}.entries`, entry);
  const results = savedResults(given["results"], `${at}.results`);
  once(surfaces(entries).map(({ id }) => id), `${at}.entries`);
  for (const { id, answer: drawn } of answersDrawn({ entries })) {
    const lacking = resultsNamed(drawn.components).drawn.find((each) => !results.results.some((result) => result.id === each));
    if (lacking) refuse(`${at}: the answer ${id} draws ${lacking}, which the record does not hold.`);
  }
  for (const each of surfaces(entries)) {
    const none = "question" in each ? each.question.asked.find((index) => index >= results.questions.length) : undefined;
    if (none !== undefined) refuse(`${at}: ${each.id} asks question ${none}, which the record does not hold.`);
  }
  return { entries, results };
}

/** The handles its entries name, besides what its answers draw. */
export function namedByEntries({ entries }: SavedConversation): string[] {
  const quotes = [
    ...entries.flatMap((each) => (each.kind === "assistant" && each.quote ? [each.quote] : [])),
    ...surfaces(entries).flatMap((each) => ("question" in each && each.question.replyTo ? [each.question.replyTo] : [])),
  ];
  return [...quotes.flatMap(({ targets }) => targets), ...surfaces(entries).flatMap((each) => ("placed" in each ? each.placed.shows : []))];
}
