/**
 * A surface's inputs (`a2ui/inputs.ts`) are its queries': a query names the inputs it follows (`inputs: { <name>: ... }`,
 * `MapSession.askWith`), a value of its layer's field, a shape a user draws, or a value of another layer's field as its
 * place; the surface places one control for each name, an AttributeInput for a value, a Draw for a shape, and each asks
 * the queries naming them again as it is set, with no model, or, where the surface has a Run, all at its press. Each
 * holds only with the others, so a surface is refused that has a control for a name no query it shows follows, a name
 * followed with no control or the wrong one, or a name followed in two ways. Run alone asks again the queries within the view or on the
 * selection (`MapResult.view`, `MapResult.selection`), as they are at the press, which no one writes either: the map is
 * the user's.
 *
 * What the user set is the surface's own, at `/inputs/<name>/...` in its data model: only a panel follows it, so it is
 * given there (`withInputs`), and an answer in the chat, which never changes, is refused one (`app-agent.ts`). The shape
 * drawn is the Host's, kept per panel; `/inputs/<name>/drawn` holds only its words, and `/inputs/<name>/distance` how far
 * from it the user asks, where the queries drawn within name a distance. The values an AttributeInput offers to pick, and
 * those it suggests for a text, are the Host's at `/inputs/<name>/options` and `/inputs/<name>/suggested`.
 */

import type { SurfaceCheck } from "@agentic-workspace/a2ui/catalog.js";
import type { AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { attributeInputApi, drawApi, RUN } from "@agentic-workspace/a2ui/inputs.js";
import { componentsOf, type SurfaceComponent } from "@agentic-workspace/a2ui/tree.js";
import { inputPath } from "@agentic-workspace/map/data-model.js";
import type { InputEditor, ResultInput } from "@agentic-workspace/map/result-inputs.js";
import type { MapResult, ResultStore } from "@agentic-workspace/map/results.js";
import type { UserInputs } from "@agentic-workspace/map/session.js";
import { boundResults } from "./result-bindings.js";

/**
 * The event a Run press sends, with what is set for each input by its name: a value or several, a text, or a Draw's
 * distance; with no Run, what an input sends as it is set, and what the Host sends once a shape is drawn.
 */
export const RUN_ACTION = "run";

/** The event a Draw's tool sends, with its input's name (`name`) and the tool (`tool`), or "" to clear what is drawn. */
export const DRAW_ACTION = "draw";

/** The event an AttributeInput sends as typing pauses, with its name (`name`) and what is typed (`typed`), for the values to suggest. */
export const SUGGEST_ACTION = "suggest";

const INPUT_COMPONENTS: readonly string[] = [attributeInputApi.name, drawApi.name, RUN];

/** Whether a surface draws an input, which only a panel follows. */
export function drawsInputs(messages: readonly AgentToRendererMessage[]): boolean {
  return componentsOf(messages).some((component) => INPUT_COMPONENTS.includes(component.component));
}

/**
 * Whether a result is asked again with what a panel's user set: it follows an input `given` sets. What Run asks again,
 * and the Host's trial of a surface (`surface-trial.ts`).
 */
export function asksWith(result: MapResult | undefined, given: UserInputs): boolean {
  return (result?.inputs ?? []).some((input) => given.has(input.name));
}

/** The inputs the results a surface shows follow, by name, each as the first result following it names it. */
export function inputsFollowed(messages: readonly AgentToRendererMessage[], store: ResultStore): Map<string, ResultInput> {
  const followed = new Map<string, ResultInput>();
  for (const id of boundResults(messages)) for (const input of store.get(id)?.inputs ?? []) if (!followed.has(input.name)) followed.set(input.name, input);
  return followed;
}

/** The control an input is set with: an AttributeInput for a value, a Draw for a shape. */
const controlOf = (input: ResultInput): string => (input.form === "drawn" ? drawApi.name : attributeInputApi.name);

/** How an input is followed, as two queries following one name must agree. */
function formOf(input: ResultInput): string {
  const starts = input.form !== "drawn" && input.initial ? `, starting at ${input.initial.map((value) => JSON.stringify(value)).join(", ")}` : "";
  if (input.form === "field") return `a value of ${input.field}, ${input.operator}${input.unit ? ` ${input.unit}` : ""}${starts}`;
  if (input.form === "place") return `a value of ${input.field} of layer "${input.layerId}" as its place${input.distance ? `, within ${input.distance.value} ${input.distance.units}` : ""}${starts}`;
  return `a shape drawn${input.distance ? `, within ${input.distance.value} ${input.distance.units}` : ""}`;
}

const nameOf = (component: SurfaceComponent): string | undefined => (typeof component["name"] === "string" ? component["name"] : undefined);

/**
 * Every input the queries a surface shows follow has one control, of its kind, and every control sets one of them; a Run
 * asks with them, or with the view or the selection. What each query follows is its result's (`MapResult.inputs`): the session refused one naming anything else.
 */
export function inputChecks(store: ResultStore): SurfaceCheck {
  return (messages) => {
    const components = componentsOf(messages);
    const controls = components.filter((component) => component.component === attributeInputApi.name || component.component === drawApi.name);
    const runs = components.filter((component) => component.component === RUN);
    const bound = boundResults(messages);
    const followed = inputsFollowed(messages, store);
    const takenIn = bound.filter((id) => store.get(id)?.view !== undefined || store.get(id)?.selection !== undefined);
    if (controls.length === 0 && runs.length === 0 && followed.size === 0) return undefined;
    const reasons: string[] = [];
    // One name, one way: each query following it follows it alike.
    for (const id of bound) {
      for (const input of store.get(id)?.inputs ?? []) {
        const first = followed.get(input.name)!;
        if (formOf(input) !== formOf(first)) reasons.push(`inputs.${input.name} is ${formOf(first)} in one query and ${formOf(input)} in ${id}: one input is set one way`);
      }
    }
    for (const [name, input] of followed) {
      const own = controls.filter((component) => nameOf(component) === name);
      const kind = controlOf(input);
      if (own.length === 0) {
        reasons.push(`the queries follow inputs.${name}, but nothing sets it: add ${kind}(name="${name}", none="<words while nothing is ${kind === drawApi.name ? "drawn" : "set"}>")`);
      } else if (own.length > 1) {
        reasons.push(`more than one control sets inputs.${name}: one input, one control`);
      } else if (own[0]!.component !== kind) {
        reasons.push(`inputs.${name} is ${formOf(input)}, set with ${kind}, not ${own[0]!.component}`);
      }
    }
    for (const component of controls) {
      const name = nameOf(component);
      if (name === undefined || !followed.has(name)) {
        reasons.push(`${component.component} "${component.id}" sets ${name === undefined ? "no input" : `inputs.${name}`}, which no result the surface shows follows`
          + ` (inputs: { ${name ?? "<name>"}: ... } in its query)`);
      }
    }
    if (runs.length > 0 && controls.length === 0 && takenIn.length === 0) {
      reasons.push("Run has nothing set or drawn to ask with, nor a query within the view or on the selection to ask again:"
        + " it goes with an AttributeInput or a Draw, or a query with spatial { view: true }, selection or spatial { selection }");
    }
    return reasons.length > 0
      ? {
        reason: [...new Set(reasons)].join("; "),
        advice: "An input is a name its queries follow and one control for it: a value of a field, inputs: { <name>: { field, operator } } and"
          + " AttributeInput(name=\"<name>\", none=\"<words while nothing is set>\"); a value of another layer's field as the place, inputs: { <name>: { spatial:"
          + " { layer, field } } } and AttributeInput(name); a shape the user draws, inputs: { <name>: { spatial: { drawn: true } } } (a distance and units"
          + " for a point, which the user may change) and Draw(name=\"<name>\", none=\"<words while nothing is drawn>\"). Each asks as it is set; a"
          + " Run(label=\"<what it does>\") holds them until pressed, and alone asks again, as they are then, the queries within the view or on the selection.",
      }
      : undefined;
  };
}

/** How an AttributeInput is set, as its queries compare its field (`InputEditor`): a place's value is picked. */
function kindOf(input: ResultInput): InputEditor {
  return input.form === "field" ? input.editor : "pick";
}

/** Editors typed in, where Enter sends what Run does. */
const TYPED: readonly InputEditor[] = ["text", "number", "numbers", "count"];

/** Editors set with two values, from and to. */
const RANGES: readonly InputEditor[] = ["numbers", "dates"];

/**
 * The surface as a panel draws it: each AttributeInput keeps what is set at `/inputs/<name>/value`, offering the Host's
 * values at `/inputs/<name>/options` where they are picked, or suggesting them at `/inputs/<name>/suggested` and asking
 * for them as a text is typed; a Draw shows the words for what is drawn at `/inputs/<name>/drawn` and sends its tool, and
 * keeps how far from it at `/inputs/<name>/distance` where the queries drawn within name a distance; each none to begin
 * with, the distance the queries' own, a value what the result ran with (its initial). Each Run, and Enter in a box,
 * sends every input; a Run over none, only the press. With no Run, each input sends itself alone as it is set: a value
 * picked, a text left, a Draw's distance set (and the Host once a shape is drawn).
 */
export function withInputs(messages: readonly AgentToRendererMessage[], store: ResultStore): AgentToRendererMessage[] {
  const copy = structuredClone(messages) as AgentToRendererMessage[];
  const components = componentsOf(copy);
  const followed = inputsFollowed(messages, store);
  const starts: [path: string, value: unknown][] = [];
  const sent: Record<string, unknown> = {};
  const atOnce = !components.some((component) => component.component === RUN);
  for (const component of components) {
    const name = nameOf(component);
    const input = name === undefined ? undefined : followed.get(name);
    if (!input || !name) continue;
    if (component.component === drawApi.name && input.form === "drawn") {
      component["drawn"] = { "@path": inputPath(name, "drawn") };
      component["draw"] = { event: { name: DRAW_ACTION, context: { name } } };
      starts.push([inputPath(name, "drawn"), ""]);
      if (input.distance) {
        component["distance"] = { "@path": inputPath(name, "distance") };
        component["units"] = input.distance.units;
        starts.push([inputPath(name, "distance"), String(input.distance.value)]);
        sent[name] = { "@path": inputPath(name, "distance") };
      } else {
        sent[name] = "";
      }
    }
    if (component.component === attributeInputApi.name && input.form !== "drawn") {
      const kind = kindOf(input);
      component["kind"] = kind;
      component["value"] = { "@path": inputPath(name, "value") };
      const values = input.values ?? [];
      starts.push([inputPath(name, "value"), kind === "picks" ? values : RANGES.includes(kind) ? [String(values[0] ?? ""), String(values[1] ?? "")]
        : kind === "pick" ? values[0] ?? "" : String(values[0] ?? "")]);
      if (atOnce) component["atOnce"] = true;
      if (input.form === "field" && input.unit) component["unit"] = input.unit;
      if (kind === "text") {
        component["suggestions"] = { "@path": inputPath(name, "suggested") };
        component["suggest"] = { event: { name: SUGGEST_ACTION, context: { name, typed: { "@path": inputPath(name, "value") } } } };
        starts.push([inputPath(name, "suggested"), []]);
      } else if (kind === "pick" || kind === "picks") {
        component["options"] = { "@path": inputPath(name, "options") };
        starts.push([inputPath(name, "options"), []]);
      }
      sent[name] = { "@path": inputPath(name, "value") };
    }
  }
  for (const component of components) {
    // With no Run, each control asks with its own input alone, so the queries following the others are left as they are.
    const name = nameOf(component);
    if (atOnce && name !== undefined && name in sent && (component.component === attributeInputApi.name || component["distance"] !== undefined)) {
      component["run"] = { event: { name: RUN_ACTION, context: { [name]: sent[name] } } };
    } else if (component.component === RUN || (component.component === attributeInputApi.name && TYPED.includes(component["kind"] as InputEditor))) {
      component["run"] = { event: { name: RUN_ACTION, context: sent } };
    }
  }
  const surfaceId = copy.flatMap((message) => ("createSurface" in message ? [message.createSurface.surfaceId] : []))[0];
  return surfaceId === undefined ? copy : [
    ...copy, ...starts.map(([path, value]) => ({ version: "1.0" as const, updateDataModel: { surfaceId, path, value } })),
  ];
}
