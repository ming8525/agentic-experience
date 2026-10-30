/**
 * The tool a builder conversation produces an app through.
 *
 * Same strategy as `send_ui_to_client`, for the same reason: the schema is the
 * model's contract and the handler is the gate. The schema's enums are built
 * from the registry and from `ui-core`'s own catalogues, so a model is offered
 * exactly the capabilities, components and functions that exist — and
 * `readScopeSubmission` then re-checks every one of them, because a schema a
 * model generated against is not a filter anything ran.
 *
 * Two fields of a scope are deliberately **not** in the schema. `version` is
 * stamped by the app, and `catalogId` is derived from the app's id: a catalog
 * id is a URL that must not collide with another app's, and inviting a model to
 * invent one makes "a surface claiming the wrong catalog" a thing that can
 * happen at design time rather than only at generation time. The model chooses
 * what the app *is*; the app numbers it.
 *
 * What a submission can still get wrong, and so what the refusals are written
 * for: a capability nothing provides, a component or function the catalog does
 * not have, a capability that needs another one the app did not choose, and a
 * component subset that cannot draw the shapes the chosen capabilities declare.
 */

import {
  A2UI_BASIC_COMPONENTS,
  A2UI_BASIC_FUNCTIONS,
} from "@agentic-ui-experience/ui-core";

import type { CapabilityRegistry } from "../capability/registry.js";
import { array, fail, names, object, text } from "../capability/read-contract.js";
import { assertScopeCanRender } from "../scope/can-render.js";
import type { AppScope } from "../scope/contract.js";
import { parseAppScope } from "../scope/load-scope.js";

export const SCOPE_TOOL_NAME = "send_app_scope";

/**
 * Stamped rather than submitted. Every app the builder produces is a first
 * draft of itself; a version a model chose would say nothing true.
 */
export const BUILT_SCOPE_VERSION = "0.1.0-built";

/** The id has to survive being put in a URL, and in a filename after that. */
const SLUG = /^[a-z][a-z0-9-]{1,47}$/;

export function catalogIdFor(appId: string): string {
  return `https://agentic-workspace.invalid/scopes/${appId}/catalog.json`;
}

export interface ScopeToolSpec {
  readonly name: string;
  readonly description: string;
  /** JSON Schema, in the same form `createUISendToolSpec` produces one. */
  readonly parameters: Record<string, unknown>;
}

export function createScopeToolSpec(registry: CapabilityRegistry): ScopeToolSpec {
  return {
    name: SCOPE_TOOL_NAME,
    description: [
      "Submit the app you have designed. The app is this submission: a set of capabilities the app may use,",
      "the components and functions its generated screens may be drawn with, and what it is for.",
      "Submit it only once you know what the app is; ask the user first if you do not.",
      "Every name must come from the lists you were given — nothing here can invent a capability, a component",
      "or a function. If the submission is refused you will be told exactly what to change; submit again.",
    ].join(" "),
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["id", "intent", "capabilities", "componentNames", "functionNames"],
      properties: {
        id: {
          type: "string",
          pattern: SLUG.source,
          description: "A short lowercase slug naming the app, e.g. \"cafe-walks\". Lowercase letters, digits and hyphens.",
        },
        intent: {
          type: "string",
          description: "One or two sentences saying what the app is for and how its screens should read."
            + " This is the prior every generated screen is produced under. It may not promise anything the"
            + " chosen capabilities cannot do.",
        },
        capabilities: {
          type: "array",
          minItems: 1,
          items: { type: "string", enum: [...registry.names] },
          description: "The capabilities this app may use. Choose the fewest that do the job; a capability"
            + " that needs another one requires that one to be chosen as well.",
        },
        componentNames: {
          type: "array",
          minItems: 1,
          items: { type: "string", enum: [...A2UI_BASIC_COMPONENTS] },
          description: "The components its screens may be drawn with. Must include Text, a repeater for any"
            + " array the capabilities write, an input for any editable draft field, and Button for any write.",
        },
        functionNames: {
          type: "array",
          items: { type: "string", enum: [...A2UI_BASIC_FUNCTIONS] },
          description: "The render-time functions its screens may use, e.g. formatCurrency for money.",
        },
        descriptions: {
          type: "array",
          description: "Optional re-wording of a capability for the generating model. Wording only — it cannot"
            + " change what a capability does, its arguments, or what it writes.",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["capability", "description"],
            properties: {
              capability: { type: "string", enum: [...registry.names] },
              description: { type: "string" },
            },
          },
        },
      },
    },
  };
}

function readDescriptions(value: unknown, at: string, chosen: readonly string[]): Map<string, string> {
  const overrides = new Map<string, string>();
  if (value === undefined) return overrides;
  for (const [index, entry] of array(value, at, true).entries()) {
    const raw = object(entry, `${at}[${index}]`);
    const capability = text(raw["capability"], `${at}[${index}].capability`);
    if (!chosen.includes(capability)) {
      fail(
        `${at}[${index}].capability`,
        `re-words "${capability}", which this app does not use. It can only re-word what it chose: ${chosen.join(", ")}`,
      );
    }
    overrides.set(capability, text(raw["description"], `${at}[${index}].description`));
  }
  return overrides;
}

/**
 * Refuses a scope whose capability needs one the app left out.
 *
 * Not in `assertScopeCanRender`, because this is not about drawing — and not in
 * `parseAppScope`, because a single-capability scope over `describeSelection`
 * is a legitimate scope: its precondition is established by the user, not by
 * another capability. So only requirements that *some* capability provides are
 * enforced, and the refusal names the one to add.
 */
function assertPreconditionsReachable(scope: AppScope, registry: CapabilityRegistry): void {
  const chosen = scope.methods.map((method) => method.name);
  for (const name of chosen) {
    for (const requirement of registry.get(name)?.requires ?? []) {
      const sources = registry.capabilities
        .filter((capability) => capability.provides.includes(requirement))
        .map((capability) => capability.name);
      if (sources.length === 0) continue;
      if (sources.some((source) => chosen.includes(source))) continue;
      fail(
        `scope "${scope.id}"`,
        `chooses ${name}, which needs "${requirement}" before it can run, but none of the capabilities that `
        + `establish it (${sources.join(", ")}) is in this app. Add one of them, or drop ${name}.`,
      );
    }
  }
}

/**
 * Turns one `send_app_scope` call into a loaded app scope, or throws a
 * `ContractError` naming what to change.
 *
 * The thrown message is the whole repair mechanism, so every refusal below
 * either lists what is on offer or names the capability to add.
 */
export function readScopeSubmission(args: unknown, registry: CapabilityRegistry): AppScope {
  const raw = object(args, "the app submission");
  const id = text(raw["id"], "the app submission.id");
  if (!SLUG.test(id)) {
    fail("the app submission.id", `is "${id}"; it must be a short lowercase slug of letters, digits and hyphens`);
  }
  const capabilities = names(raw["capabilities"], "the app submission.capabilities");
  const overrides = readDescriptions(raw["descriptions"], "the app submission.descriptions", capabilities);

  const scope = parseAppScope({
    id,
    version: BUILT_SCOPE_VERSION,
    catalogId: catalogIdFor(id),
    componentNames: raw["componentNames"],
    functionNames: raw["functionNames"],
    intent: text(raw["intent"], "the app submission.intent"),
    methods: capabilities.map((capability) => {
      const description = overrides.get(capability);
      return description === undefined ? { capability } : { capability, description };
    }),
  }, registry);

  assertPreconditionsReachable(scope, registry);
  assertScopeCanRender(scope);
  return scope;
}

/** The scope as JSON, in the form the two hand-written app scopes are in. */
export function scopeToJson(scope: AppScope): string {
  return JSON.stringify({
    id: scope.id,
    version: scope.version,
    catalogId: scope.catalogId,
    componentNames: scope.componentNames,
    functionNames: scope.functionNames,
    intent: scope.intent,
    methods: scope.methods.map((method) => ({ capability: method.name, description: method.description })),
  }, null, 2);
}
