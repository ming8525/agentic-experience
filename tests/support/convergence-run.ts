/**
 * The measurement this slice exists to take.
 *
 * Giving the model capabilities turns a turn from two model calls into an
 * unbounded loop, on a transport that **replays no reasoning** (`AGENTS.md`,
 * the ArcGIS section): the adapter neither requests nor replays encrypted
 * reasoning, so the model loses its chain of thought between tool rounds and
 * the tool result text is all the next round has. Whether a multi-step turn
 * converges under that is the one unknown that could overturn the design, so
 * it is measured before anything is built on top of it.
 *
 * Not a `*.test.ts`: it needs a live endpoint and a token, so it cannot be
 * part of `pnpm test` without making the suite depend on a service. Run it
 * deliberately:
 *
 *   ARCGIS_TOKEN=… ARCGIS_BASE_URL=… ARCGIS_MODEL=… \
 *     node --import tsx tests/support/convergence-run.ts
 *
 * What a pass looks like, decided before the numbers exist so the bar cannot
 * move to meet them:
 *
 *   - at least 9 of 10 turns end in a renderable surface or, where the request
 *     is a question, in text;
 *   - in the multi-step turns, no capability is called twice with the same
 *     arguments — that is the specific shape "the model forgot what it already
 *     did" takes when reasoning is not replayed.
 *
 * If it fails, the retreat is already chosen: one capability call per turn,
 * with composition expressed as task-shaped capabilities instead
 * (`reorderLastOrder` rather than three CRUD calls). That loses composition
 * and loses nothing about safety.
 */

import { createScopedCatalog } from "@agentic-workspace/core/a2ui/scoped-catalog.js";
import { createSurfaceAgent } from "@agentic-workspace/runtime/agent/surface-agent.js";
import { createFoodHost } from "@agentic-workspace/providers/food/food-service.js";
import { describeWorkspace, readWorkspace, workspacePathsOf } from "@agentic-workspace/runtime/agent/workspace.js";
import type { SpecA2UIMessage } from "@agentic-ui-experience/ui-core";
import type { DialogueMessage } from "@agentic-workspace/runtime/agent/surface-prompt.js";
import { FOOD_SCOPE, identityPathsOf } from "./example-scopes.js";
import { FOOD_SURFACE_ID } from "./food-turns.js";

/**
 * Ten requests. Four of them need more than one capability call, and the last
 * two are aimed at the failure mode this run is looking for rather than at
 * the happy path:
 *
 *   - "both menus" needs the same capability twice, and the second call
 *     overwrites the first at `/result/menu`. The expected answer is a text
 *     comparison with one menu drawn — a known limitation, recorded rather
 *     than papered over, because distinguishing output paths by argument is a
 *     later slice.
 *   - "what did I have open" needs the workspace snapshot, which is the only
 *     thing standing in for the reasoning the transport drops.
 */
const REQUESTS: readonly { readonly text: string; readonly steps: "one" | "many" | "none" }[] = [
  { text: "I want Sichuan food", steps: "one" },
  { text: "show me the menu at Shu Flavor House", steps: "many" },
  { text: "find somewhere Sichuan and show me its menu", steps: "many" },
  { text: "what Cantonese places are there?", steps: "one" },
  { text: "pick the one that arrives soonest and show me what it has", steps: "many" },
  { text: "is there anything under 30 minutes away?", steps: "one" },
  { text: "compare the menus at Shu Flavor House and Chuanyu Diner", steps: "many" },
  { text: "what am I looking at right now?", steps: "none" },
  { text: "add two Mapo Tofu", steps: "none" },
  { text: "thanks", steps: "none" },
];

interface TurnRecord {
  readonly request: string;
  readonly expected: "one" | "many" | "none";
  readonly called: readonly string[];
  readonly drew: number;
  readonly ms: number;
  readonly error?: string;
  readonly repeated?: string;
}

function connection() {
  const token = process.env["ARCGIS_TOKEN"];
  const baseURL = process.env["ARCGIS_BASE_URL"];
  const model = process.env["ARCGIS_MODEL"];
  if (!token || !baseURL || !model) {
    throw new Error("set ARCGIS_TOKEN, ARCGIS_BASE_URL and ARCGIS_MODEL");
  }
  return { token, baseURL, model };
}

/** A capability called twice with the same arguments, which is the tell. */
function repeatedCall(calls: readonly { name: string; args: string }[]): string | undefined {
  const seen = new Set<string>();
  for (const call of calls) {
    const key = `${call.name}(${call.args})`;
    if (seen.has(key)) return key;
    seen.add(key);
  }
  return undefined;
}

async function main(): Promise<void> {
  const scoped = createScopedCatalog({
    id: FOOD_SCOPE.catalogId,
    componentNames: FOOD_SCOPE.componentNames,
    functionNames: FOOD_SCOPE.functionNames,
  });
  const host = createFoodHost(FOOD_SCOPE.methods);
  // One data model for the whole run, so the snapshot a turn sees is what the
  // previous turn actually wrote — the point of the last two requests.
  const written = new Map<string, unknown>();
  const calls: { name: string; args: string }[] = [];

  const agent = createSurfaceAgent({
    scope: FOOD_SCOPE,
    scoped,
    connection: connection(),
    identityPaths: identityPathsOf(FOOD_SCOPE),
    invoke: (name, args) => {
      calls.push({ name, args: JSON.stringify(args) });
      return host.invoke(FOOD_SURFACE_ID, { method: name, args, origin: "agent" });
    },
    onCalled: (_method, messages: readonly SpecA2UIMessage[]) => {
      for (const message of messages) {
        if ("updateDataModel" in message) {
          written.set(message.updateDataModel.path ?? "/", message.updateDataModel.value);
        }
      }
    },
  });

  const history: DialogueMessage[] = [];
  const records: TurnRecord[] = [];

  for (const request of REQUESTS) {
    calls.length = 0;
    const snapshot = readWorkspace(
      { get: (path) => written.get(path) },
      workspacePathsOf(FOOD_SCOPE.methods),
    );
    const started = Date.now();
    try {
      const turn = await agent.generate({
        userIntent: request.text,
        history: [...history],
        workspace: describeWorkspace(snapshot),
        surfaceId: FOOD_SURFACE_ID,
      });
      history.push({ role: "user", text: request.text });
      if (turn.text) history.push({ role: "assistant", text: turn.text });
      records.push({
        request: request.text,
        expected: request.steps,
        called: turn.called,
        drew: turn.messages.length,
        ms: Date.now() - started,
        ...(repeatedCall(calls) ? { repeated: repeatedCall(calls)! } : {}),
      });
    } catch (error) {
      history.push({ role: "user", text: request.text });
      records.push({
        request: request.text,
        expected: request.steps,
        called: calls.map((call) => call.name),
        drew: 0,
        ms: Date.now() - started,
        error: (error as Error).message,
      });
    }
  }

  const answered = records.filter((record) => record.drew > 0 || (record.called.length === 0 && !record.error));
  const multi = records.filter((record) => record.expected === "many");
  console.table(records.map((record) => ({
    request: record.request.slice(0, 44),
    want: record.expected,
    calls: record.called.join(" → ") || "—",
    drew: record.drew,
    ms: record.ms,
    note: record.repeated ? `repeated ${record.repeated}` : record.error?.slice(0, 60) ?? "",
  })));
  console.log(`answered ${answered.length}/${records.length} (bar: 9)`);
  console.log(`multi-step turns that composed: ${multi.filter((r) => r.called.length > 1).length}/${multi.length}`);
  console.log(`turns with a repeated identical call: ${records.filter((r) => r.repeated).length} (bar: 0)`);
  console.log(`median turn: ${[...records].map((r) => r.ms).sort((a, b) => a - b)[Math.floor(records.length / 2)]}ms`);
}

await main();
