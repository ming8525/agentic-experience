/**
 * What the live evaluations share (`live-eval.spec.ts`, `live-tasks.spec.ts`): the development records read from the page
 * (`window.modelUsage`, numbers and the Host's reasons only), a failed run's evidence, the builder's app card read from
 * its page, and a build driven from one request to its surfaces set out. Records go to `e2e/eval-results/`, which git
 * ignores: a page may show the signed-in account.
 */

import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Locator, type Page } from "@playwright/test";

export const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "eval-results");
export const SIGN_IN_MS = 180_000;
export const TURN_MS = 300_000;

/**
 * Signs in through the Portal's own popup: by a person, or, where `E2E_SIGN_IN` names a file of `username=` and `password=`
 * lines (a git-ignored `.env`), typed from it into the Portal's page alone, never logged, recorded or put in an address.
 */
export async function signIn(page: Page): Promise<void> {
  const file = process.env["E2E_SIGN_IN"];
  const popup = file ? page.waitForEvent("popup", { timeout: 30_000 }) : undefined;
  await page.getByRole("button", { name: "Sign in to ArcGIS" }).click();
  if (!file || !popup) return;
  const lines = readFileSync(file, "utf8").split(/\r?\n/).map((line) => /^\s*(\w+)\s*=\s*(.*?)\s*$/.exec(line)).filter((match) => match !== null);
  const value = (key: string) => lines.find((match) => match[1]!.toLowerCase() === key)?.[2];
  const username = value("username"), password = value("password");
  if (!username || !password) throw new Error(`E2E_SIGN_IN: the file holds no username= and password= lines`);
  const portal = await popup;
  const field = portal.getByRole("textbox", { name: "Username" });
  await field.waitFor({ timeout: SIGN_IN_MS });
  await field.fill(username);
  await portal.getByRole("textbox", { name: "Password" }).fill(password);
  await portal.getByRole("button", { name: "Sign In" }).click();
}

export interface Usage {
  readonly agent: string;
  readonly ok: boolean;
  /** The model that answered, as the response named it. */
  readonly model?: string;
  readonly inputTokens?: number;
  readonly cachedInputTokens?: number;
  readonly outputTokens?: number;
  /** The tools the response called, by name. */
  readonly calls?: readonly string[];
  readonly ms: number;
}

export interface Refused { readonly agent?: string; readonly tool: string; readonly reason: string; readonly notMade?: true; readonly rejected?: string }

export interface LongReply { readonly agent?: string; readonly tool: string; readonly characters: number }

export interface Measured {
  readonly key: string; readonly title: string; readonly flags: readonly string[]; readonly advised?: readonly string[]; readonly results: readonly unknown[];
  /** How many words it says bound to no data. */
  readonly words?: number;
}

/** Each surface's inputs the Host tried as it was made (`.trials`), in order: one made again is tried again. */
export async function trials(page: Page): Promise<{ readonly key: string; readonly title: string; readonly tried: readonly Record<string, unknown>[] }[]> {
  return page.evaluate(() => {
    const log = (window as unknown as { modelUsage?: { trials?: { key: string; title: string; tried: Record<string, unknown>[] }[] } }).modelUsage;
    return (log?.trials ?? []).map(({ key, title, tried }) => ({ key, title, tried }));
  });
}

/** Empties the development records, so what is read after belongs to what follows. */
export async function clearRecords(page: Page): Promise<void> {
  await page.evaluate(() => (window as unknown as { modelUsage?: { clear(): void } }).modelUsage?.clear());
}

/** Each surface's last measure, as it was last made: a surface changed later is measured again. */
export async function measures(page: Page): Promise<Map<string, Measured>> {
  const all = await page.evaluate(() => {
    const log = (window as unknown as { modelUsage?: { measures?: (Measured & { prose?: { words: number } })[] } }).modelUsage;
    return (log?.measures ?? []).map(({ key, title, flags, advised, results, prose }) => ({ key, title, flags, ...(advised ? { advised } : {}), results, ...(prose ? { words: prose.words } : {}) }));
  });
  return new Map(all.map((each) => [each.key, each]));
}

/** What the checks refused, and apart, the surfaces asked for that were not made and the queries the service rejected. */
export async function refusals(page: Page): Promise<{ readonly refused: Refused[]; readonly notMade: Refused[]; readonly rejected: Refused[] }> {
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

export async function longReplies(page: Page): Promise<LongReply[]> {
  return page.evaluate(() => {
    const log = (window as unknown as { modelUsage?: { longReplies?: LongReply[] } }).modelUsage;
    return (log?.longReplies ?? []).map(({ agent, tool, characters }) => ({ ...(agent ? { agent } : {}), tool, characters }));
  });
}

export async function usage(page: Page): Promise<Usage[]> {
  return page.evaluate(() => {
    const log = (window as unknown as { modelUsage?: { entries: Usage[] } }).modelUsage;
    return (log?.entries ?? []).map(({ agent, ok, model, inputTokens, cachedInputTokens, outputTokens, calls, ms }) => ({ agent, ok, ...(model ? { model } : {}), inputTokens, cachedInputTokens, outputTokens, ...(calls ? { calls } : {}), ms }));
  });
}

export function usageByAgent(entries: readonly Usage[]) {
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

/** A turn's tokens over its model requests: input, the part of it cached, and output. */
export function tokensOf(entries: readonly Usage[]): { input: number; cached: number; output: number } {
  return entries.reduce((sum, entry) => ({
    input: sum.input + (entry.inputTokens ?? 0), cached: sum.cached + (entry.cachedInputTokens ?? 0), output: sum.output + (entry.outputTokens ?? 0),
  }), { input: 0, cached: 0, output: 0 });
}

/** The models that answered, as the responses named them, each once. */
export function modelsOf(entries: readonly Usage[]): string[] {
  return [...new Set(entries.flatMap((entry) => (entry.model ? [entry.model] : [])))];
}

/** The words a page gives when a service failed it: a 5xx, a request with no answer, one that took too long. */
const OUTAGE = /status: 5\d\d|Failed to fetch|timeout/i;

/**
 * The requests an answer rests on: the web map's item, a layer's description, a query of it, a place found, the model's
 * response. Not a basemap's, nor a server's `rest/info`, which some networks refuse on every page (12-14:
 * basemaps.arcgis.com reset each one, and all 16 answers not right were taken for the service's).
 */
const ANSWER_RESTS_ON = /\/sharing\/rest\/content\/items\/[^/]+(\/data)?$|\/(FeatureServer|MapServer)\/\d+(\/query)?$|\/GeocodeServer\/\w+$|\/responses$/i;

/**
 * The page's requests an answer rests on that failed from now on, by host and path alone: a 5xx, or no answer. Requests
 * the page cancelled are left out.
 */
export function watchOutages(page: Page): { mark(): number; since(mark: number): string[] } {
  const failed: string[] = [];
  const note = (url: string, what: string) => {
    const { protocol, host, pathname } = new URL(url);
    if (/^https?:$/.test(protocol) && ANSWER_RESTS_ON.test(pathname)) failed.push(`${what}: ${host}${pathname}`);
  };
  page.on("response", (response) => { if (response.status() >= 500) note(response.url(), `status ${response.status()}`); });
  page.on("requestfailed", (request) => {
    const text = request.failure()?.errorText ?? "failed";
    if (!/ERR_ABORTED|cancel/i.test(text)) note(request.url(), text);
  });
  return { mark: () => failed.length, since: (mark) => failed.slice(mark) };
}

/**
 * What says a service failed a turn or a build: a request that did (`watchOutages`), or a reason the page gave (a check's
 * rejection, the turn's error) naming one. A run with any is the service's doing, not the model's. A step the run timed
 * out in is not one: the page may have hung on its own.
 */
export function serviceFailures(requests: readonly string[], reasons: readonly string[]): string[] {
  return [...new Set([...requests, ...reasons.filter((reason) => OUTAGE.test(reason)).map((reason) => reason.split("\n")[0]!)])];
}

/**
 * What a failed run leaves to go on: the whole error, the step it failed in, a screenshot then, and whether the map
 * had loaded: the builder names it once it has (whether its view had drawn a canvas is kept beside).
 */
export async function failure(page: Page, run: string, step: string, error: unknown) {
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

/** One surface on the app card: its title, and the line under it (where it sits, or whether an on-demand one opens). */
export interface CardSurface { readonly title: string; readonly state: string }

export interface AppCard {
  readonly title: string;
  /** The folded line: how many surfaces open with the app, how many are on demand, how many starters. */
  readonly counts: string;
  readonly intent: string;
  readonly guidance: string | null;
  readonly catalogs: string | null;
  /** Shown only once their button is pressed (`readAppCard`'s `starters`). */
  readonly starters: readonly string[];
  /** Those that open with the app; one that did not says "Did not open". */
  readonly surfaces: readonly CardSurface[];
  readonly onDemand: readonly CardSurface[];
}

/** The builder's app card, once the app has an intent. */
export const appCardOf = (page: Page): Locator => page.locator('[data-surface="builder-app"]');

/**
 * The app card as the Host drew it (`builder-app-card.ts`): its folded line, then its parts in order, read from the page
 * whether it is open or not. With `starters`, it is opened and its starters shown, so they can be read.
 */
export async function readAppCard(page: Page, { starters = false } = {}): Promise<AppCard | null> {
  const card = appCardOf(page);
  if (await card.count() === 0) return null;
  if (starters) {
    const toggle = card.locator(".builder-summary-toggle");
    if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
    const show = card.getByRole("button", { name: /^Show the (starter|\d+ starters)$/ });
    if (await show.count() > 0) await show.click();
  }
  return card.evaluate((node) => {
    const text = (element: Element | null | undefined) => (element?.textContent ?? "").replace(/\s+/g, " ").trim();
    const root = node.querySelector("#builder-app-card a2ui-basic-column");
    const parts = root ? [...root.children] : [];
    const items = (list: Element | undefined) => [...list?.querySelectorAll(".a2ui-list-item-none") ?? []].map((item) => ({
      title: text(item.querySelector(".a2ui-heading")),
      state: text(item.querySelector(".a2ui-text-caption")),
    }));
    const after = (match: (line: string) => boolean) => {
      const index = parts.findIndex((part) => match(text(part)));
      return index < 0 ? undefined : parts[index + 1];
    };
    const caption = parts.map(text).find((line) => line.startsWith("Answers can also draw:"));
    const guidance = node.querySelector("#builder-app-card .a2ui-field");
    return {
      title: text(node.querySelector(".builder-summary-title")),
      counts: text(node.querySelector(".builder-summary-counts")),
      intent: text(parts[0]),
      guidance: guidance && text(guidance.querySelector(".a2ui-field-label")) === "Guidance" ? text(guidance.querySelector(".a2ui-field-value")) : null,
      catalogs: caption ? caption.replace(/^Answers can also draw:\s*/, "") : null,
      starters: [...after((line) => line === "Hide the starters")?.querySelectorAll(".a2ui-list-item-none") ?? []].map((item) => text(item)),
      surfaces: items(after((line) => line === "Surfaces")),
      onDemand: items(after((line) => line.startsWith("On demand:"))),
    };
  });
}

export interface BuildRequest {
  readonly map: string;
  /** What the author types, or the first idea taken. */
  readonly ask: string | { readonly idea: true };
  /** One change asked of the first plan before it is built: a view dropped when it has three or more, else one added. */
  readonly changePlan?: boolean;
  /**
   * What a surface held on its build card row is answered with: what it compares (`first`, the default, written as made)
   * or all of its readings (`all`, made again).
   */
  readonly reading?: "first" | "all";
}

/** Sent once when a turn neither plans nor writes an app: the same for every case, so runs stay comparable. */
export const FOLLOW_UP = "Choose what you think fits best and plan the app.";
export const CHANGES = { add: "Add one more view that these users would want.", drop: "Drop the view you think matters least." };

/** The grid's panels: in the workspace's frame, in no controller. Dockview draws the grid with classes of its own, and none of ours on its root. */
export const GRID = ".workspace-frame .workspace-panel[data-panel]:not(.map-controller *)";

/**
 * One build, from a fresh builder to its surfaces set out: the map opened, the request sent (or the first idea taken), a
 * question card answered with its recommended choices, the plan changed once if asked, then built, and a turn that writes
 * no app given one fixed follow-up, so every build ends written or says it did not; a question asked once the app is
 * written is answered too, within the same rounds, and so is each surface held on its row until a reading is chosen
 * (`BuildRequest.reading`). `progress.step` says where it is; `turns`, how long each took.
 */
export async function buildApp(page: Page, request: BuildRequest, progress: { step: string }) {
  progress.step = "open the builder";
  await page.goto("/build");
  const builder = page.locator(".builder-conversation");
  const mapButton = page.locator("button.map-chip");
  await expect(mapButton).toBeEnabled({ timeout: SIGN_IN_MS });
  await clearRecords(page);

  progress.step = "choose the map";
  await mapButton.click();
  const picker = page.getByRole("dialog");
  await picker.getByLabel("Web map item id").fill(request.map);
  await picker.getByRole("button", { name: "Open" }).click();
  const ideas = builder.getByRole("button", { name: "Explore app ideas" });
  progress.step = "wait for the map to open (Explore app ideas enabled)";
  await expect(ideas).toBeEnabled({ timeout: 120_000 });
  const mapTitle = (await mapButton.innerText()).replace(/^Map:\s*/, "").replace(/\s*▾$/, "");

  const started = Date.now();
  /**
   * Each turn, by the step that started it, with how long it took, its model requests (agent, the tools each called, ms) in
   * order, what the checks refused in it, and each surface made in it with its flags and those its surface agent was told
   * and sent again on (`advised`).
   */
  const turns: {
    step: string; ms: number; requests: { agent: string; calls: readonly string[]; ms: number }[]; refused: Refused[];
    made: { key: string; flags: readonly string[]; advised?: readonly string[] }[];
  }[] = [];
  const madeLog = () => page.evaluate(() => {
    const log = (window as unknown as { modelUsage?: { measures?: Measured[] } }).modelUsage;
    return (log?.measures ?? []).map(({ key, flags, advised }) => ({ key, flags, ...(advised ? { advised } : {}) }));
  });
  /** Waits for the turn a click or a send started: busy, then idle. */
  const turn = async (start: () => Promise<void>) => {
    const from = Date.now();
    const before = (await usage(page)).length;
    const refusedBefore = (await refusals(page)).refused.length;
    const madeBefore = (await madeLog()).length;
    await start();
    await expect(mapButton).toBeDisabled({ timeout: 15_000 }).catch(() => undefined);
    await expect(mapButton).toBeEnabled({ timeout: TURN_MS });
    turns.push({
      step: progress.step,
      ms: Date.now() - from,
      requests: (await usage(page)).slice(before).map(({ agent, calls, ms }) => ({ agent, calls: calls ?? [], ms })),
      refused: (await refusals(page)).refused.slice(refusedBefore),
      made: (await madeLog()).slice(madeBefore),
    });
  };
  const send = (text: string) => turn(async () => {
    const box = builder.getByRole("textbox", { name: "Ask the builder" });
    await box.fill(text);
    await box.press("Enter");
  });

  progress.step = typeof request.ask === "string" ? "the builder's turn on the request" : "the ideas turn";
  if (typeof request.ask === "string") await send(request.ask);
  else {
    await turn(() => ideas.click());
    progress.step = "the builder's turn on the first direction";
    // The first direction offered; with none (a map it finds no basis in), the follow-up below asks for the app.
    const first = builder.locator('[data-surface="builder-1"] .a2ui-choice-row').first();
    if (await first.count() > 0) await turn(() => first.click());
  }
  const written = () => appCardOf(page).count().then((count) => count > 0);
  // The latest question card, by its Other… row: answered with every recommended choice, even once the app is written (a
  // question on what its surfaces let its users do).
  const questionCards = builder.locator(".chat-assistant [data-surface]").filter({ has: page.getByRole("button", { name: "Other…" }) });
  const unanswered = async () => await questionCards.count() > 0
    && await questionCards.last().getByRole("button", { name: /\(recommended\)$/ }).first().isEnabled();
  const asked = { cards: 0, questions: 0, texts: [] as string[], held: [] as { readonly asked: string; readonly chose: string }[] };
  // A surface held on its build card until its author chooses a reading: its options, the one the request reads by first.
  const heldCards = builder.locator(".chat-assistant [data-surface]").filter({ hasText: "is held out of the app until you choose:" });
  const heldOption = () => heldCards.getByRole("button", { name: request.reading === "all" ? /^All of these$/ : / only$/ }).first();
  const heldOpen = async () => await heldOption().count() > 0 && await heldOption().isEnabled();
  // The latest plan card, by its Build this button: the first is built, or changed once, then built.
  const planCards = builder.locator(".chat-assistant [data-surface]").filter({ has: page.getByRole("button", { name: "Build this" }) });
  let followedUp = false;
  let changed: string | undefined;
  let plannedSurfaces: number | undefined;
  for (let round = 0; round < 8 && (!(await written()) || await unanswered() || await heldOpen()); round += 1) {
    if (await heldOpen()) {
      const option = heldOption();
      const chose = await option.innerText();
      const lines = (await heldCards.first().innerText()).split("\n");
      asked.held.push({ asked: lines.find((line) => line.includes("do you mean by")) ?? "", chose });
      progress.step = `a held surface answered: ${chose}`;
      // What it compares writes it with no model; all of its readings make it again, a turn.
      if (request.reading === "all") await turn(() => option.click());
      else await option.click();
      continue;
    }
    const questions = questionCards.last();
    const recommended = questions.getByRole("button", { name: /\(recommended\)$/ });
    if (await unanswered()) {
      const count = await recommended.count();
      asked.cards += 1;
      asked.questions += count;
      asked.texts.push((await questions.innerText()).replace(/\s*\n\s*/g, " | "));
      progress.step = await written() ? "the builder's turn on the recommended answers, the app written" : "the builder's turn on the recommended answers";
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
      // Each surface it opens with has a Leave out button.
      const surfacesIn = () => plan.getByRole("button", { name: "Leave out" }).count();
      if (request.changePlan && changed === undefined) {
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

  progress.step = "wait for the surfaces to be made";
  // Design draws the map first and the surfaces once it has loaded, and says it is making them only once it has mounted:
  // so the surfaces the card lists as opening with the app are waited for, each drawn somewhere (a dock shows one at a
  // time, by its rail) or said not to open, and those on demand until each is checked.
  const placed = () => page.locator([
    `.builder-preview ${GRID}:not(.workspace-pane *)`,
    ".builder-preview .workspace-pane-rail button", ".builder-preview .map-controller-icons button",
  ].join(", ")).count();
  await expect(async () => {
    expect(await builder.getByText("Making the surfaces…").count()).toBe(0);
    const card = await readAppCard(page);
    if (!card) return;
    expect(card.onDemand.some(({ state }) => state.startsWith("Checking"))).toBe(false);
    const failed = card.surfaces.filter(({ state }) => state.startsWith("Did not open")).length;
    expect(await placed() + failed).toBeGreaterThanOrEqual(card.surfaces.length);
  }).toPass({ timeout: TURN_MS, intervals: [1_000] });
  progress.step = "read the result";
  return { mapTitle, followedUp, changed, plannedSurfaces, asked, turns, written: await written(), ms: { turn: turnMs, settled: Date.now() - started } };
}
