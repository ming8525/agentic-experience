/**
 * One turn, with the model replaced by a script.
 *
 * Everything between "the model called a tool" and "the runtime ingests it" is
 * exercised here: which capabilities become tools, the Host gate a tool call
 * passes through, catalog validation, the app's own rules, the repair the tool
 * result is supposed to provoke, and the shape of the failure when repair runs
 * out. A live run that fails can then be read as a prompt problem rather than
 * a wiring one.
 *
 * The forced tool choice is gone and is asserted absent: forcing the send tool
 * on every model call would end the loop before a second capability call could
 * happen, which is the whole point of giving the model capabilities.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { createScopedCatalog } from "@agentic-workspace/core/a2ui/scoped-catalog.js";
import { createFoodHost } from "@agentic-workspace/providers/food/food-service.js";
import { createSurfaceAgent, MAX_SURFACE_ATTEMPTS, SurfaceGenerationError } from "@agentic-workspace/runtime/agent/surface-agent.js";
import { FOOD_SCOPE, identityPathsOf } from "./support/example-scopes.js";
import { FOOD_SURFACE_ID } from "./support/food-turns.js";
import { ScriptedModel, type ScriptStep } from "./support/scripted-model.js";

/** One scripted model turn: a capability call, a submission, or closing text. */
type Step =
  | { readonly runs: string; readonly args: Record<string, unknown> }
  | { readonly submits: unknown }
  | { readonly says: string };

function stepOf(step: Step): ScriptStep {
  if ("says" in step) return step;
  if ("runs" in step) return { calls: step.runs, args: step.args };
  return { calls: "send_ui_to_client", args: { messages: step.submits, surfaceId: FOOD_SURFACE_ID } };
}

/**
 * The capability call a drawing turn starts with.
 *
 * Every test below that expects a surface to be *required* needs one: a turn
 * that ran nothing is allowed to end in words, so without this the refusals
 * would simply not happen.
 */
const RUNS_GET_MENU = { runs: "getMenu", args: { restaurantId: "r-shuwei" } } as const;

const scoped = createScopedCatalog({
  id: FOOD_SCOPE.catalogId,
  componentNames: FOOD_SCOPE.componentNames,
  functionNames: FOOD_SCOPE.functionNames,
});

const getMenu = FOOD_SCOPE.methods.find((method) => method.name === "getMenu")!;

/** A turn the user typed. The model decides what, if anything, to run. */
const TURN = {
  userIntent: "show me the menu at Shu Flavor House",
  history: [],
  surfaceId: FOOD_SURFACE_ID,
};

function surface(components: unknown[]): unknown {
  return [
    { version: "v0.9.1", createSurface: { surfaceId: FOOD_SURFACE_ID, catalogId: FOOD_SCOPE.catalogId } },
    { version: "v0.9.1", updateComponents: { surfaceId: FOOD_SURFACE_ID, components } },
  ];
}

/**
 * A real Host, because a tool call is only interesting if it is gated.
 *
 * A stub would let the test assert that the model called something; this lets
 * it assert what the Host did about it — which is the part that has to hold
 * when the caller is a model rather than a click.
 */
function agentRunning(script: readonly Step[], identityPaths = identityPathsOf(FOOD_SCOPE)) {
  const model = new ScriptedModel(script.map(stepOf));
  const host = createFoodHost(FOOD_SCOPE.methods);
  const called: string[] = [];
  const agent = createSurfaceAgent({
    scope: FOOD_SCOPE,
    scoped,
    model,
    identityPaths,
    invoke: (name, args) => host.invoke(FOOD_SURFACE_ID, { method: name, args, origin: "agent" }),
    onCalled: (method) => called.push(method.name),
  });
  return { agent, model, host, called };
}


const GOOD_MENU = surface([
  { id: "root", component: "Column", children: ["title", "lines", "submit"] },
  { id: "title", component: "Text", variant: "h3", text: { path: "/result/menu/restaurantName" } },
  { id: "lines", component: "List", children: { componentId: "line", path: "/draft/order/lines" } },
  { id: "line", component: "Row", children: ["check", "price"] },
  { id: "check", component: "CheckBox", label: { path: "name" }, value: { path: "checked" } },
  {
    id: "price",
    component: "Text",
    text: { call: "formatCurrency", args: { value: { call: "divide", args: { a: { path: "priceCents" }, b: 100 } }, currency: "CNY" }, returnType: "string" },
  },
  {
    id: "submit",
    component: "Button",
    child: "submit-label",
    action: {
      event: {
        name: "createOrder",
        context: { restaurantId: { path: "/draft/order/restaurantId" }, lines: { path: "/draft/order/lines" } },
      },
    },
  },
  { id: "submit-label", component: "Text", text: "Place order" },
]);

const SLIDER_SURFACE = surface([
  { id: "root", component: "Slider", label: "Spice level", min: 0, max: 5, value: 2 },
]);

const DATA_WRITING_SURFACE = [
  ...(GOOD_MENU as unknown[]),
  {
    version: "v0.9.1",
    updateDataModel: {
      surfaceId: FOOD_SURFACE_ID,
      path: "/draft/order/lines",
      // The failure this rule exists for: prices the model typed itself.
      value: [{ itemId: "m-mapo", name: "Mapo Tofu", priceCents: 1, checked: true }],
    },
  },
];

const UNDISPLAYED_TOTAL_SURFACE = surface([
  { id: "root", component: "Column", children: ["label", "submit"] },
  { id: "label", component: "Text", text: "Total ¥50" },
  { id: "submit-label", component: "Text", text: "Place order" },
  {
    id: "submit",
    component: "Button",
    child: "submit-label",
    action: { event: { name: "createOrder", context: { totalCents: { path: "/draft/order/totalCents" } } } },
  },
]);

test("an accepted submission becomes ingestable messages, with the prose kept apart", async () => {
  const { agent } = agentRunning([{ submits: GOOD_MENU }, { says: "Sure — here is the menu." }]);
  const result = await agent.generate(TURN);
  assert.equal(result.text, "Sure — here is the menu.");
  assert.equal(result.messages.length, 2);
  assert.ok("createSurface" in result.messages[0]!);
  assert.ok("updateComponents" in result.messages[1]!);
});

test("a capability's whole result reaches the model, with the paths it landed at", async () => {
  // The reversal: the Host used to hand-write an `agentSummary` and the
  // surface agent only ever saw that. Now the tool returns what the provider
  // wrote, and the size question is the harness's — which is why the result
  // says where the data *is*, so the model binds to the path rather than
  // retyping the values it can now see.
  const { agent, model } = agentRunning([
    RUNS_GET_MENU, { submits: GOOD_MENU }, { says: "Here it is." },
  ]);
  await agent.generate(TURN);
  const sent = model.seen.join("\n");
  assert.ok(sent.includes("/result/menu"), "result path missing");
  assert.ok(sent.includes("/draft/order"), "seed path missing");
  assert.match(sent, /getMenu ran: 1 result at/);
  assert.match(sent, /do not copy these values into a component as a literal/);
  assert.ok(sent.includes("Shu Flavor House"));
  // The full menu, prices included — the thing a summary used to withhold.
  assert.ok(sent.includes("\"priceCents\": 2800"), "the price should reach the model now");
});

test("a turn message carries the conversation and the screen, not past tool results", async () => {
  const { agent, model } = agentRunning([{ says: "Which one did you mean?" }]);
  await agent.generate({
    userIntent: "the second one",
    history: [
      { role: "user", text: "find me somewhere for noodles" },
      { role: "assistant", text: "Here are three." },
    ],
    workspace: "On screen right now:\n{\n  \"/result/restaurants\": []\n}",
    surfaceId: FOOD_SURFACE_ID,
  });
  const sent = model.seen.join("\n");
  assert.match(sent, /User: find me somewhere for noodles/);
  assert.match(sent, /You: Here are three\./);
  assert.match(sent, /On screen right now/);
  assert.match(sent, /User: the second one/);
});

test("the tool table is the scope's read capabilities, and never its writes", async () => {
  // A write is absent rather than present-and-always-refused: a tool whose
  // every call fails teaches the model a lesson that stops being true as soon
  // as the confirmation card exists.
  const { agent, model } = agentRunning([{ says: "ok" }]);
  await agent.generate(TURN);
  assert.ok(model.boundTools.includes("searchRestaurants"));
  assert.ok(model.boundTools.includes("getMenu"));
  assert.ok(!model.boundTools.includes("createOrder"), "a write must not be a tool");
  assert.ok(FOOD_SCOPE.methods.some((method) => method.name === "createOrder"),
    "the scope should still declare the write this asserts is absent");
});

test("the Host gates a model's call exactly as it gates a click", async () => {
  // The tool is not a second door. `getMenu` with an id nothing matches is
  // refused by the provider, and the refusal is addressed to the model.
  const { agent, model, called } = agentRunning([
    { runs: "getMenu", args: { restaurantId: "r-nonexistent" } },
    { says: "I could not find that restaurant." },
  ]);
  const result = await agent.generate(TURN);
  assert.deepEqual(called, [], "a refused call must not be reported as a call");
  assert.deepEqual(result.messages, [], "a turn that ran nothing may end in words");
  assert.match(model.seen.at(-1)!, /getMenu was refused \(not_found\)/);
});

test("an argument the contract does not declare is refused, not passed through", async () => {
  const { agent, model } = agentRunning([
    { runs: "getMenu", args: { restaurantId: "r-shuwei", limit: "3" } },
    { says: "Sorry." },
  ]);
  await agent.generate(TURN);
  assert.match(model.seen.at(-1)!, /getMenu was refused \(invalid_args\).*unexpected argument "limit"/s);
  assert.match(model.seen.at(-1)!, /Fix the arguments this message names/);
});

test("the tools are the app's, plus the two the harness refuses to drop", async () => {
  // `tools: []` is not a tool-free agent: the standard middleware registers
  // ls, read_file, write_file, edit_file, delete, glob, grep and task. This is
  // the narrowest the harness allows. `read_file` has a job now rather than
  // merely being tolerated — it is how the model reads back a tool result the
  // middleware evicted to a file.
  const { agent, model } = agentRunning([{ submits: GOOD_MENU }, { says: "Here it is." }]);
  await agent.generate(TURN);
  assert.deepEqual(model.boundTools.sort(),
    ["getMenu", "read_file", "searchRestaurants", "send_ui_to_client", "task"]);
});

test("no tool is forced, because forcing one would end composition", async () => {
  // `forceTool` pins the choice on every model call, so forcing the send tool
  // after the first capability call would make a second call impossible —
  // and "find a noodle place then show me its menu" is two calls whose second
  // argument comes out of the first. The rule it used to guarantee is enforced
  // after the loop instead; see the two tests at the end of this file.
  const { agent, model } = agentRunning([
    RUNS_GET_MENU, { submits: GOOD_MENU }, { says: "Here it is." },
  ]);
  await agent.generate(TURN);
  assert.deepEqual(model.toolChoices, [undefined, undefined, undefined]);
});

test("a second capability call may use what the first returned", async () => {
  const { agent, called } = agentRunning([
    { runs: "searchRestaurants", args: { query: "Sichuan" } },
    RUNS_GET_MENU,
    { submits: GOOD_MENU },
    { says: "Shu Flavor House looks best — here is its menu." },
  ]);
  const result = await agent.generate({
    userIntent: "find somewhere Sichuan and show me the menu",
    history: [],
    surfaceId: FOOD_SURFACE_ID,
  });
  assert.deepEqual(called, ["searchRestaurants", "getMenu"]);
  assert.deepEqual(result.called, ["searchRestaurants", "getMenu"]);
  assert.equal(result.messages.length, 2);
});

test("a rejected surface is repaired inside the same generate call", async () => {
  const { agent, model } = agentRunning([
    RUNS_GET_MENU,
    { submits: SLIDER_SURFACE },
    { submits: GOOD_MENU },
    { says: "Sorry about that — here is the menu." },
  ]);
  const result = await agent.generate(TURN);

  assert.equal(result.messages.length, 2);
  assert.equal(result.text, "Sorry about that — here is the menu.");
  assert.equal(model.calls, 4, "repair should not need a second generate()");

  // What the model was told, which is the only reason it could repair.
  const refusal = model.seen.at(-1)!;
  assert.match(refusal, /was not accepted \(attempt 1 of 3\)/);
  assert.match(refusal, /Slider/);
  // Since 0.0.1-beta.11 the catalog's own message is one the model can act on:
  // it names what is available instead of telling whoever builds the catalog
  // to register something. We no longer add a line of our own here, so this
  // asserts the upstream wording — if a future version regresses it, the
  // refusal goes back to being unactionable and this fails.
  assert.match(refusal, /Available components: Text, Row, Column, List, Card, Divider, Button, CheckBox, TextField/);
  assert.match(refusal, /Replace this component with an available component/);
  assert.doesNotMatch(refusal, /What to do:/);
  assert.match(refusal, /2 attempts left/);
});

test("the refusal for a label-shaped Button says child holds an id", async () => {
  // The live failure. `Button { label }` is refused upstream in a form the
  // model can act on — except for the one sentence the flattened type drops,
  // that `child` is *the id of another component*. Repairing from the upstream
  // message alone gives `child: "View the menu"`, which the next test shows is
  // accepted by everything and renders nothing. So this branch gets the one
  // line back, and only when the refusal is about such a property.
  const { agent, model } = agentRunning([
    RUNS_GET_MENU,
    { submits: surface([
      { id: "root", component: "Column", children: ["menuBtn"] },
      { id: "menuBtn", component: "Button", label: "View the menu", action: { event: { name: "getMenu", context: { restaurantId: "r-shuwei" } } } },
    ]) },
    { submits: GOOD_MENU },
    { says: "Here is the menu." },
  ]);
  await agent.generate(TURN);

  const refusal = model.seen.at(-1)!;
  assert.match(refusal, /"child" \(required\): string/, "the upstream wording this advice exists to complete");
  assert.match(refusal, /What to do: child and children hold the id of another component/);
  assert.match(refusal, /component: "Text", text: "\.\.\."/, "the advice shows the Text-beside-Button shape");
});

test("a Button whose child is its label text is refused, not drawn blank", async () => {
  // Nothing upstream checks that a component id resolves: this passes the
  // catalog, passes the normalizer, and renders a button with nothing in it.
  // Same class as the invented function name in `AGENTS.md`'s known limits,
  // and silent in the same way — which is why it is refused here instead.
  const { agent, model } = agentRunning([
    RUNS_GET_MENU,
    { submits: surface([
      { id: "root", component: "Column", children: ["menuBtn"] },
      { id: "menuBtn", component: "Button", child: "View the menu", action: { event: { name: "getMenu", context: { restaurantId: "r-shuwei" } } } },
    ]) },
    { submits: GOOD_MENU },
    { says: "Here is the menu." },
  ]);
  const result = await agent.generate(TURN);

  const refusal = model.seen.at(-1)!;
  assert.match(refusal, /"menuBtn" \(Button\) names "View the menu" in its child/);
  assert.match(refusal, /What to do: child and children hold the id of another component/);
  assert.equal(result.messages.length, 2, "and the repair is what reaches the runtime");
});

test("a rejected surface is never what gets returned", async () => {
  const { agent } = agentRunning([
    RUNS_GET_MENU,
    { submits: DATA_WRITING_SURFACE },
    { submits: GOOD_MENU },
    { says: "Fixed." },
  ]);
  const result = await agent.generate(TURN);
  assert.ok(!result.messages.some((message) => "updateDataModel" in message));
  assert.equal(result.messages.length, 2);
});

test("a surface that writes the data model is refused, and the refusal says why", async () => {
  const { agent, model } = agentRunning([RUNS_GET_MENU, { submits: DATA_WRITING_SURFACE }, { says: "I cannot." }]);
  await assert.rejects(agent.generate(TURN), (error: unknown) => {
    assert.ok(error instanceof SurfaceGenerationError);
    assert.match(error.detail ?? "", /writes the data model/);
    return true;
  });
  assert.match(model.seen.at(-1)!, /Remove that updateDataModel message/);
});

test("a surface that submits a total it never displays is refused", async () => {
  const { agent, model } = agentRunning([RUNS_GET_MENU, { submits: UNDISPLAYED_TOTAL_SURFACE }, { says: "I cannot." }]);
  await assert.rejects(agent.generate(TURN), (error: unknown) => {
    assert.match((error as SurfaceGenerationError).detail ?? "", /totalCents/);
    return true;
  });
  assert.match(model.seen.at(-1)!, /add a component that displays that path|drop it from the button/);
});

test("an identity path in a submit action does not need to be displayed", async () => {
  // `/draft/order/restaurantId` is in GOOD_MENU's submit context and on no
  // component; it passes only because the scope declares it as identity.
  const { agent } = agentRunning([{ submits: GOOD_MENU }, { says: "Here it is." }]);
  await assert.doesNotReject(agent.generate(TURN));

  const strict = agentRunning([RUNS_GET_MENU, { submits: GOOD_MENU }, { says: "I cannot." }], []);
  await assert.rejects(strict.agent.generate(TURN), (error: unknown) => {
    assert.match((error as SurfaceGenerationError).detail ?? "", /restaurantId/);
    return true;
  });
});

test("a surface targeting another app's catalog is refused", async () => {
  const foreign = [
    { version: "v0.9.1", createSurface: { surfaceId: FOOD_SURFACE_ID, catalogId: "https://a2ui.org/specification/v0_9/basic_catalog.json" } },
    { version: "v0.9.1", updateComponents: { surfaceId: FOOD_SURFACE_ID, components: [{ id: "root", component: "Text", text: "hi" }] } },
  ];
  const { agent, model } = agentRunning([RUNS_GET_MENU, { submits: foreign }, { says: "I cannot." }]);
  await assert.rejects(agent.generate(TURN), /could not produce a surface/);
  // The refusal names this app's catalog, so the model has the id to correct
  // to. `createUISendNormalizer` makes this check now, so the wording is the
  // package's rather than ours.
  assert.match(model.seen.at(-1)!, /createSurface\.catalogId must be '.*food-ordering/);
});

test("the messages argument is accepted as a JSON string rather than spending a repair", async () => {
  // Not what the tool description asks for, but a shape models reach for, and
  // one that costs nothing to absorb.
  const { agent, model } = agentRunning([{ submits: JSON.stringify(GOOD_MENU) }, { says: "Here it is." }]);
  const result = await agent.generate(TURN);
  assert.equal(result.messages.length, 2);
  assert.equal(model.calls, 2);
});

test("repair attempts are capped, and the cap is stated to the model", async () => {
  const script: Step[] = [
    RUNS_GET_MENU,
    { submits: SLIDER_SURFACE },
    { submits: SLIDER_SURFACE },
    { submits: SLIDER_SURFACE },
    { says: "I could not build the screen." },
  ];
  const { agent, model } = agentRunning(script);
  await assert.rejects(agent.generate(TURN), (error: unknown) => {
    assert.ok(error instanceof SurfaceGenerationError);
    assert.match(error.message, new RegExp(`within ${MAX_SURFACE_ATTEMPTS} attempts`));
    return true;
  });

  assert.equal(model.calls, 5, "the model should not be asked for a fourth surface");
  assert.match(model.seen.at(-1)!, /attempt 3 of 3/);
  assert.match(model.seen.at(-1)!, /No attempts are left/);
});

test("the opening turn asks for a screen and forbids calling anything", async () => {
  // A scope says what an app can do, not how its conversation starts — which
  // was the argument for having no opening turn, and left a freshly opened
  // app as a blank page. The scope is enough to introduce the app; it just
  // cannot be written ahead of time, so it is generated like everything else.
  const { agent, model } = agentRunning([{ submits: GOOD_MENU }, { says: "What would you like?" }]);
  const result = await agent.generate({ ...TURN, opening: true });
  const sent = model.seen[0]!;
  assert.match(sent, /The app has just opened\. Nobody has said anything yet/);
  assert.match(sent, /Set each button's action\.event\.name to a read capability's name/);
  assert.match(sent, /literal values/);
  assert.match(sent, /Do not call any capability yet/);
  // The user's own words are not in it, because there are none.
  assert.ok(!sent.includes("User:"));
  assert.equal(result.messages.length, 2);
});

test("an empty screen is stated, and is the one case where words alone are wrong", async () => {
  // The failure this came from: the first thing typed into a fresh app was
  // answered in words, nothing was drawn, and the app looked broken. The rule
  // "only a turn that moved data owes a redraw" is right mid-conversation and
  // wrong at the start, where there is no screen to leave as it is.
  const { agent, model } = agentRunning([{ submits: GOOD_MENU }, { says: "Here." }]);
  await agent.generate(TURN);
  assert.match(model.seen[0]!, /The screen is empty: nothing is drawn yet\./);
  assert.match(agent.systemPrompt, /while the screen is empty, every turn must draw/);

  // With something on screen the claim is not made, because it is not true.
  const withScreen = agentRunning([{ submits: GOOD_MENU }, { says: "Here." }]);
  await withScreen.agent.generate({ ...TURN, workspace: "On screen right now: a menu" });
  assert.ok(!withScreen.model.seen[0]!.includes("The screen is empty"));
});

test("a turn that ran nothing may answer in words alone", async () => {
  // Asking which restaurant, or answering something the screen already says.
  // This is what the removed force made impossible.
  const { agent } = agentRunning([{ says: "Which restaurant did you mean?" }]);
  const result = await agent.generate(TURN);
  assert.equal(result.text, "Which restaurant did you mean?");
  assert.deepEqual(result.messages, []);
  assert.deepEqual(result.called, []);
});

test("a turn that ran something and drew nothing is a failure, not a stale screen", async () => {
  // The guarantee the force used to give, enforced after the loop instead:
  // data that moved without the surface moving is a screen that lies.
  const { agent } = agentRunning([RUNS_GET_MENU, { says: "Done." }]);
  await assert.rejects(agent.generate(TURN), (error: unknown) => {
    assert.ok(error instanceof SurfaceGenerationError);
    assert.match(error.message, /ran getMenu and then ended without drawing/);
    return true;
  });
});

test("a click counts as the turn having moved the data, even though the model called nothing", async () => {
  // Found by clicking a suggestion button in the browser. The app invokes the
  // capability itself on a click — the user already chose it — so the model's
  // own call list is empty and the check used to pass, leaving fresh results
  // behind a stale screen and a log line reading "answered without running
  // anything" after something had plainly run.
  const { agent } = agentRunning([{ says: "Found a few." }]);
  const ran = { method: getMenu, written: ["/result/menu"] };
  await assert.rejects(agent.generate({ ...TURN, ran }), (error: unknown) => {
    assert.match((error as SurfaceGenerationError).message, /ran getMenu and then ended without drawing/);
    return true;
  });

  // And it is reported as part of the turn, so the caller can say what ran.
  const drawing = agentRunning([{ submits: GOOD_MENU }, { says: "Here." }]);
  const result = await drawing.agent.generate({ ...TURN, ran });
  assert.deepEqual(result.called, ["getMenu"]);
});
