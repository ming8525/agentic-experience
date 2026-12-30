/**
 * What an answer kept with a saved workspace is held to before it is drawn again. It was accepted once, by the checks a
 * model's surface goes through and with what the Host puts in, and is kept as it was compiled; so what is checked is that a
 * record holds nothing a catalog does not draw or a click does not answer: its components, each by its own schema, its
 * functions, what its buttons and controls send, and where its links and pictures go. That its data is there is the record's
 * own check (`definition/workspace-conversation.ts`). The map's layers of today are not looked at: it shows what was there.
 */

import { CHART } from "@agentic-workspace/a2ui/chart.js";
import type { AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { FIELD_ROWS } from "@agentic-workspace/a2ui/field-text.js";
import { LINK } from "@agentic-workspace/a2ui/link.js";
import { PICTURE, pictureApi } from "@agentic-workspace/a2ui/picture.js";
import { SWATCH } from "@agentic-workspace/a2ui/swatch.js";
import { childIds, everyEvent, functionsCalled, type SurfaceComponent } from "@agentic-workspace/a2ui/tree.js";
import { AppDefinitionError, type AppCatalogName } from "@agentic-workspace/definition/app-definition.js";
import { answersDrawn } from "@agentic-workspace/definition/workspace-conversation.js";
import type { WorkspaceRecord } from "@agentic-workspace/definition/workspace-record.js";
import { CLICKABLE_ACTIONS } from "@agentic-workspace/app-agent/actions.js";
import { answerCatalog, type AnswerCatalog } from "@agentic-workspace/app-agent/answer-catalog.js";

/** A component as its part's checks read one a model wrote: without what the Host put in for a picture's feature or a chart's codes. */
function asWritten(component: SurfaceComponent): SurfaceComponent {
  if (component.component === pictureApi.name) {
    const { layer: _, feature: __, ...rest } = component;
    return component["attachment"] === true ? rest as SurfaceComponent : component;
  }
  const unwrap = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(unwrap);
    if (!node || typeof node !== "object") return node;
    const record = node as Record<string, unknown>;
    if (record["@call"] === FIELD_ROWS) return (record["args"] as { rows?: unknown } | undefined)?.rows;
    return Object.fromEntries(Object.entries(record).map(([key, value]) => [key, unwrap(value)]));
  };
  return unwrap(component) as SurfaceComponent;
}

/** What is wrong with an answer's components, if anything. */
export function answerProblem(components: readonly SurfaceComponent[], { catalog }: Pick<AnswerCatalog, "catalog">): string | undefined {
  const ids = new Set(components.map(({ id }) => id));
  for (const { id, component, ...properties } of components) {
    const drawn = catalog.components.get(component);
    if (!drawn) return `“${id}” is a ${component}, which the catalog does not have`;
    const read = drawn.schema.safeParse(properties);
    if (!read.success) return `“${id}” is no ${component} the catalog draws: ${read.error.issues.map(({ path, message }: { path: readonly PropertyKey[]; message: string }) => `${path.join(".")} ${message}`).join("; ")}`;
    const lacking = childIds({ id, component, ...properties }, catalog.componentRefMap).find((child) => !ids.has(child));
    if (lacking) return `“${id}” holds “${lacking}”, which is not there`;
  }
  const unknown = functionsCalled(components).find((name) => !catalog.functions.has(name));
  if (unknown) return `it calls ${unknown}, which the catalog does not have`;
  const event = everyEvent(components).find((name) => !(CLICKABLE_ACTIONS as readonly string[]).includes(name));
  if (event) return `it sends “${event}”, which nothing answers`;
  const written = [{ version: "1.0", createSurface: { surfaceId: "kept", catalogId: catalog.id, components: components.map(asWritten) } }] as unknown as AgentToRendererMessage[];
  return [LINK, PICTURE, SWATCH, CHART].flatMap((part) => part.checks ?? []).map((check) => check(written)?.reason).find((reason) => reason !== undefined);
}

/** Throws where an answer kept in `record` is not one this page draws: read back, or about to be written. */
export const checkKeptAnswers: (record: WorkspaceRecord) => void = (() => {
  // One for each set of catalogs, as a list of workspaces reads many records.
  const composed = new Map<string, AnswerCatalog>();
  return ({ catalogs = [], conversation }) => {
    const names = [...catalogs].sort() as AppCatalogName[];
    const catalog = composed.get(names.join()) ?? answerCatalog(names);
    composed.set(names.join(), catalog);
    for (const { id, answer } of answersDrawn(conversation)) {
      const problem = answerProblem(answer.components, catalog);
      if (problem) throw new AppDefinitionError(`workspace.conversation: the answer ${id} cannot be drawn: ${problem}.`);
    }
  };
})();
