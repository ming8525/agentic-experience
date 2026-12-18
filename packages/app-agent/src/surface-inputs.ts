/**
 * A surface's inputs (`a2ui/inputs.ts`) are its queries': a query names the
 * group a user chooses of a breakdown (`<id>/chosen`, `MapSession.choose`), a
 * Choice over that breakdown's rows lets the user choose it, and Run asks the
 * queries naming it again with the group chosen, with no model. A query may name
 * the shape a user draws as its place (`spatial: { drawn: true }`) the same way,
 * with a Draw, which lets the user set how far from it where the query names a
 * distance, and a field to match a text a user types in (`typed`), with a
 * TextBox. Each holds only with the others, so a surface is refused that has a
 * Choice, Draw or TextBox no query is asked with, a query within a group no
 * Choice offers, a shape no Draw draws or a text no TextBox takes, or any of
 * them without Run. Run alone asks again the queries within the view or on the
 * selection (`MapResult.view`, `MapResult.selection`), as they are at the press,
 * which no one writes either: the map is the user's.
 *
 * What the user chose is the surface's own, at `/inputs/<id>` in its data
 * model: only a panel follows it, so it is given there (`withInputs`), and an
 * answer in the chat, which never changes, is refused one (`app-agent.ts`). The
 * shape drawn is the Host's, kept per panel; `/inputs/drawn` holds only its words, and `/inputs/distance` how far from
 * it the user asks, where the queries drawn within name a distance. The text typed is at `/inputs/typed`, and the
 * field's values the Host suggests for it at `/inputs/suggested`.
 */

import type { SurfaceCheck } from "@agentic-workspace/a2ui/catalog.js";
import type { AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { choiceApi, drawApi, RUN, textBoxApi } from "@agentic-workspace/a2ui/inputs.js";
import { boundPath } from "@agentic-workspace/a2ui/table.js";
import { componentsOf } from "@agentic-workspace/a2ui/tree.js";
import { chosenHandle, DISTANCE, DRAWN, inputPath, parseResultPath, resultPath, SUGGESTED, TYPED, type MapResult, type ResultStore } from "@agentic-workspace/map/results.js";
import type { UserInputs } from "@agentic-workspace/map/session.js";
import { boundResults } from "./result-bindings.js";

/** The event a Run press sends, with the row chosen for each input by the breakdown it chooses of. */
export const RUN_ACTION = "run";

/** The event a Draw's tool sends, with the tool (`tool`), or "" to clear what is drawn. */
export const DRAW_ACTION = "draw";

/** The event a TextBox sends as typing pauses, with what is typed (`typed`), for the values to suggest for it. */
export const SUGGEST_ACTION = "suggest";

const INPUT_COMPONENTS: readonly string[] = [choiceApi.name, drawApi.name, textBoxApi.name, RUN];

/** Whether a surface draws an input, which only a panel follows. */
export function drawsInputs(messages: readonly AgentToRendererMessage[]): boolean {
  return componentsOf(messages).some((component) => INPUT_COMPONENTS.includes(component.component));
}

/**
 * Whether a result is asked again with what a panel's user set: it names an input `given` sets, a breakdown it chooses
 * of, the shape drawn or the text typed. What Run asks again, and the Host's trial of a surface (`surface-trial.ts`).
 */
export function asksWith(result: MapResult | undefined, given: UserInputs): boolean {
  return (result?.chosen ?? []).some((input) => given.chosen?.has(input.of) ?? false)
    || (result?.drawn !== undefined && given.drawn !== undefined) || (result?.typed !== undefined && given.typed !== undefined);
}

/** The breakdown a choice offers the rows of, when its options bind a whole result's rows. */
export function offered(component: Record<string, unknown>): string | undefined {
  const path = boundPath(component, "options");
  const named = path === undefined ? undefined : parseResultPath(path);
  return named?.part === "rows" && named.row === undefined ? named.id : undefined;
}

/**
 * A Choice offers a breakdown's groups, a query the surface shows is asked within each, and Run asks them. Which
 * breakdowns a query is asked within is its result's (`MapResult.chosen`): the session refused one naming anything else.
 */
export function inputChecks(store: ResultStore): SurfaceCheck {
  return (messages) => {
    const components = componentsOf(messages);
    const choices = components.filter((component) => component.component === choiceApi.name);
    const draws = components.filter((component) => component.component === drawApi.name);
    const boxes = components.filter((component) => component.component === textBoxApi.name);
    const runs = components.filter((component) => component.component === RUN);
    // The inputs the queries it shows are asked within, each with the first result that names it.
    const named = new Map<string, string>();
    const bound = boundResults(messages);
    for (const id of bound) {
      for (const input of store.get(id)?.chosen ?? []) if (!named.has(input.of)) named.set(input.of, id);
    }
    const drawnIn = bound.filter((id) => store.get(id)?.drawn !== undefined);
    const typedIn = bound.filter((id) => store.get(id)?.typed !== undefined);
    const takenIn = bound.filter((id) => store.get(id)?.view !== undefined || store.get(id)?.selection !== undefined);
    const setting = choices.length + draws.length + boxes.length;
    if (setting === 0 && runs.length === 0 && named.size === 0 && drawnIn.length === 0 && typedIn.length === 0) return undefined;
    const reasons: string[] = [];
    const wrong = choices.filter((component) => store.get(offered(component) ?? "")?.kind !== "statistics");
    if (wrong.length > 0) {
      reasons.push(`choice ${wrong.map((component) => `"${component.id}"`).join(", ")} offers options that are not the rows of a breakdown`
        + " (a queryFeatures with groupBy and statistics)");
    }
    const over = choices.flatMap((component) => offered(component) ?? []);
    const twice = [...new Set(over.filter((id, index) => over.indexOf(id) !== index))];
    if (twice.length > 0) reasons.push(`more than one choice offers the rows of ${twice.join(", ")}: one Choice is one input`);
    for (const [of, id] of named) {
      if (!over.includes(of)) {
        reasons.push(`${id} is asked within ${chosenHandle(of)}, the group a user chooses of ${of}, but no Choice offers ${of}'s rows:`
          + ` add Choice(options=$${resultPath(of, "rows")}, ...)`);
      }
    }
    const idle = [...new Set(over.filter((of) => store.get(of)?.kind === "statistics" && !named.has(of)))];
    if (idle.length > 0) {
      reasons.push(`the choice of ${idle.join(", ")} chooses nothing: no result the surface shows is asked within ${idle.map(chosenHandle).join(", ")}`
        + ` (base "${chosenHandle(idle[0]!)}" on the same layer, or spatial { ref: "${chosenHandle(idle[0]!)}" } in or near it)`);
    }
    if (draws.length > 1) reasons.push("more than one Draw: what a user draws is one input");
    if (drawnIn.length > 0 && draws.length === 0) {
      reasons.push(`${drawnIn.join(", ")} ${drawnIn.length === 1 ? "is" : "are"} asked within the shape a user draws (spatial { drawn: true }), but nothing lets them`
        + " draw: add Draw(none=\"<words while nothing is drawn>\")");
    }
    const distances = [...new Set(drawnIn.flatMap((id) => {
      const distance = store.get(id)?.drawn?.distance;
      return distance ? [`${distance.value} ${distance.units}`] : [];
    }))];
    if (distances.length > 1) {
      reasons.push(`the queries asked within the shape a user draws name different distances from it (${distances.join(", ")}): a user sets one,`
        + " so give them the same distance and units");
    }
    if (draws.length > 0 && drawnIn.length === 0) {
      reasons.push("Draw draws nothing the surface asks within: no result it shows is asked with spatial { drawn: true }");
    }
    if (boxes.length > 1) reasons.push("more than one TextBox: what a user types is one input");
    if (typedIn.length > 0 && boxes.length === 0) {
      reasons.push(`${typedIn.join(", ")} ${typedIn.length === 1 ? "is" : "are"} asked with the text a user types (typed { field }), but nothing lets them`
        + " type it: add TextBox(none=\"<words while it is empty>\")");
    }
    if (boxes.length > 0 && typedIn.length === 0) {
      reasons.push("TextBox takes a text nothing the surface asks with: no result it shows is asked with typed { field }");
    }
    if (setting > 0 && runs.length === 0) reasons.push("nothing asks with what is chosen, drawn or typed: add Run(label=\"<what it does>\")");
    if (runs.length > 0 && setting === 0 && takenIn.length === 0) {
      reasons.push("Run has nothing chosen, drawn or typed to ask with, nor a query within the view or on the selection to ask again:"
        + " it goes with a Choice, a Draw or a TextBox, or a query with spatial { view: true }, selection or spatial { selection }");
    }
    return reasons.length > 0
      ? {
        reason: reasons.join("; "),
        advice: "An input is three parts: a breakdown of the groups to choose from, a query asked within the one chosen"
          + " (base \"<id>/chosen\", or spatial { ref: \"<id>/chosen\" } for another layer), and Choice(options=$/results/<id>/rows,"
          + " key=\"<group column>\", none=\"<words for none>\") with Run(label=\"<what it does>\") in the surface. A shape the user"
          + " draws is two: a query asked within it (spatial { drawn: true }, and a distance and units for a point, which the user may change),"
          + " and Draw(none=\"<words while nothing is drawn>\") with Run;"
          + " a text the user types too: a query matching it (typed { field: \"<string field>\" }), and TextBox(none=\"<words while it is"
          + " empty>\") with Run. Run alone asks again, as they are then, the queries within the view or on the selection.",
      }
      : undefined;
  };
}

/**
 * The surface as a panel draws it: each choice keeps what is chosen at `/inputs/<id>` of the breakdown it offers, a
 * Draw shows the words for what is drawn at `/inputs/drawn` and sends its tool, and keeps how far from it at
 * `/inputs/distance` where the queries drawn within name a distance, and a TextBox keeps what is typed at
 * `/inputs/typed`, each none ("") to begin with, the distance the queries' own; a TextBox also shows the values the Host
 * suggests at `/inputs/suggested` and asks for them with what is typed. Each Run, and Enter in a TextBox, sends every
 * input, and a Run over none, only the press.
 */
export function withInputs(messages: readonly AgentToRendererMessage[], store: ResultStore): AgentToRendererMessage[] {
  const copy = structuredClone(messages) as AgentToRendererMessage[];
  const components = componentsOf(copy);
  const distance = boundResults(messages).flatMap((id) => store.get(id)?.drawn?.distance ?? [])[0];
  const starts = new Map<string, string>();
  let suggesting = false;
  const inputs = components.flatMap((component) => {
    if (component.component === drawApi.name) {
      component["drawn"] = { "@path": inputPath(DRAWN) };
      component["draw"] = { event: { name: DRAW_ACTION, context: {} } };
      if (!distance) return [DRAWN];
      component["distance"] = { "@path": inputPath(DISTANCE) };
      component["units"] = distance.units;
      starts.set(DISTANCE, String(distance.value));
      return [DRAWN, DISTANCE];
    }
    if (component.component === textBoxApi.name) {
      component["value"] = { "@path": inputPath(TYPED) };
      component["suggestions"] = { "@path": inputPath(SUGGESTED) };
      component["suggest"] = { event: { name: SUGGEST_ACTION, context: { [TYPED]: { "@path": inputPath(TYPED) } } } };
      suggesting = true;
      return [TYPED];
    }
    const of = component.component === choiceApi.name ? offered(component) : undefined;
    if (of === undefined) return [];
    component["value"] = { "@path": inputPath(of) };
    return [of];
  });
  for (const component of components) {
    if (component.component !== RUN && component.component !== textBoxApi.name) continue;
    component["run"] = { event: { name: RUN_ACTION, context: Object.fromEntries(inputs.map((of) => [of, { "@path": inputPath(of) }])) } };
  }
  const surfaceId = copy.flatMap((message) => ("createSurface" in message ? [message.createSurface.surfaceId] : []))[0];
  return surfaceId === undefined ? copy : [
    ...copy, ...inputs.map((of) => ({ version: "1.0" as const, updateDataModel: { surfaceId, path: inputPath(of), value: starts.get(of) ?? "" } })),
    ...(suggesting ? [{ version: "1.0" as const, updateDataModel: { surfaceId, path: inputPath(SUGGESTED), value: [] } }] : []),
  ];
}
