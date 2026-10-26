/**
 * Turns a scope into the prompt that generates one turn's surface.
 *
 * The model is asked for structure only. It never chooses which service
 * method runs — that is still the app's decision — and it never sees the
 * Host's data, only the declared shape of it and a bounded summary. So the
 * prompt's whole job is to say: here is what you may draw with, here is where
 * the values already are, draw the surface.
 */

import type { ScopedCatalog } from "../a2ui/scoped-catalog.js";
import type { AppScope } from "../scope/food-scope.js";
import type { FieldSpec, MethodSpec, ShapeSpec } from "../service/food-service.js";

/**
 * Lists a shape's fields.
 *
 * Nested arrays get their absolute path spelled out, because that is the
 * string a `{ componentId, path }` template needs and composing it from a
 * parent path plus a field name is exactly the kind of thing worth not
 * asking a model to do. Fields inside an array are relative instead, which
 * is what bindings in a template scope actually take.
 */
function describeFields(fields: readonly FieldSpec[], indent: string, base: string | null): string[] {
  return fields.flatMap((field) => {
    const where = base === null ? field.name : `${base}/${field.name}`;
    if (field.type === "object[]") {
      return [
        `${indent}${where}  (array — iterate it with { componentId, path: "${where}" }; the fields below are relative paths inside the template)`
        + (field.note ? `  — ${field.note}` : ""),
        ...describeFields(field.fields ?? [], `${indent}  `, null),
      ];
    }
    return [`${indent}${where}: ${field.type}${field.note ? `  — ${field.note}` : ""}`];
  });
}

function describeShape(label: string, shape: ShapeSpec): string[] {
  const isArray = shape.kind === "object[]";
  const header = isArray
    ? `  ${label} ${shape.path}  (array — iterate it with { componentId, path: "${shape.path}" }; the fields below are relative paths inside the template)`
    : `  ${label} ${shape.path}`;
  return [
    `${header}${shape.note ? `  — ${shape.note}` : ""}`,
    ...describeFields(shape.fields, "    ", isArray ? null : shape.path),
  ];
}

function describeMethod(method: MethodSpec): string {
  const params = method.input
    .map((param) => `${param.name}${param.required ? "" : "?"}: ${param.type}`)
    .join(", ");
  const gate = method.effect === "write" ? "  [write: only a user click may trigger it; you cannot call it]" : "";
  const context = method.input.map((param) => param.name).join(", ");
  return [
    `${method.name}(${params})${gate}`,
    `  ${method.description}`,
    // The action name is how the app finds the method to run next, so it has
    // to be stated. The first live run failed here: the model invented a
    // sensible name, nothing matched it, and the click did nothing at all.
    `  To trigger it from a button: action.event.name = "${method.name}", and the context keys must be ${context}`,
    ...describeShape("writes", method.output),
    ...(method.seed ? describeShape("and derives an editable draft at", method.seed) : []),
  ].join("\n");
}

export function describeServiceContract(scope: AppScope): string {
  return [
    "Everything this app can do is listed below. The Host has already run the method, and the data is at the paths marked below;",
    "your only job is to draw the surface that renders it.",
    "",
    ...scope.methods.map(describeMethod),
  ].join("\n");
}

/** Rules that are about this app rather than about A2UI. */
const APP_RULES: readonly string[] = [
  "Emit only createSurface and updateComponents. Do not emit updateDataModel — the Host has already written the data, and writing it again only overwrites it with values you made up.",
  "Every name, price and quantity on screen must be bound to one of the paths listed above; do not write such a value as a literal. Fixed wording like titles and button labels is literal.",
  "For repeated content, use one template component plus { componentId, path } over the array; do not hand-write N copies. Binding paths inside a template are relative to the current array item (write \"name\", not \"/result/menu/items/0/name\").",
  "Every path that appears in a submit button's action.event.context must be displayed by some component on the same screen; only identifiers such as ids are exempt.",
  "Money fields are in cents, so render them as currency with formatCurrency(value: divide(thatField, 100), currency: 'CNY').",
  "Redraw the whole screen every turn, and the root component's id must be \"root\".",
  "A button's action.event.name must be one of the method names listed above; do not invent one. The app uses that name to decide which method to run next.",
  // The harness always registers read_file and task. Neither has anything to
  // offer here, and a call to either just costs a round trip.
  "Do not call any tool. Everything you need for this turn is in this message; answer directly and give the <a2ui-json>.",
];

export interface SurfacePromptOptions {
  readonly scope: AppScope;
  readonly scoped: ScopedCatalog;
}

export function buildSurfaceSystemPrompt({ scope, scoped }: SurfacePromptOptions): string {
  return [
    `You generate the interface for a food-ordering app. The app's intent: ${scope.intent}`,
    "",
    scoped.instructions,
    "",
    `createSurface's catalogId must be "${scope.catalogId}", not A2UI's generic basic catalog id.`,
    "",
    "== This app's service contract ==",
    describeServiceContract(scope),
    "",
    "== This app's rules ==",
    ...APP_RULES.map((rule, index) => `${index + 1}. ${rule}`),
  ].join("\n");
}

export interface TurnContext {
  /** What the user did or said that produced this turn. */
  readonly userIntent: string;
  /** The method the app already ran, and what it wrote. */
  readonly calledMethod: MethodSpec;
  /** The bounded projection of the result. Never the full data. */
  readonly agentSummary: unknown;
  readonly surfaceId: string;
}

export function buildTurnMessage(turn: TurnContext): string {
  const paths = [turn.calledMethod.output.path, ...(turn.calledMethod.seed ? [turn.calledMethod.seed.path] : [])];
  return [
    `User intent: ${turn.userIntent}`,
    `Already run: ${turn.calledMethod.name}`,
    `Data written to: ${paths.join(", ")}`,
    `Result summary (a summary only — the full data is at the paths above; do not hard-code values from this summary into the surface):`,
    JSON.stringify(turn.agentSummary),
    "",
    `Emit this turn's surface. Use "${turn.surfaceId}" as the surfaceId.`,
  ].join("\n");
}
