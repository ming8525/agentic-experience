/**
 * The builder's evaluation set: fixed author requests on fixed maps, each run
 * the same way, so a change to the builder's workflow is compared against a
 * baseline rather than judged from one run. Runs only with `E2E_LIVE=eval`,
 * headed, against the dev server on :5175; you sign in once in the popup and
 * every case runs in that tab.
 *
 * Each case starts on a fresh /build, opens its map, and sends its request (or
 * takes the first idea). A question card is answered with its recommended
 * choices, and a turn that writes no app gets one fixed follow-up, so every run
 * ends written or says it did not. The app is read from the builder's app card. What is recorded is the process,
 * not quality: surfaces set out and on demand and what each draws, the edge
 * panes (each side's and how it opens), grid panes and controllers (by
 * place) they are in (`containers`), the map's width share as it opens and
 * with its edge panes expanded and collapsed, the ones
 * that did not open, those the author agent made none of (`notMade`, with
 * why), the builder's tool calls, time, the model usage the dev
 * build keeps (`window.modelUsage`, numbers only), what the checks refused,
 * with the Host's reasons (`.refusals`), so a repaired run is told from one that
 * read the map first, and apart, the queries the service rejected, with what
 * each was sent, and the tool replies over the long-reply bound (`.longReplies`),
 * and each surface left in the app measured on the results it was made with
 * (`.measures`: rows, distinct values, nulls, and the flags `empty`, `single`
 * and `mostlyNull`, advice the author agent is given once; `fixed` counts those
 * it sent again without the flag). Quality is the person's
 * rating, from the screenshot, written into the record afterwards.
 *
 * Records and screenshots go to `e2e/eval-results/`, which git ignores: a page
 * may show the signed-in account. By default a run is the quick set, one repeat
 * of the cases marked `quick`, about five minutes: what tells a regression or a
 * large change. `EVAL_SET=full` runs every case twice, about twenty, and is what a
 * baseline in `README.md` is recorded from. `EVAL_REPEATS` and `EVAL_CASES`
 * (comma-separated ids) override either.
 */

import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

/** ChicagoCr, the sample map. */
const CHICAGO = "6ff29945e7264bb8a07bf2f6668a0588";
/** US Major Cities. */
const CITIES = "504e67e205ca4351989f3806a71a971f";

interface EvalCase {
  readonly id: string;
  readonly map: string;
  /** What the author types, or the first idea taken. */
  readonly ask: string | { readonly idea: true };
  /** In the quick set. */
  readonly quick?: true;
  /** In the quick set, its plan is changed once before it is built, as every case's is in the full set's second repeat. */
  readonly changesPlan?: true;
}

const CASES: readonly EvalCase[] = [
  { id: "chicago-vague", map: CHICAGO, ask: "Draft an app for this map.", quick: true },
  { id: "chicago-audience", map: CHICAGO, ask: "Build an app for a neighbourhood safety group that wants to see what kinds of crime happen and whether arrests follow." },
  { id: "chicago-rich", map: CHICAGO, ask: "Build an overview app for analysts: headline numbers, how things change over the years, a breakdown they can filter the map by, and the records in view." },
  { id: "chicago-idea", map: CHICAGO, ask: { idea: true } },
  { id: "cities-vague", map: CITIES, ask: "Draft an app for this map.", quick: true },
  { id: "cities-audience", map: CITIES, ask: "帮我起草一个给同事查阅和比较城市的应用。" },
  { id: "cities-rich", map: CITIES, ask: "Build an app for planners comparing cities by population: the largest cities, how population is spread across states, and a table of the cities in view." },
  { id: "cities-idea", map: CITIES, ask: { idea: true } },
  // Asking for many views, so containers are used live.
  { id: "chicago-analyst", map: CHICAGO, ask: "Build an analyst workbench for this map with six or seven views: headline counts, the trend over the years, the breakdown by crime type, arrests by type, the busiest districts, the busiest hours of the day, and the newest records in view.", quick: true, changesPlan: true },
  { id: "cities-analyst", map: CITIES, ask: "Build an app for a demographic analyst with six or seven views of these cities: the largest cities, population growth from 2000 to 2007, cities by state, median age, household size, housing vacancy, and the cities in view.", quick: true, changesPlan: true },
];

/** Sent once when a turn neither plans nor writes an app: the same for every case, so runs stay comparable. */
const FOLLOW_UP = "Choose what you think fits best and plan the app.";
/** In the full set's second repeat, or a quick case marked `changesPlan`, one change asked of the first plan before it is built: a view dropped when it has three or more, else one added. */
const CHANGES = { add: "Add one more view that these users would want.", drop: "Drop the view you think matters least." };
const SIGN_IN_MS = 180_000;
const TURN_MS = 300_000;

const FULL = process.env["EVAL_SET"] === "full";
const REPEATS = Number(process.env["EVAL_REPEATS"] ?? (FULL ? 2 : 1));
const ONLY = process.env["EVAL_CASES"]?.split(",").map((id) => id.trim()).filter(Boolean);
const chosen = CASES.filter((each) => ONLY ? ONLY.includes(each.id) : FULL || each.quick);
const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "eval-results");

// Wide enough for the builder's chat to leave the Design view an app's width.
test.use({ headless: false, viewport: { width: 1440, height: 900 } });

interface Usage { readonly agent: string; readonly ok: boolean; readonly inputTokens?: number; readonly cachedInputTokens?: number; readonly outputTokens?: number; readonly ms: number }

interface Refused { readonly agent?: string; readonly tool: string; readonly reason: string; readonly notMade?: true; readonly rejected?: string }

interface LongReply { readonly agent?: string; readonly tool: string; readonly characters: number }

interface Measured { readonly key: string; readonly title: string; readonly flags: readonly string[]; readonly advised?: readonly string[]; readonly results: readonly unknown[] }

/** Each surface's last measure, as it was last made: a surface changed later is measured again. */
async function measures(page: Page): Promise<Map<string, Measured>> {
  const all = await page.evaluate(() => {
    const log = (window as unknown as { modelUsage?: { measures?: Measured[] } }).modelUsage;
    return (log?.measures ?? []).map(({ key, title, flags, advised, results }) => ({ key, title, flags, ...(advised ? { advised } : {}), results }));
  });
  return new Map(all.map((each) => [each.key, each]));
}

/** What the checks refused, and apart, the surfaces asked for that were not made and the queries the service rejected. */
async function refusals(page: Page): Promise<{ readonly refused: Refused[]; readonly notMade: Refused[]; readonly rejected: Refused[] }> {
  const all = await page.evaluate(() => {
    const log = (window as unknown as { modelUsage?: { refusals?: Refused[] } }).modelUsage;
    return (log?.refusals ?? []).map(({ agent, tool, reason, notMade, rejected }) => ({ ...(agent ? { agent } : {}), tool, reason, ...(notMade ? { notMade } : {}), ...(rejected ? { rejected } : {}) }));
  });
  return {
    refused: all.filter((each) => !each.notMade && !each.rejected),
    notMade: all.filter((each) => each.notMade).map(({ tool, reason }) => ({ tool, reason })),
    rejected: all.filter((each) => each.rejected).map(({ reason, rejected }) => ({ tool: "queryFeatures", reason, rejected })),
  };
}

async function longReplies(page: Page): Promise<LongReply[]> {
  return page.evaluate(() => {
    const log = (window as unknown as { modelUsage?: { longReplies?: LongReply[] } }).modelUsage;
    return (log?.longReplies ?? []).map(({ agent, tool, characters }) => ({ ...(agent ? { agent } : {}), tool, characters }));
  });
}

async function usage(page: Page): Promise<Usage[]> {
  return page.evaluate(() => {
    const log = (window as unknown as { modelUsage?: { entries: Usage[] } }).modelUsage;
    return (log?.entries ?? []).map(({ agent, ok, inputTokens, cachedInputTokens, outputTokens, ms }) => ({ agent, ok, inputTokens, cachedInputTokens, outputTokens, ms }));
  });
}

function usageByAgent(entries: readonly Usage[]) {
  const by: Record<string, { requests: number; failed: number; input: number; cached: number; output: number; ms: number }> = {};
  for (const entry of entries) {
    const row = by[entry.agent] ??= { requests: 0, failed: 0, input: 0, cached: 0, output: 0, ms: 0 };
    row.requests += 1;
    row.failed += entry.ok ? 0 : 1;
    row.input += entry.inputTokens ?? 0;
    row.cached += entry.cachedInputTokens ?? 0;
    row.output += entry.outputTokens ?? 0;
    row.ms += entry.ms;
  }
  return by;
}

/**
 * What a failed run leaves to go on: the whole error, the step it failed in, a screenshot then, and whether the map
 * had loaded: the builder names it once it has (whether its view had drawn a canvas is kept beside).
 */
async function failure(page: Page, run: string, step: string, error: unknown) {
  const shot = `${run}-failed.png`;
  mkdirSync(OUT, { recursive: true });
  await page.screenshot({ path: join(OUT, shot) }).catch(() => undefined);
  const map = await page.evaluate(() => ({
    button: document.querySelector("button.map-chip")?.textContent?.trim() ?? null,
    viewDrawn: document.querySelector(".builder-preview .workspace-map canvas") !== null,
  })).catch(() => ({ button: null, viewDrawn: false }));
  return {
    failed: error instanceof Error ? error.message.split("\n")[0]! : String(error),
    error: error instanceof Error ? `${error.message}\n${error.stack ?? ""}` : String(error),
    step, screenshot: shot, mapLoaded: map.button !== null && !/Choose a map|Loading…|Could not load/.test(map.button), map,
  };
}

/** One case, from a fresh builder to its surfaces set out. */
async function runCase(page: Page, each: EvalCase, repeat: number, progress: { step: string }) {
  progress.step = "open the builder";
  await page.goto("/build");
  const builder = page.locator(".builder-conversation");
  const mapButton = page.locator("button.map-chip");
  await expect(mapButton).toBeEnabled({ timeout: SIGN_IN_MS });
  await page.evaluate(() => (window as unknown as { modelUsage?: { clear(): void } }).modelUsage?.clear());

  progress.step = "choose the map";
  await mapButton.click();
  const picker = page.getByRole("dialog");
  await picker.getByLabel("Web map item id").fill(each.map);
  await picker.getByRole("button", { name: "Open" }).click();
  const ideas = builder.getByRole("button", { name: "Explore app ideas" });
  progress.step = "wait for the map to open (Explore app ideas enabled)";
  await expect(ideas).toBeEnabled({ timeout: 120_000 });
  const mapTitle = (await mapButton.innerText()).replace(/^Map:\s*/, "").replace(/\s*▾$/, "");

  const started = Date.now();
  /** Waits for the turn a click or a send started: busy, then idle. */
  const turn = async (start: () => Promise<void>) => {
    await start();
    await expect(mapButton).toBeDisabled({ timeout: 15_000 }).catch(() => undefined);
    await expect(mapButton).toBeEnabled({ timeout: TURN_MS });
  };
  const send = (text: string) => turn(async () => {
    const box = builder.getByRole("textbox", { name: "Ask the builder" });
    await box.fill(text);
    await box.press("Enter");
  });

  progress.step = typeof each.ask === "string" ? "the builder's turn on the request" : "the ideas turn";
  if (typeof each.ask === "string") await send(each.ask);
  else {
    await turn(() => ideas.click());
    progress.step = "the builder's turn on the first direction";
    // The first direction offered; with none (a map it finds no basis in), the follow-up below asks for the app.
    const first = builder.locator('[data-surface="builder-1"] .a2ui-choice-row').first();
    if (await first.count() > 0) await turn(() => first.click());
  }
  // The app card: shown once the app has an intent, each part and surface a labelled value.
  const card = builder.locator('[data-surface="builder-app"]');
  const written = () => card.count().then((count) => count > 0);
  const cardFields = () => card.locator(".a2ui-field").evaluateAll((nodes) => nodes.map((node) => ({
    label: node.querySelector(".a2ui-field-label")?.textContent ?? "", value: node.querySelector(".a2ui-field-value")?.textContent ?? "",
  })));
  /** The surfaces on the card, each with how it opens. */
  const surfaceRows = async () => (await cardFields()).filter(({ value }) => /^(Opens with the app|Did not open|On demand)/.test(value));
  // The latest question card, by its Other… row: answered with every recommended choice.
  const questionCards = builder.locator(".chat-assistant [data-surface]").filter({ has: page.getByRole("button", { name: "Other…" }) });
  const asked = { cards: 0, questions: 0, texts: [] as string[] };
  // The latest plan card, by its Build this button: the first is built, or changed once, then built.
  const planCards = builder.locator(".chat-assistant [data-surface]").filter({ has: page.getByRole("button", { name: "Build this" }) });
  let followedUp = false;
  let changed: string | undefined;
  let plannedSurfaces: number | undefined;
  for (let round = 0; round < 6 && !(await written()); round += 1) {
    const questions = questionCards.last();
    const recommended = questions.getByRole("button", { name: /\(recommended\)$/ });
    if (await questionCards.count() > 0 && await recommended.first().isEnabled()) {
      const count = await recommended.count();
      asked.cards += 1;
      asked.questions += count;
      asked.texts.push((await questions.innerText()).replace(/\s*\n\s*/g, " | "));
      progress.step = "the builder's turn on the recommended answers";
      if (count === 1) await turn(() => recommended.first().click());
      else {
        for (let index = 0; index < count; index += 1) await recommended.nth(index).click();
        await turn(() => questions.getByRole("button", { name: "Send answers" }).click());
      }
      continue;
    }
    const plan = planCards.last();
    const build = plan.getByRole("button", { name: "Build this" });
    if (await planCards.count() > 0 && await build.isEnabled()) {
      // Its surfaces are its fields but the intent, the layout and the starters.
      const surfacesIn = async () => await plan.locator(".a2ui-field").count() - 3;
      if ((FULL ? repeat === 2 : each.changesPlan) && changed === undefined) {
        changed = (await surfacesIn()) >= 3 ? CHANGES.drop : CHANGES.add;
        progress.step = "the builder's turn on the change to the plan";
        await send(changed);
        continue;
      }
      plannedSurfaces = await surfacesIn();
      progress.step = "the builder's turn on Build this";
      await turn(() => build.click());
    } else if (!followedUp) {
      followedUp = true;
      progress.step = "the builder's turn on the follow-up";
      await send(FOLLOW_UP);
    } else break;
  }
  const turnMs = Date.now() - started;

  const pane = page.locator(".builder-preview");
  // The grid's panels: in the workspace's frame, in no edge pane or controller. Dockview draws the grid with classes of
  // its own, and none of ours on its root.
  const GRID = ".workspace-frame .workspace-panel[data-panel]:not(.edge-pane *, .map-controller *)";
  progress.step = "wait for the surfaces to be made";
  // Design draws the map first and the surfaces once it has loaded, and says it is making them only once it has mounted:
  // so the surfaces the draft lists are waited for, each drawn somewhere (a pane and an edge pane show one at a time, by
  // their rails), set on demand, or said not to open.
  const placed = () => page.locator([
    `.builder-preview ${GRID}:not(.workspace-pane *)`,
    ".builder-preview .workspace-pane-rail button", ".builder-preview .edge-pane-rail button", ".builder-preview .map-controller-icons button",
  ].join(", ")).count();
  await expect(async () => {
    expect(await builder.getByText("Making the surfaces…").count()).toBe(0);
    const rows = await surfaceRows();
    expect(rows.some(({ value }) => value.includes("checking that it opens"))).toBe(false);
    const elsewhere = rows.filter(({ value }) => !value.startsWith("Opens with the app")).length;
    expect(await placed() + elsewhere).toBeGreaterThanOrEqual(rows.length);
  }).toPass({ timeout: TURN_MS, intervals: [1_000] });
  progress.step = "read the result";
  const settledMs = Date.now() - started;

  // What a drawn panel draws, by key.
  const drawn = (scope: ReturnType<Page["locator"]>, panels = ".workspace-panel[data-panel]") => scope.locator(panels).evaluateAll((nodes) => nodes.map((node) => ({
    key: node.getAttribute("data-panel")!,
    draws: {
      chart: node.querySelectorAll(".a2ui-vega-chart").length,
      table: node.querySelectorAll(".a2ui-table-scroll").length,
      tableRows: node.querySelectorAll(".a2ui-table-scroll tbody tr").length,
      list: node.querySelectorAll(".a2ui-list").length,
      listRows: node.querySelectorAll(".a2ui-list > :is(li, .a2ui-list-item-none)").length,
      filter: node.querySelectorAll(".a2ui-filter").length,
      stat: node.querySelectorAll(".a2ui-stat").length,
    },
  })));
  type Drawn = Awaited<ReturnType<typeof drawn>>[number];
  // The grid's panels: those dockview draws around the map, plain or in a grid pane.
  const grid = await drawn(pane, GRID);
  const inGridPanes = await pane.locator(".workspace-pane .workspace-panel[data-panel]").count();
  // Edge panes as they open: the side, how many surfaces, collapsed or expanded. Each member is shown in turn to read what
  // it draws, then the pane is left as it opened: in Design the hand changes nothing saved.
  const edgePanes = pane.locator(".edge-pane");
  const edges: { side: string; surfaces: number; collapsed: boolean; panels: Drawn[] }[] = [];
  for (const edge of await edgePanes.all()) {
    const side = (await edge.getAttribute("data-side"))!;
    const collapsed = (await edge.getAttribute("data-collapsed")) !== null;
    const icons = edge.locator(".edge-pane-rail button");
    const shownAt = await icons.evaluateAll((buttons) => buttons.findIndex((button) => button.getAttribute("aria-current") === "true"));
    const panels: Drawn[] = [];
    const expanded = async () => (await edge.getAttribute("data-collapsed")) === null;
    for (let index = 0; index < await icons.count(); index += 1) {
      // Another icon shows that one, expanding the pane; the one shown expands it when collapsed.
      if (await icons.nth(index).getAttribute("aria-current") !== "true" || !await expanded()) await icons.nth(index).click();
      await expect(edge.locator(".workspace-panel[data-panel]")).toHaveCount(1);
      // Read once the member shown is the one clicked, not the one before it.
      const before = panels.at(-1)?.key;
      if (before !== undefined) await expect(edge.locator(".workspace-panel[data-panel]")).not.toHaveAttribute("data-panel", before);
      panels.push(...await drawn(edge));
    }
    // Back as it opened: showing what it showed, collapsed if it was.
    if (await icons.nth(shownAt).getAttribute("aria-current") !== "true") await icons.nth(shownAt).click();
    if (collapsed) await icons.nth(shownAt).click();
    edges.push({ side, surfaces: await icons.count(), collapsed, panels });
  }
  // Controllers by their place, each surface opened in turn to read what it draws, then folded.
  const controllers: { position: string; surfaces: number; panels: Drawn[] }[] = [];
  for (const controller of await pane.locator(".map-controller").all()) {
    const position = (await controller.getAttribute("data-corner"))!;
    const icons = controller.locator(".map-controller-icons button");
    const panels: Drawn[] = [];
    for (let index = 0; index < await icons.count(); index += 1) {
      await icons.nth(index).click();
      await expect(controller.locator(".map-controller-panel .workspace-panel[data-panel]")).toHaveCount(1);
      panels.push(...await drawn(controller));
      await icons.nth(index).click();
    }
    controllers.push({ position, surfaces: await icons.count(), panels });
  }
  const panels = [...grid, ...edges.flatMap((edge) => edge.panels), ...controllers.flatMap((controller) => controller.panels)];
  const containers = {
    gridPanes: await pane.locator(".workspace-pane-rail").filter({ visible: true }).count(),
    inGridPanes,
    edges: edges.map(({ side, surfaces, collapsed }) => ({ side, surfaces, collapsed })),
    inEdges: edges.reduce((sum, edge) => sum + edge.surfaces, 0),
    controllers: controllers.map(({ position, surfaces }) => ({ position, surfaces })),
    inControllers: controllers.reduce((sum, controller) => sum + controller.surfaces, 0),
  };
  // Plain panels: drawn in the grid beside the map, in no pane.
  const plain = grid.length - inGridPanes;
  // The main views — charts, tables, rankings and lists — and whether every one sits in a controller.
  const main = (each: Drawn) => each.draws.chart + each.draws.table + each.draws.list > 0;
  const mainKeys = panels.filter(main).map((each) => each.key);
  const inControllers = controllers.flatMap((controller) => controller.panels.map((each) => each.key));
  const mainAllInControllers = mainKeys.length > 0 && mainKeys.every((key) => inControllers.includes(key));
  // The map's share of the workspace's width as it opens, and with every edge pane expanded, then collapsed.
  const box = async (selector: string) => (await pane.locator(selector).first().boundingBox()) ?? { width: 0, height: 0 };
  const shares = async () => {
    const [frame, mapBox] = [await box(".workspace-frame"), await box(".workspace-map")];
    return { width: frame.width ? Math.round((100 * mapBox.width) / frame.width) : 100, height: frame.height ? Math.round((100 * mapBox.height) / frame.height) : 100 };
  };
  const setEdges = async (collapsed: boolean) => {
    for (const edge of await edgePanes.all()) {
      if (((await edge.getAttribute("data-collapsed")) !== null) !== collapsed) await edge.locator('.edge-pane-rail button[aria-current="true"]').click();
    }
    await page.waitForTimeout(300);
  };
  const opened = await shares();
  const mapShare = opened.width, mapHeightShare = opened.height;
  let expandedShare = mapShare, collapsedShare = mapShare;
  if (edges.length > 0) {
    await setEdges(false); expandedShare = (await shares()).width;
    await setEdges(true); collapsedShare = (await shares()).width;
    for (const edge of edges) {
      const element = pane.locator(`.edge-pane[data-side="${edge.side}"]`);
      if (!edge.collapsed) await element.locator('.edge-pane-rail button[aria-current="true"]').click();
    }
  }
  const rows = await surfaceRows();
  // On demand and not opened, by title: the card names surfaces as the author reads them.
  const onDemand = rows.filter(({ value }) => value.startsWith("On demand")).map(({ label }) => label);
  const failed = rows.filter(({ value }) => value.startsWith("Did not open")).map(({ label, value }) => `“${label}”: ${value}`);
  // Folded steps have no inner text: read their text content.
  const steps = await builder.locator(".chat-steps ol > li").allTextContents();
  const tools = steps.map((step) => step.split(":")[0]!.trim());
  const errors = await builder.locator(".chat-error").allInnerTexts();
  const fields = await cardFields();
  const field = (label: string) => fields.find((each) => each.label === label)?.value ?? null;
  const entries = await usage(page);
  const { refused, notMade, rejected } = await refusals(page);
  const long = await longReplies(page);
  // The surfaces the app holds, each measured as it was last made; one made but dropped since is not counted.
  const made = await measures(page);
  const byTitle = new Map([...made.values()].map((each) => [each.title, each]));
  const measured = [
    ...[...new Set(panels.map((panel) => panel.key))].map((key) => made.get(key) ?? { key, title: "", flags: ["unmeasured"], results: [] }),
    ...onDemand.map((title) => byTitle.get(title) ?? { key: "", title, flags: ["unmeasured"], results: [] }),
  ];
  const flagged = (flag: string) => measured.filter((each) => each.flags.includes(flag)).length;

  mkdirSync(OUT, { recursive: true });
  const shot = `${each.id}-${repeat}.png`;
  await page.screenshot({ path: join(OUT, shot) });

  return {
    case: each.id, repeat, map: { itemId: each.map, title: mapTitle }, ask: each.ask, followedUp,
    written: await written(),
    app: {
      title: (await card.locator(".a2ui-heading").allInnerTexts()).join("\n") || null,
      intent: field("What it is for"),
      catalogs: field("Answers can also use"),
      startersAndSurfaces: [field("Starters"), rows.length ? `Surfaces: ${rows.map(({ label }) => `“${label}”`).join(" · ")}` : null].filter(Boolean).join("\n") || null,
    },
    surfaces: {
      open: grid.length + containers.inEdges + containers.inControllers, onDemand: onDemand.length, containers: { ...containers, plain },
      mainViews: mainKeys.length, mainAllInControllers, mapShare, expandedShare, collapsedShare, mapHeightShare, failed: failed.length, notMade: notMade.length,
      panels, onDemandTitles: onDemand, failures: failed, notMadeReasons: notMade,
      weak: { empty: flagged("empty"), single: flagged("single"), mostlyNull: flagged("mostlyNull"), clear: measured.filter((each) => each.flags.length === 0).length, unmeasured: flagged("unmeasured"),
        fixed: measured.filter((each) => each.advised?.some((flag) => !each.flags.includes(flag))).length },
      measures: measured,
    },
    asked,
    tools: { calls: tools, writeApp: tools.filter((name) => name === "writeApp").length, draftSurface: tools.filter((name) => name === "draftSurface").length, proposePlan: tools.filter((name) => name === "proposePlan").length },
    plan: {
      plans: tools.filter((name) => name === "proposePlan").length, changed: changed ?? null, plannedSurfaces: plannedSurfaces ?? null,
      // Plans asked before the conversation read the map's data: each refused, so none is shown.
      beforeRead: tools.slice(0, tools.includes("getFieldValues") ? tools.indexOf("getFieldValues") : tools.length).filter((name) => name === "proposePlan").length,
      unreadRefused: refused.filter((each) => each.tool === "proposePlan" && /has not read it yet/.test(each.reason)).length,
      // A planned surface not made holds the intent and starters back until the builder gives them again.
      heldBack: notMade.some((each) => each.tool === "writeApp"),
      // Written from the plan built, every surface it named made: writeApp refuses names that differ, so the count tells.
      matched: plannedSurfaces !== undefined && grid.length + containers.inEdges + containers.inControllers + onDemand.length === plannedSurfaces && notMade.length === 0,
    },
    errors,
    ms: { turn: turnMs, settled: settledMs },
    usage: usageByAgent(entries),
    refused,
    rejected,
    longReplies: long,
    screenshot: shot,
    /** Filled in by the person, from the screenshot: 1 (no) to 3 (yes). */
    rating: { servesIntent: null, varied: null, wouldKeep: null, note: null },
  };
}

/** Per case, the mean of each repeat that ran: what two runs of the set are compared by. */
function summarise(runs: readonly unknown[]) {
  type Run = Awaited<ReturnType<typeof runCase>>;
  const by = new Map<string, Run[]>();
  for (const run of runs as (Run | { case: string; failed: string })[]) {
    if (!("failed" in run)) by.set(run.case, [...by.get(run.case) ?? [], run]);
  }
  const mean = (list: readonly Run[], of: (run: Run) => number) => Math.round((10 * list.reduce((sum, run) => sum + of(run), 0)) / list.length) / 10;
  const total = (run: Run, key: "requests" | "input" | "output") => Object.values(run.usage).reduce((sum, row) => sum + row[key], 0);
  return Object.fromEntries([...by].map(([id, list]) => [id, {
    runs: list.length,
    open: mean(list, (run) => run.surfaces.open),
    failed: mean(list, (run) => run.surfaces.failed),
    notMade: mean(list, (run) => run.surfaces.notMade),
    surfaces: mean(list, (run) => run.surfaces.open + run.surfaces.onDemand),
    left: mean(list, (run) => (run.surfaces.containers.edges.some((edge) => edge.side === "left") ? 1 : 0)),
    right: mean(list, (run) => (run.surfaces.containers.edges.some((edge) => edge.side === "right") ? 1 : 0)),
    inEdges: mean(list, (run) => run.surfaces.containers.inEdges),
    gridPanes: mean(list, (run) => run.surfaces.containers.gridPanes),
    controllers: mean(list, (run) => run.surfaces.containers.controllers.length),
    inControllers: mean(list, (run) => run.surfaces.containers.inControllers),
    plain: mean(list, (run) => run.surfaces.containers.plain),
    mainInControllers: mean(list, (run) => (run.surfaces.mainAllInControllers ? 1 : 0)),
    mapShare: mean(list, (run) => run.surfaces.mapShare),
    expandedShare: mean(list, (run) => run.surfaces.expandedShare),
    collapsedShare: mean(list, (run) => run.surfaces.collapsedShare),
    mapHeightShare: mean(list, (run) => run.surfaces.mapHeightShare),
    charts: mean(list, (run) => run.surfaces.panels.filter((panel) => panel.draws.chart > 0).length),
    lists: mean(list, (run) => run.surfaces.panels.filter((panel) => panel.draws.list > 0).length),
    filters: mean(list, (run) => run.surfaces.panels.filter((panel) => panel.draws.filter > 0).length),
    stats: mean(list, (run) => run.surfaces.panels.filter((panel) => panel.draws.stat > 0).length),
    empty: mean(list, (run) => run.surfaces.weak.empty),
    single: mean(list, (run) => run.surfaces.weak.single),
    mostlyNull: mean(list, (run) => run.surfaces.weak.mostlyNull),
    clear: mean(list, (run) => run.surfaces.weak.clear),
    fixed: mean(list, (run) => run.surfaces.weak.fixed ?? 0),
    questionCards: mean(list, (run) => run.asked.cards),
    questions: mean(list, (run) => run.asked.questions),
    writeApp: mean(list, (run) => run.tools.writeApp),
    builderRefused: mean(list, (run) => run.refused.filter((each) => each.agent === "builder").length),
    plans: mean(list, (run) => run.plan.plans),
    matched: mean(list, (run) => (run.plan.matched ? 1 : 0)),
    beforeRead: mean(list, (run) => run.plan.beforeRead),
    heldBack: mean(list, (run) => (run.plan.heldBack ? 1 : 0)),
    builderRequests: mean(list, (run) => run.usage["builder"]?.requests ?? 0),
    authorRequests: mean(list, (run) => run.usage["author"]?.requests ?? 0),
    authorInputK: mean(list, (run) => (run.usage["author"]?.input ?? 0) / 1000),
    authorOutputK: mean(list, (run) => (run.usage["author"]?.output ?? 0) / 1000),
    authorRefused: mean(list, (run) => run.refused.filter((each) => each.agent === "author").length),
    rejected: mean(list, (run) => run.rejected.length),
    longReplies: mean(list, (run) => run.longReplies.length),
    requests: mean(list, (run) => total(run, "requests")),
    inputK: mean(list, (run) => total(run, "input") / 1000),
    outputK: mean(list, (run) => total(run, "output") / 1000),
    settledS: mean(list, (run) => run.ms.settled / 1000),
  }]));
}

test("live eval: the builder's fixed requests, each run the same way", async ({ page }) => {
  test.setTimeout(SIGN_IN_MS + chosen.length * REPEATS * 4 * TURN_MS);
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto("/build");
  await page.getByRole("button", { name: "Sign in to ArcGIS" }).click();
  await expect(page.getByRole("textbox", { name: "Ask the builder" })).toBeEnabled({ timeout: SIGN_IN_MS });

  const commit = execSync("git rev-parse --short HEAD").toString().trim();
  const startedAt = new Date().toISOString();
  const file = join(OUT, `eval-${startedAt.replace(/[:.]/g, "-")}-${commit}.json`);
  const runs: unknown[] = [];
  for (let repeat = 1; repeat <= REPEATS; repeat += 1) {
    for (const each of chosen) {
      const progress = { step: "" };
      try {
        runs.push(await runCase(page, each, repeat, progress));
      } catch (error) {
        runs.push({ case: each.id, repeat, ...await failure(page, `${each.id}-${repeat}`, progress.step, error) });
      }
      mkdirSync(OUT, { recursive: true });
      writeFileSync(file, JSON.stringify({ commit, startedAt, set: FULL ? "full" : "quick", repeats: REPEATS, runs }, null, 2));
      console.log(`[eval] ${each.id} #${repeat} recorded`);
    }
  }
  console.log(`[eval] ${runs.length} runs in ${file}`);
  console.table(summarise(runs));
});
