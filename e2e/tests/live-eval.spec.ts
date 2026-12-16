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
 * that did not open, those the surface agent made none of (`notMade`, with
 * why), the builder's tool calls, time, the model usage the dev
 * build keeps (`window.modelUsage`, numbers only), what the checks refused,
 * with the Host's reasons (`.refusals`), so a repaired run is told from one that
 * read the map first, and apart, the queries the service rejected, with what
 * each was sent, and the tool replies over the long-reply bound (`.longReplies`),
 * and each surface left in the app measured on the results it was made with
 * (`.measures`: rows, distinct values, nulls, words bound to no data, and the flags
 * `empty`, `single`, `mostlyNull` and `wordy`, advice the surface agent is given
 * once, so `clear` counts surfaces with none of them; `fixed` counts those it sent
 * again without the flag). Quality is the person's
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
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

import {
  buildApp, failure, GRID, longReplies, measures, modelsOf, OUT, readAppCard, refusals, SIGN_IN_MS, TURN_MS, usage, usageByAgent,
} from "../support/live-builds.js";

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

const FULL = process.env["EVAL_SET"] === "full";
const REPEATS = Number(process.env["EVAL_REPEATS"] ?? (FULL ? 2 : 1));
const ONLY = process.env["EVAL_CASES"]?.split(",").map((id) => id.trim()).filter(Boolean);
const chosen = CASES.filter((each) => ONLY ? ONLY.includes(each.id) : FULL || each.quick);

// Wide enough for the builder's chat to leave the Design view an app's width.
test.use({ headless: false, viewport: { width: 1440, height: 900 } });

/** One case, from a fresh builder to its surfaces set out. */
async function runCase(page: Page, each: EvalCase, repeat: number, progress: { step: string }) {
  const built = await buildApp(page, { map: each.map, ask: each.ask, changePlan: FULL ? repeat === 2 : each.changesPlan === true }, progress);
  const { mapTitle, followedUp, changed, plannedSurfaces, asked } = built;
  const builder = page.locator(".builder-conversation");

  const pane = page.locator(".builder-preview");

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
  // Docks at the app's edges as they open, by where each is drawn: the side, how many surfaces, collapsed or expanded.
  // Their panels are the grid's, read above.
  const frameBox = (await pane.locator(".workspace-frame").boundingBox())!;
  const docks = pane.locator(".workspace-pane").filter({ visible: true });
  const edgeDocks: { side: string; dock: ReturnType<Page["locator"]> }[] = [];
  for (const dock of await docks.all()) {
    const at = (await dock.boundingBox())!;
    const side = Math.abs(at.x - frameBox.x) < 2 ? "left" : Math.abs(at.x + at.width - frameBox.x - frameBox.width) < 2 ? "right" : undefined;
    if (side && Math.abs(at.height - frameBox.height) < 2) edgeDocks.push({ side, dock });
  }
  const edges: { side: string; surfaces: number; collapsed: boolean; panels: Drawn[] }[] = [];
  for (const { side, dock } of edgeDocks) {
    edges.push({ side, surfaces: await dock.locator(".workspace-pane-rail button").count(), collapsed: (await dock.getAttribute("data-collapsed")) !== null, panels: [] });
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
  // The map's share of the workspace's width as it opens, and with every dock at an edge expanded, then collapsed.
  const box = async (selector: string) => (await pane.locator(selector).first().boundingBox()) ?? { width: 0, height: 0 };
  const shares = async () => {
    const [frame, mapBox] = [await box(".workspace-frame"), await box(".workspace-map")];
    return { width: frame.width ? Math.round((100 * mapBox.width) / frame.width) : 100, height: frame.height ? Math.round((100 * mapBox.height) / frame.height) : 100 };
  };
  const setEdges = async (collapsed: boolean) => {
    for (const { dock } of edgeDocks) {
      if (((await dock.getAttribute("data-collapsed")) !== null) !== collapsed) await dock.locator('.workspace-pane-rail button[aria-current="true"]').click();
    }
    await page.waitForTimeout(300);
  };
  const opened = await shares();
  const mapShare = opened.width, mapHeightShare = opened.height;
  let expandedShare = mapShare, collapsedShare = mapShare;
  if (edges.length > 0) {
    await setEdges(false); expandedShare = (await shares()).width;
    await setEdges(true); collapsedShare = (await shares()).width;
    for (const [index, edge] of edges.entries()) {
      if (!edge.collapsed) await edgeDocks[index]!.dock.locator('.workspace-pane-rail button[aria-current="true"]').click();
    }
  }
  const card = await readAppCard(page);
  // On demand and not opened, by title: the card names surfaces as the author reads them.
  const onDemand = card?.onDemand.map(({ title }) => title) ?? [];
  const failed = card?.surfaces.filter(({ state }) => state.startsWith("Did not open")).map(({ title, state }) => `“${title}”: ${state}`) ?? [];
  // Each surface open with the app once, wherever it sits: a dock's panels are the grid's, and also on its rail.
  const open = new Set(panels.map((panel) => panel.key)).size;
  // Folded steps have no inner text: read their text content.
  const steps = await builder.locator(".chat-steps ol > li").allTextContents();
  const tools = steps.map((step) => step.split(":")[0]!.trim());
  const errors = await builder.locator(".chat-error").allInnerTexts();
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
  // Its starters, shown only once asked for: read after the screenshot, which shows the page as the build left it.
  const starters = (await readAppCard(page, { starters: true }))?.starters ?? [];

  return {
    case: each.id, repeat, map: { itemId: each.map, title: mapTitle }, ask: each.ask, followedUp,
    written: built.written,
    app: card && {
      title: card.title, intent: card.intent, guidance: card.guidance, catalogs: card.catalogs, counts: card.counts, starters,
      surfaces: card.surfaces.map(({ title }) => title),
    },
    model: modelsOf(entries),
    surfaces: {
      open, onDemand: onDemand.length, containers: { ...containers, plain },
      mainViews: mainKeys.length, mainAllInControllers, mapShare, expandedShare, collapsedShare, mapHeightShare, failed: failed.length, notMade: notMade.length,
      panels, onDemandTitles: onDemand, failures: failed, notMadeReasons: notMade,
      weak: { empty: flagged("empty"), single: flagged("single"), mostlyNull: flagged("mostlyNull"), wordy: flagged("wordy"), clear: measured.filter((each) => each.flags.length === 0).length, unmeasured: flagged("unmeasured"),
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
      matched: plannedSurfaces !== undefined && open + onDemand.length === plannedSurfaces && notMade.length === 0,
    },
    errors,
    ms: built.ms,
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
    wordy: mean(list, (run) => run.surfaces.weak.wordy ?? 0),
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
    surfaceRequests: mean(list, (run) => run.usage["surface"]?.requests ?? 0),
    surfaceInputK: mean(list, (run) => (run.usage["surface"]?.input ?? 0) / 1000),
    surfaceOutputK: mean(list, (run) => (run.usage["surface"]?.output ?? 0) / 1000),
    surfaceRefused: mean(list, (run) => run.refused.filter((each) => each.agent === "surface").length),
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
