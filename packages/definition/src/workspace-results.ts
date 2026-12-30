/** The results a saved workspace's conversation still needs, read back strictly (`map/src/saved-state.ts`, `SavedResults`). */

import type { ColumnFormat } from "@agentic-workspace/map/columns.js";
import { INPUT_EDITORS, INPUT_NAME, INPUT_OPERATORS, TIME_UNITS, type InputValue, type ResultInput } from "@agentic-workspace/map/result-inputs.js";
import { MAX_RESULT_ROWS, type Counted, type KeptCondition, type LapsedResult, type ReadingQuestion } from "@agentic-workspace/map/results.js";
import type { SavedResult, SavedResults } from "@agentic-workspace/map/saved-state.js";
import { DISTANCE_UNITS } from "@agentic-workspace/map/session-tools.js";
import { isRecord } from "./app-definition.js";
import { flag, list, number, oneOf, once, only, optional, refuse, string, text } from "./record-reading.js";
import { condition, extent, handle, ids, placeId, shape } from "./workspace-map-state.js";

/** A result's id: a handle naming no row. */
export function resultId(value: unknown, at: string): string {
  return typeof value === "string" && /^r[1-9]\d*$/.test(value) ? value : refuse(`${at} is not a result's id.`);
}

const yes = (value: unknown, at: string): true => (value === true ? true : refuse(`${at} is not true.`));

function made(value: unknown, at: string): Record<string, unknown> {
  return isRecord(value) ? value : refuse(`${at} is not a query's arguments.`);
}

function kept(value: unknown, at: string): KeptCondition {
  const given = only(value, at, ["from", "description", "where?", "opened?"]);
  const from = given["from"];
  return {
    from: typeof from === "string" && from.startsWith("p") ? placeId(from, `${at}.from`) : handle(from, `${at}.from`), description: text(given["description"], `${at}.description`),
    ...optional("where", given["where"], at, text), ...optional("opened", given["opened"], at, yes),
  };
}

const keptAll = (value: unknown, at: string) => list(value, at, kept);

function counted(value: unknown, at: string): Counted {
  const given = only(value, at, ["where?", "by?", "filter?", "place?", "cut?"]);
  return Object.assign({}, ...["where", "by", "filter", "place", "cut"].map((name) => optional(name, given[name], at, text))) as Counted;
}

function inputValues(value: unknown, at: string): InputValue[] {
  return list(value, at, (each, where) => (typeof each === "string" || typeof each === "number" ? each : refuse(`${where} is not a value.`)));
}

function distance(value: unknown, at: string) {
  const far = only(value, at, ["value", "units"]);
  return { value: number(far["value"], `${at}.value`), units: oneOf(far["units"], DISTANCE_UNITS, `${at}.units`) };
}

function input(value: unknown, at: string): ResultInput {
  if (!isRecord(value)) refuse(`${at} is not an input.`);
  const form = oneOf(value["form"], ["field", "drawn", "place"] as const, `${at}.form`);
  const given = only(value, at, ["name", "text?", "form", ...(form === "field" ? ["field", "operator", "editor", "unit?", "values?", "initial?"]
    : form === "drawn" ? ["shape?", "distance?"] : ["layerId", "field", "values?", "initial?", "distance?"])]);
  const name = given["name"];
  const own = { name: typeof name === "string" && INPUT_NAME.test(name) ? name : refuse(`${at}.name is no input's name.`), ...optional("text", given["text"], at, text) };
  const set = { ...optional("values", given["values"], at, inputValues), ...optional("initial", given["initial"], at, inputValues) };
  const far = optional("distance", given["distance"], at, distance);
  if (form === "drawn") return { ...own, form, ...optional("shape", given["shape"], at, shape), ...far };
  const field = text(given["field"], `${at}.field`);
  if (form === "place") return { ...own, form, layerId: text(given["layerId"], `${at}.layerId`), field, ...set, ...far };
  return {
    ...own, form, field, operator: oneOf(given["operator"], INPUT_OPERATORS, `${at}.operator`), editor: oneOf(given["editor"], INPUT_EDITORS, `${at}.editor`),
    ...optional("unit", given["unit"], at, (unit, where) => oneOf(unit, TIME_UNITS, where)), ...set,
  };
}

function format(value: unknown, at: string): ColumnFormat {
  const given = only(value, at, ["codes?", "places?", "grouping?"]);
  return {
    ...optional("codes", given["codes"], at, (codes, where) => list(codes, where, (entry, each) => {
      const { code, name } = only(entry, each, ["code", "name"]);
      return { code: inputValues([code], `${each}.code`)[0]!, name: string(name, `${each}.name`) };
    })),
    ...optional("places", given["places"], at, number), ...optional("grouping", given["grouping"], at, flag),
  };
}

/** A row's cells, each a value as a service answers one. */
function row(value: unknown, at: string): Record<string, unknown> {
  if (!isRecord(value)) refuse(`${at} is not a row.`);
  const wrong = Object.entries(value).find(([, cell]) => cell !== null && typeof cell !== "string" && typeof cell !== "number" && typeof cell !== "boolean");
  return wrong ? refuse(`${at}.${wrong[0]} is not a value.`) : value;
}

function result(value: unknown, at: string): SavedResult {
  const given = only(value, at, [
    "id", "layerId", "description", "kind", "condition", "spatial?", "kept?", "counted?", "opened?", "rowConditions?", "layerFilter?", "layerFilterWords?", "ranInside?", "view?",
    "selection?", "waitingOn?", "inputs?", "total", "cut?", "unheld?", "columns", "rows", "formats?", "objectIdField?", "asked", "definition",
  ]);
  const own = <T>(name: string, read: (value: unknown, at: string) => T) => optional(name, given[name], at, read);
  const rows = list(given["rows"], `${at}.rows`, row);
  if (rows.length > MAX_RESULT_ROWS) refuse(`${at}.rows holds more than ${MAX_RESULT_ROWS}.`);
  const rowConditions = own("rowConditions", (value, where) => list(value, where, (entry, each) => {
    const { where: clause, label } = only(entry, each, ["where", "label?"]);
    return { where: text(clause, `${each}.where`), ...optional("label", label, each, string) };
  }));
  return {
    id: resultId(given["id"], `${at}.id`), layerId: text(given["layerId"], `${at}.layerId`), description: text(given["description"], `${at}.description`),
    kind: oneOf(given["kind"], ["features", "statistics"] as const, `${at}.kind`), condition: condition(given["condition"], `${at}.condition`),
    ...own("spatial", text), ...own("kept", keptAll), ...own("counted", counted), ...own("opened", yes), ...rowConditions, ...own("layerFilter", text), ...own("layerFilterWords", text),
    ...own("ranInside", (value, where) => {
      const inside = only(value, where, ["condition", "placeWords?"]);
      return { condition: condition(inside["condition"], `${where}.condition`), ...optional("placeWords", inside["placeWords"], where, text) };
    }),
    ...own("view", extent),
    ...own("selection", (value, where) => {
      const on = only(value, where, ["layerId", "objectIds"]);
      return { layerId: text(on["layerId"], `${where}.layerId`), objectIds: ids(on["objectIds"], `${where}.objectIds`) };
    }),
    ...own("waitingOn", string), ...own("inputs", (value, where) => list(value, where, input)), total: number(given["total"], `${at}.total`),
    ...own("cut", (value, where) => oneOf(value, ["query", "cap"] as const, where)), ...own("unheld", (value, where) => list(value, where, string)),
    columns: list(given["columns"], `${at}.columns`, text), rows,
    ...own("formats", (value, where) => (isRecord(value) ? Object.fromEntries(Object.entries(value).map(([name, each]) => [name, format(each, `${where}.${name}`)])) : refuse(`${where} is not an object.`))),
    ...own("objectIdField", text), asked: made(given["asked"], `${at}.asked`), definition: made(given["definition"], `${at}.definition`),
  };
}

function lapsed(value: unknown, at: string): LapsedResult {
  const given = only(value, at, ["id", "layerId", "description", "kept?", "opened?", "definition", "now?"]);
  return {
    id: resultId(given["id"], `${at}.id`), layerId: text(given["layerId"], `${at}.layerId`), description: text(given["description"], `${at}.description`),
    ...optional("kept", given["kept"], at, keptAll), ...optional("opened", given["opened"], at, yes), definition: made(given["definition"], `${at}.definition`), ...optional("now", given["now"], at, resultId),
  };
}

function question(value: unknown, at: string): ReadingQuestion {
  const given = only(value, at, ["layer", "field", "compared", "readings"]);
  const layer = only(given["layer"], `${at}.layer`, ["id", "title"]);
  const field = only(given["field"], `${at}.field`, ["name", "label"]);
  return {
    layer: { id: text(layer["id"], `${at}.layer.id`), title: string(layer["title"], `${at}.layer.title`) }, field: { name: text(field["name"], `${at}.field.name`), label: string(field["label"], `${at}.field.label`) },
    compared: list(given["compared"], `${at}.compared`, string), readings: list(given["readings"], `${at}.readings`, string),
  };
}

export function savedResults(value: unknown, at: string): SavedResults {
  const given = only(value, at, ["next", "results", "lapsed", "layers", "these", "questions"]);
  const results = list(given["results"], `${at}.results`, result);
  const gone = list(given["lapsed"], `${at}.lapsed`, lapsed);
  const all = [...results, ...gone];
  once(all.map(({ id }) => id), at);
  const next = number(given["next"], `${at}.next`);
  const late = all.find(({ id }) => Number(id.slice(1)) >= next);
  if (!Number.isInteger(next) || next < 1 || late) refuse(`${at}.next is ${next}, which ${late ? `${late.id} is not before` : "is no result's number"}.`);
  const layers = list(given["layers"], `${at}.layers`, (entry, where) => {
    const layer = only(entry, where, ["layerId", "title"]);
    return { layerId: text(layer["layerId"], `${where}.layerId`), title: string(layer["title"], `${where}.title`) };
  });
  const untitled = all.find(({ layerId }) => !layers.some((layer) => layer.layerId === layerId));
  if (untitled) refuse(`${at}.layers has no "${untitled.layerId}", which ${untitled.id} is on.`);
  return {
    next, results, lapsed: gone, layers,
    these: list(given["these"], `${at}.these`, (entry, where) => {
      const each = only(entry, where, ["id", "text", "layerId", "byFilter?"]);
      return { id: handle(each["id"], `${where}.id`), text: text(each["text"], `${where}.text`), layerId: text(each["layerId"], `${where}.layerId`), ...optional("byFilter", each["byFilter"], where, flag) };
    }),
    questions: list(given["questions"], `${at}.questions`, (entry, where) => {
      const asked = only(entry, where, ["question", "values"]);
      return { question: question(asked["question"], `${where}.question`), values: list(asked["values"], `${where}.values`, string) };
    }),
  };
}

/** The handles and the places the results name. */
export function namedByResults({ results, lapsed: gone, these }: SavedResults): { readonly handles: string[]; readonly places: string[] } {
  const kept = [...results, ...gone].flatMap((each) => (each.kept ?? []).map(({ from }) => from));
  const near = results.flatMap(({ condition: own, ranInside }) => [own, ...(ranInside ? [ranInside.condition] : [])])
    .flatMap(({ spatial }) => (spatial && "place" in spatial.source ? [spatial.source.place] : []));
  return {
    handles: [...these.map(({ id }) => id), ...gone.flatMap(({ now }) => now ?? []), ...kept.filter((from) => !from.startsWith("p"))],
    places: [...near, ...kept.filter((from) => from.startsWith("p"))],
  };
}
