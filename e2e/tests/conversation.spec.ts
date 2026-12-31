/**
 * Turns of a conversation about the map, with the model scripted and the
 * map's services answered from fixtures. What is asserted is what crossed the
 * wire — the queries the app sent the service, and what it sent the model
 * back — and what the page drew.
 */

import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";

import { ITEM_ID, LAYER_ID, LAYER_URL, OTHER_ITEM_ID, PORTAL } from "../fixtures/map.js";
import { serviceFailures, watchOutages } from "../support/live-builds.js";
import { expect, test } from "../support/test.js";
import { MODEL_URL, seedCredential, stub, STUB_TOKEN, THUMBNAIL_ELSEWHERE, THUMBNAIL_MODIFIED, THUMBNAIL_URL, toolOutputs, type Step, type StubOptions, type Stubs } from "../support/stubs.js";

async function openMap(page: Page, options: StubOptions, catalogs?: string): Promise<Stubs> {
  const stubs = await stub(page, options);
  await seedCredential(page);
  await page.goto(`/chat?webmap=${ITEM_ID}${catalogs ? `&catalogs=${catalogs}` : ""}`);
  await expect(page.getByRole("textbox", { name: "Ask about this map" })).toBeEnabled();
  return stubs;
}

/** The builder's app card, the Host's, folded to one line until opened; a surface's row on it by title, its state under it. */
const appCard = (page: Page) => page.locator('[data-surface="builder-app"]');
const cardLine = (page: Page) => page.locator(".builder-summary-toggle");
const cardSurface = (page: Page, title: string) => appCard(page).locator("a2ui-basic-row").filter({ has: page.getByText(title, { exact: true }) }).first();
async function openAppCard(page: Page): Promise<void> {
  if (await cardLine(page).getAttribute("aria-expanded") !== "true") await cardLine(page).click();
}

/** What the masthead says of whether the workspace is saved. */
const saidOf = (page: Page) => page.locator(".workspace-save > [role]");
/** The workspaces kept in the browser, by id, as they are stored. */
const recordsOf = (page: Page) => page.evaluate(() => new Promise<Record<string, unknown>[]>((resolve, reject) => {
  const open = indexedDB.open("agentic-workspace");
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const all = open.result.transaction("workspaces").objectStore("workspaces").getAll();
    all.onsuccess = () => { open.result.close(); resolve(all.result as Record<string, unknown>[]); };
  };
}));

async function ask(page: Page, text: string): Promise<void> {
  await page.getByRole("textbox", { name: "Ask about this map" }).fill(text);
  await page.getByRole("button", { name: "Send" }).click();
}

/** Asks `text` with the page narrowed, to where the chat is a drawer over the workspace, as the model's first reply is on its way. */
async function askNarrowing(page: Page, text: string): Promise<void> {
  let narrowed = false;
  await page.route("**/responses", async (route) => {
    if (route.request().method() === "POST" && !narrowed) {
      narrowed = true;
      await page.setViewportSize({ width: 800, height: page.viewportSize()!.height });
    }
    return route.fallback();
  });
  await ask(page, text);
}

/** The first query the app sent the service that `match` accepts. */
function sent(stubs: Stubs, match: (params: URLSearchParams) => boolean): URLSearchParams {
  const found = stubs.queries.find(match);
  expect(found, `a query matching ${match} was sent; sent: ${stubs.queries.map(String).join("\n")}`).toBeTruthy();
  return found!;
}

/** The transport's rules, held on every request it made. */
function expectConformingRequests(stubs: Stubs): void {
  for (const [index, request] of stubs.modelRequests.entries()) {
    expect(request.headers["x-esri-authorization"]).toBe(`Bearer ${STUB_TOKEN}`);
    expect(request.body).not.toHaveProperty("include");
    expect(request.body["store"]).toBe(false);
    expect(request.body["stream"]).toBe(false);
    expect(request.body.input.filter((item) => item["type"] === "reasoning"), `request ${index + 1} replays no reasoning`).toEqual([]);
  }
}

const SURFACE_ID = "turn-1";

/** A send_ui step with the sentence it says under its surface; the turn ends when it is accepted. */
function saying(step: Step, say: string): Step {
  return "call" in step ? { ...step, args: { ...step.args, say } } : step;
}
/** A list of a result's rows, each with a locate button, as the model would send it. */
const LIST_UI = [
  `locate = IconButton("locate", formatString("Locate \${Case_Numbe}"), Event("zoomTo", {layer: "${LAYER_ID}", objectId: $objectId}))`,
  "row = Row([Text($Case_Numbe), locate])",
  "root = Column([Text($/results/r1/description), List(_template($/results/r1/rows, row))])",
].join("\n");
const LIST: Step = { call: "send_ui", args: { ui: LIST_UI } };

/** The same list, each row's case number in a tone an Arcade expression gives for it. */
const TONED_LIST: Step = {
  call: "send_ui",
  args: {
    ui: LIST_UI.replace("row = Row([Text($Case_Numbe), locate])",
      "row = Row([Heading(text=$Case_Numbe, level=3, tone=arcade(\"IIf($feature.objectId == 2, 'danger', 'neutral')\")), locate])"),
  },
};

test("a feature query is sent to the service, the turn shows its steps as they run, its rows are drawn bound, each in the tone the map's Arcade gives it, and a row's locate runs on the map without the model", async ({ page }) => {
  const stubs = await openMap(page, {
    privateMap: true,
    model: [
      { call: "queryFeatures", args: { layer: LAYER_ID, description: "Robberies in 2015", where: "Year = 2015 AND Primary_Ty = 'ROBBERY'", outFields: ["Case_Numbe"] } },
      saying(TONED_LIST, "Here are the robberies of 2015."),
    ],
    modelDelayMs: 1500,
  });
  await ask(page, "Where were the robberies in 2015?");

  // While it runs: what it is doing, and each step as it lands, open; once answered, folded.
  const pending = page.getByTestId("chat-pending");
  await expect(pending).toHaveText(/^Thinking…/);
  const step = page.getByText(/^queryFeatures: Result r1 — Robberies in 2015/);
  await expect(step).toBeVisible();
  await expect(pending).toHaveText(/^Thinking…\d+s$/);

  await expect(page.getByText("Here are the robberies of 2015.")).toBeVisible();
  await expect(pending).toBeHidden();
  await expect(step).toBeHidden();
  await expect(page.getByText("1 step: queryFeatures")).toBeVisible();
  const query = sent(stubs, (params) => params.get("where") === "Year = 2015 AND Primary_Ty = 'ROBBERY'" && params.get("returnGeometry") === "false" && !params.has("returnCountOnly"));
  expect(query.get("outFields")).toBe("FID,Case_Numbe");

  const surface = page.locator(`[data-surface="${SURFACE_ID}"]`);
  await expect(surface.getByText("Robberies in 2015")).toBeVisible();
  // Every fixture feature comes back (the stub does not evaluate SQL); each row is bound, not transcribed.
  for (const caseNumber of ["HY290547", "HY288269", "HY229982"]) await expect(surface.getByText(caseNumber)).toBeVisible();
  // A tone is the theme's colour, never one the model wrote: the row the expression picks is drawn in the theme's danger.
  await expect(surface.getByText("HY288269")).toHaveClass(/a2ui-tone-danger/);
  await expect(surface.getByText("HY290547")).toHaveClass(/a2ui-tone-neutral/);
  await expect(surface.getByText("HY288269")).toHaveCSS("color", "rgb(163, 38, 29)");

  // Two rounds: the query, then the surface with its sentence; nothing after it was accepted.
  expect(stubs.modelRequests).toHaveLength(2);
  expect(toolOutputs(stubs.modelRequests[1]!)[0]).toMatch(/^Result r1 — Robberies in 2015: 6 features\./);
  expectConformingRequests(stubs);

  const before = stubs.queries.length;
  await surface.getByRole("button", { name: "Locate HY288269" }).click();
  await expect.poll(() => stubs.queries.slice(before).some((params) => params.get("objectIds") === "2" && params.get("returnExtentOnly") === "true")).toBe(true);
  expect(stubs.modelRequests).toHaveLength(2);
  expect(stubs.aborted, "nothing went unanswered").toEqual([]);
  for (const request of stubs.requests) {
    expect(request.url).not.toContain(STUB_TOKEN);
    if (!request.url.startsWith(`${PORTAL}/sharing/rest/`) && !request.url.startsWith(MODEL_URL)) {
      expect(request.headers["authorization"]).toBeUndefined();
      // Only the portal's own server, the layer's, is given the token.
      if (!request.url.startsWith(LAYER_URL)) expect(request.headers["x-esri-authorization"], request.url).toBeUndefined();
    }
  }
  expect(JSON.stringify(stubs.modelRequests.map((request) => request.body.input))).not.toContain(STUB_TOKEN);
});

test("a row's picture is its feature's first image attached, fetched with the token in its header alone and drawn from an object URL, a thumbnail's place kept where it has none; a link and a value that is a web address open their page in a new tab", async ({ page }) => {
  const attachments = {
    2: [{ id: 10, name: "a.png", contentType: "image/png" }],
    4: [{ id: 11, name: "notes.txt", contentType: "text/plain" }, { id: 12, name: "b.jpg", contentType: "image/jpeg" }],
  };
  const ui = [
    'item = Row([Picture(attachment=true, size="small", description=$Case_Numbe), Column([Text($Case_Numbe), Field("Report", formatString("https://example.org/cases/${Case_Numbe}"))])])',
    'root = Column([List(_template($/results/r1/rows, item)), Link("Crime data", "https://example.org/crimes")])',
  ].join("\n");
  const stubs = await openMap(page, {
    privateLayers: true,
    attachments,
    model: [
      { call: "queryFeatures", args: { layer: LAYER_ID, description: "Cases in 2015", where: "Year = 2015", outFields: ["Case_Numbe"] } },
      { call: "send_ui", args: { ui, say: "Here are the cases." } },
    ],
  });
  await ask(page, "Show the cases of 2015 with their photos");
  const surface = page.locator(`[data-surface="${SURFACE_ID}"]`);
  await expect(surface.getByText("HY229982", { exact: true })).toBeVisible();
  // The model was told the layer holds attachments; it named no feature or layer for a picture.
  expect(JSON.stringify(stubs.modelRequests[0]!.body.input)).toContain("it holds attachments");

  const pictures = surface.locator(".a2ui-picture img");
  await expect(pictures).toHaveCount(2);
  expect(await pictures.evaluateAll((images) => images.map((image) => [(image as HTMLImageElement).alt, (image as HTMLImageElement).src.slice(0, 5)])))
    .toEqual([["HY288269", "blob:"], ["HY253087", "blob:"]]);
  await expect(pictures.first()).toHaveJSProperty("complete", true);
  expect(await pictures.first().evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBe(1);
  // Each row with no image keeps a thumbnail's place.
  await expect(surface.locator(".a2ui-picture-none")).toHaveCount(4);
  const files = stubs.requests.filter((request) => /\/attachments\/\d+$/.test(new URL(request.url).pathname));
  expect(files.map((request) => new URL(request.url).pathname.split("/").slice(-3).join("/")).sort()).toEqual(["2/attachments/10", "4/attachments/12"]);
  for (const request of files) expect(request.headers["x-esri-authorization"]).toBe(`Bearer ${STUB_TOKEN}`);

  const link = surface.getByRole("link", { name: "Crime data" });
  await expect(link).toHaveAttribute("href", "https://example.org/crimes");
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  await expect(surface.getByRole("link", { name: "https://example.org/cases/HY290547" })).toHaveAttribute("href", "https://example.org/cases/HY290547");

  expect(stubs.aborted, "nothing went unanswered").toEqual([]);
  for (const request of stubs.requests) expect(request.url).not.toContain(STUB_TOKEN);
  expect(JSON.stringify(stubs.modelRequests.map((request) => request.body.input))).not.toMatch(/attachments\/\d|blob:/);
});

test("replying to an older answer locates its three features after another result became what \"these\" refers to; a follow-up button in it replies to it too", async ({ page }) => {
  const first = "List three records.", second = "Now show five.";
  const list = (limit: number): Step => ({ call: "queryFeatures", args: {
    layer: LAYER_ID, description: `First ${limit} records`, orderByFields: ["FID ASC"], outFields: ["Case_Numbe"], num: limit, select: "none", zoom: false,
  } });
  // The first answer offers a follow-up: a button whose words come back as the user's next message.
  const followUp: Step = { call: "send_ui", args: {
    ui: LIST_UI.replace("root = Column([Text($/results/r1/description), ", 'more = Button(Text("Locate them"), action=Event("ask", {text: "Locate them on the map."}))\nroot = Column([Text($/results/r1/description), more, '),
    say: "Here are three records.",
  } };
  const stubs = await openMap(page, { model: [
    list(3), followUp, list(5), { say: "Found five." },
    { call: "zoomTo", args: { result: "r2" } }, { call: "zoomTo", args: { result: "r1" } }, { say: "Located the original three." },
    { call: "zoomTo", args: { result: "r1" } }, { say: "Located them." },
  ] });
  const replyButton = "Quote this answer";
  await expect(page.getByRole("button", { name: replyButton })).toHaveCount(0);
  await ask(page, first);
  const answer = page.getByRole("group", { name: "Q&A: " + first, exact: true });
  const toolbar = answer.getByRole("group", { name: "Answer actions" });
  const reply = toolbar.getByRole("button", { name: replyButton });
  await expect(reply).toBeEnabled();
  // Capture the browser write without changing the operating system clipboard.
  await page.evaluate(() => {
    let text = "";
    Object.defineProperty(navigator, "clipboard", {value: {
      writeText: async (value: string) => { text = value; }, readText: async () => text,
    }});
  });
  await answer.locator(".chat-answer-bubble").hover();
  await toolbar.getByRole("button", { name: "Copy answer" }).click();
  await expect(toolbar.getByRole("status")).toHaveText("Copied");
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied.replace(/\s+/g, " ").trim()).toBe("First 3 records HY290547 HY288269 HY262239 Here are three records.");
  expect(stubs.modelRequests).toHaveLength(2);
  await ask(page, second);
  await expect(page.getByText("Found five.")).toBeVisible();
  const input = page.getByRole("textbox", { name: "Ask about this map" });
  const message = "Locate them on the map.";
  await input.fill(message);
  await answer.locator(".chat-answer-bubble").hover();
  await reply.click();
  const chip = page.getByRole("group", { name: "Replying to", exact: true });
  await expect(chip).toContainText(first);
  await expect(chip).toContainText("Here are three records.");
  await chip.getByRole("button", { name: "Remove reference" }).click();
  await expect(input).toHaveValue(message);
  await answer.locator(".chat-answer-bubble").hover();
  await reply.click();
  await expect(input).toBeFocused();
  expect(stubs.modelRequests).toHaveLength(4);
  const mark = stubs.queries.length;
  await input.press("Enter");
  await expect(page.getByText("Located the original three.")).toBeVisible();
  await expect(chip).toHaveCount(0);
  await expect(page.locator(".chat-user").last()).toContainText(first);
  const sentTurn = JSON.stringify(stubs.modelRequests[4]!.body.input);
  expect(sentTurn).toContain("Selected map handles: r1.");
  expect(sentTurn).not.toContain("HY290547"); // a row visible in the selected answer
  expect(toolOutputs(stubs.modelRequests[5]!).at(-1)).toContain('"r2" is not from the selected answer');
  expect(toolOutputs(stubs.modelRequests[6]!).at(-1)).toContain("the 3 feature(s)");
  expect(stubs.queries.slice(mark).filter(p => p.get("returnExtentOnly") === "true").map(p => p.get("where"))).toEqual(["FID IN (1, 2, 3)"]);

  // Its follow-up button, clicked now, is a reply to it as well: "them" are its features, not the latest answer's.
  await answer.getByRole("button", { name: "Locate them" }).click();
  await expect(page.getByText("Located them.")).toBeVisible();
  await expect(page.locator(".chat-user").last()).toContainText(first);
  const clicked = JSON.stringify(stubs.modelRequests[7]!.body.input);
  expect(clicked).toContain("Selected map handles: r1.");
  expect(clicked).toContain("User: Locate them on the map.");
  expect(stubs.modelRequests).toHaveLength(9);
});

test("a statistic over a SQL expression goes to the service as the expression, its division decimal, and its order as MAX(<expression>) DESC", async ({ page }) => {
  const asked = "Year / 2";
  const expression = "Year / CAST(2 AS FLOAT)";
  const stubs = await openMap(page, {
    model: [
      {
        call: "queryFeatures",
        args: {
          layer: LAYER_ID, description: "Half the latest year per type",
          outStatistics: [{ statisticType: "max", onStatisticField: asked, outStatisticFieldName: "half" }], groupByFieldsForStatistics: ["Primary_Ty"], orderByFields: ["half DESC"], num: 5,
        },
      },
      { say: "Every type peaks in 2015." },
    ],
    statistics: (params) => params.get("outStatistics")?.includes('"half"')
      ? [{ Primary_Ty: "ROBBERY", half: 1007.5 }, { Primary_Ty: "BATTERY", half: 1007.5 }, { Primary_Ty: "ASSAULT", half: 1007.5 }]
      : [],
  });
  await ask(page, "What is half the latest year of each type?");

  await expect(page.getByText("Every type peaks in 2015.")).toBeVisible();
  const query = sent(stubs, (params) => params.get("outStatistics")?.includes('"half"') === true);
  expect(JSON.parse(query.get("outStatistics")!)).toEqual([{ statisticType: "max", onStatisticField: expression, outStatisticFieldName: "half" }]);
  expect(query.get("groupByFieldsForStatistics")).toBe("Primary_Ty");
  expect(query.get("orderByFields")).toBe(`MAX(${expression}) DESC`);
  expect(toolOutputs(stubs.modelRequests[1]!)[0]).toMatch(/^Result r1 — Half the latest year per type: 3 groups\./);
  expectConformingRequests(stubs);
});

const CALCULATED: Step = {
  call: "queryFeatures",
  args: { layer: LAYER_ID, description: "Ids scaled", outFields: ["Case_Numbe", "FID / 10 AS scaled"], orderByFields: ["scaled DESC"], num: 3 },
};

test("a calculated column goes out as <expression> AS <name>, ordered by the expression, where the layer advertises it", async ({ page }) => {
  const stubs = await openMap(page, { model: [CALCULATED, { say: "Done." }] });
  await ask(page, "Scale the ids.");

  await expect(page.getByText("Done.")).toBeVisible();
  const query = sent(stubs, (params) => params.get("outFields")?.includes(" AS scaled") === true);
  expect(query.get("outFields")).toBe("FID,Case_Numbe,FID / CAST(10 AS FLOAT) AS scaled");
  expect(query.get("orderByFields")).toBe("FID / CAST(10 AS FLOAT) DESC");
  expect(toolOutputs(stubs.modelRequests[1]!)[0]).toContain("each with: objectId, Case_Numbe, scaled.");
});

test("a calculated column on a layer that does not advertise it is refused to the model, and nothing is sent; a query the service fails is told to the model, and the task eval takes it for the service's, a basemap's failure not", async ({ page }) => {
  const stubs = await openMap(page, {
    model: [
      CALCULATED, { say: "That layer cannot calculate columns." },
      { call: "queryFeatures", args: { layer: LAYER_ID, description: "All cases", where: "1=1" } }, { say: "The service failed." },
    ],
    layer: (layer) => ({ ...layer, advancedQueryCapabilities: { ...layer.advancedQueryCapabilities, supportsOutFieldSQLExpression: false } }),
  });
  await ask(page, "Scale the ids.");

  await expect(page.getByText("That layer cannot calculate columns.")).toBeVisible();
  expect(toolOutputs(stubs.modelRequests[1]!)[0]).toMatch(new RegExp(`^queryFeatures was refused: layer "${LAYER_ID}" does not return calculated columns`));
  expect(stubs.queries.filter((params) => params.get("outFields")?.includes(" AS ") === true)).toEqual([]);

  // A layer query the service fails during a turn, and a basemap request no answer rests on, failing beside it: only the
  // first is the service failing the turn (`watchOutages`; 12-14, a network refused every basemap request).
  const outages = watchOutages(page);
  const mark = outages.mark();
  await page.route(`${LAYER_URL}/query**`, (route) => route.fulfill({ status: 500, body: "{}" }));
  await page.evaluate(() => fetch("https://basemaps.arcgis.com/arcgis/rest/services/World_Basemap_v2/VectorTileServer?f=json").catch(() => undefined));
  await ask(page, "How many cases are there?");
  await expect(page.getByText("The service failed.")).toBeVisible();
  expect(toolOutputs(stubs.modelRequests[3]!)[0]).toMatch(/^queryFeatures was refused: the query failed/);
  const failed = serviceFailures(outages.since(mark), []);
  expect(failed.length).toBeGreaterThan(0);
  expect(failed.every((each) => each.endsWith(`${new URL(LAYER_URL).host}${new URL(LAYER_URL).pathname}/query`)), failed.join("\n")).toBe(true);
  expect(stubs.aborted, "the basemap request failed, and was not counted").toContain("https://basemaps.arcgis.com/arcgis/rest/services/World_Basemap_v2/VectorTileServer");
});

test("a layer that lacks a capability every tool needs stops the map, saying what is missing", async ({ page }) => {
  const stubs = await stub(page, {
    layer: (layer) => ({ ...layer, supportsStatistics: false, advancedQueryCapabilities: { ...layer.advancedQueryCapabilities, supportsStatistics: false } }),
  });
  await seedCredential(page);
  await page.goto(`/chat?webmap=${ITEM_ID}`);

  await expect(page.getByRole("alert").filter({ hasText: "The map did not load" })).toHaveText(/The map did not load: this map cannot be used: "ChicagoCr" does not support statistics\./);
  await expect(page.getByRole("textbox", { name: "Ask about this map" })).toHaveCount(0);
  expect(stubs.modelRequests).toHaveLength(0);
});

test("a definition expression the web map gives a layer is the layer: every query is within it, and no filter clears it; its pop-up's labels and formats and the service's descriptions and coded values say what fields mean, a value drawn as the map shows it", async ({ page }) => {
  const stubs = await openMap(page, {
    scope: "Year = 2015",
    popupInfo: {
      title: "{Case_Numbe}",
      fieldInfos: [{ fieldName: "Primary_Ty", label: "Offense type", visible: false }, { fieldName: "Year", format: { places: 2, digitSeparator: true } }],
    },
    layer: (layer) => ({ ...layer, fields: layer.fields.map((field) => field.name === "Arrest"
      ? {
        ...field, description: JSON.stringify({ value: "Whether an arrest was made.", fieldValueType: "binary" }),
        domain: { type: "codedValue", name: "Arrested", codedValues: [{ code: "TRUE", name: "Arrested" }, { code: "FALSE", name: "Not arrested" }] },
      } : field) }),
    model: [
      { call: "queryFeatures", args: { layer: LAYER_ID, description: "Robberies", where: "Primary_Ty = 'ROBBERY'", select: "none", zoom: false } },
      {
        call: "send_ui",
        args: {
          ui: "row = Row([Badge($Arrest), Text($Year)])\nroot = Column([List(_template($/results/r1/rows, row)), Table(rows=$/results/r1/rows, columns=[{key: \"Arrest\", label: \"Arrest\"}]),"
            + " Details([Field(\"Arrest\", $/results/r1/rows/0/Arrest), Field(\"Year\", $/results/r1/rows/0/Year)])])",
          say: "Found them.",
        },
      },
      { call: "setLayerFilter", args: { layer: LAYER_ID, where: "Arrest = 'TRUE'" } },
      { call: "clearLayerFilter", args: { layer: LAYER_ID } },
      { say: "Cleared." },
    ],
  });
  await ask(page, "Robberies?");
  await expect(page.getByText("Found them.")).toBeVisible();
  const told = JSON.stringify(stubs.modelRequests[0]!.body.input);
  expect(told).toContain("The map keeps only features where Year = 2015");
  expect(told).toMatch(/no filter; the 6 features the map keeps are drawn/);
  // A label is read whether or not the pop-up shows the field; what the pop-up shows of a feature is said too.
  expect(told).toContain('Primary_Ty \\"Offense type\\": string');
  expect(told).toContain('Its pop-up titles a feature \\"{Case_Numbe}\\", each {field} its value, and shows these fields, in order: ');
  expect(told).toContain('Arrest: string — \\"Whether an arrest was made.\\"');
  sent(stubs, (params) => params.get("where") === "(Year = 2015) AND (Primary_Ty = 'ROBBERY')" && !params.has("returnCountOnly"));
  // The rows keep the code and the year; what is drawn is the code's meaning and the year as the pop-up formats it, grouped.
  const answer = page.getByRole("group", { name: "Q&A: Robberies?" });
  const drawn = ["Not arrested", "Not arrested", "Not arrested", "Not arrested", "Arrested", "Not arrested"];
  await expect(answer.locator(".a2ui-badge")).toHaveText(drawn);
  // The pop-up's places are the most decimals shown, none trailing: each row's, and the first's in Details.
  await expect(answer.getByText("2,015", { exact: true })).toHaveCount(7);
  await expect(answer.locator("td")).toHaveText(drawn);
  // Details lines each label up beside its value, drawn as the map shows its field.
  const details = answer.locator(".a2ui-details");
  await expect(details.locator(".a2ui-field-value")).toHaveText(["Not arrested", "2,015"]);
  const [label, value] = [(await details.locator(".a2ui-field-label").first().boundingBox())!, (await details.locator(".a2ui-field-value").first().boundingBox())!];
  expect(value.x, "the value beside its label").toBeGreaterThanOrEqual(label.x + label.width);
  expect(Math.abs(value.y - label.y), "on its line").toBeLessThan(2);

  await ask(page, "Only arrests, then all again.");
  await expect(page.getByText("Cleared.")).toBeVisible();
  sent(stubs, (params) => params.get("where") === "(Year = 2015) AND (Arrest = 'TRUE')" && params.get("returnCountOnly") === "true");
  const cleared = toolOutputs(stubs.modelRequests[4]!).at(-1)!;
  expect(cleared).toMatch(/^Filter .*Arrest = 'TRUE'.* cleared/);
  expect(cleared).not.toContain("Year = 2015");
});

test("a statistics row's button zooms to the features it counted, by ref; \"of these\" copies its result's definition with its values; a filter may keep a place", async ({ page }) => {
  const stubs = await openMap(page, {
    model: [
      { call: "queryFeatures", args: { layer: LAYER_ID, description: "Cases per type", outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }], groupByFieldsForStatistics: ["Primary_Ty"] } },
      {
        call: "send_ui",
        args: {
          ui: [
            'locate = IconButton("locate", formatString("Locate ${Primary_Ty}"), Event("zoomTo", {ref: $ref}))',
            "root = List(_template($/results/r1/rows, Row([Text($Primary_Ty), Text($count), locate])))",
          ].join("\n"),
          say: "Cases per type.",
        },
      },
      { call: "queryFeatures", args: { layer: LAYER_ID, description: "Of these, 2015", where: "Primary_Ty = 'BATTERY' AND Year = 2015", select: "none", zoom: false } },
      { say: "Found them." },
      { call: "setLayerFilter", args: { layer: LAYER_ID, where: "Year = 2015", spatial: { layer: LAYER_ID, where: "FID = 2", distance: 5, units: "kilometers" } } },
      { say: "Filtered." },
    ],
    // A service may answer a named statistic in another case.
    statistics: () => [{ Primary_Ty: "ROBBERY", COUNT: 2 }, { Primary_Ty: "BATTERY", COUNT: 4 }],
  });
  await ask(page, "How many cases of each type?");

  const surface = page.locator(`[data-surface="${SURFACE_ID}"]`);
  await expect(surface.getByText("BATTERY")).toBeVisible();
  expect(toolOutputs(stubs.modelRequests[1]!)[0]).toContain("each with: ref, Primary_Ty, count.");
  expect(toolOutputs(stubs.modelRequests[1]!)[0]).toContain('{"ref":"r1/2","Primary_Ty":"BATTERY","count":4}');
  await expect(surface.getByText("4", { exact: true })).toBeVisible();

  const before = stubs.queries.length;
  await surface.getByRole("button", { name: "Locate BATTERY" }).click();
  // The stub does not evaluate SQL: all six fixture features answer the group's condition.
  await expect.poll(() => stubs.queries.slice(before).some((params) => params.get("where") === "Primary_Ty = 'BATTERY'" && params.get("returnExtentOnly") === "true")).toBe(true);
  expect(stubs.modelRequests).toHaveLength(2);

  // The click left the row as what "these" refers to; the next turn is told so, with its result's definition to copy,
  // and the query asks the row's values and the new condition, naming no result.
  // The user picks another model beside the composer: it answers from the next message on.
  expect(stubs.modelRequests.every((request) => request.url === MODEL_URL)).toBe(true);
  await page.getByRole("combobox", { name: "Model" }).selectOption({ label: "Advanced" });
  await ask(page, "Of these, which are from 2015?");
  await expect(page.getByText("Found them.")).toBeVisible();
  expect(JSON.stringify(stubs.modelRequests[2]!.body.input)).toContain("refer to: r1/2 — row 2 of result r1 (Cases per type). A query about them copies r1's definition below, with the row's group values in its where clause.");
  expect(stubs.modelRequests[2]!.url).toBe("https://aimodelsdev.arcgis.com/gpt-6-astra/openai/v1/responses");
  expect(stubs.modelRequests[2]!.body["model"]).toBe("gpt-6-astra");
  expect(stubs.queries.some((params) => params.get("where") === "Primary_Ty = 'BATTERY' AND Year = 2015")).toBe(true);

  await ask(page, "Only 2015, near case 2.");
  await expect(page.getByText("Filtered.")).toBeVisible();
  expect(toolOutputs(stubs.modelRequests[5]!)[0]).toMatch(/^Filter on "ChicagoCr" set to Year = 2015, and only features within 5 kilometers of \d+ features? of "ChicagoCr" where FID = 2: \d+ of \d+ features drawn\./);
  expect(stubs.aborted, "nothing went unanswered").toEqual([]);
});

test("an app that names the chart catalog draws a result's rows as a chart, bound: a mark per row, labelled from the rows", async ({ page }) => {
  const stubs = await openMap(page, {
    model: [
      { call: "queryFeatures", args: { layer: LAYER_ID, description: "Cases per type", outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }], groupByFieldsForStatistics: ["Primary_Ty"] } },
      {
        call: "send_ui",
        args: {
          ui: 'root = VegaChart({title: "Cases per type", mark: "bar", data: {values: $/results/r1/rows}, encoding: {x: {field: "Primary_Ty", type: "nominal"}, y: {field: "count", type: "quantitative"}}})',
          say: "Cases per type, charted.",
        },
      },
    ],
    statistics: () => [{ Primary_Ty: "ROBBERY", count: 2 }, { Primary_Ty: "BATTERY", count: 4 }, { Primary_Ty: "THEFT", count: 1 }],
  }, "chart");
  await ask(page, "Chart the cases by type.");

  await expect(page.getByText("Cases per type, charted.")).toBeVisible();
  expect(stubs.modelRequests[0]!.body.instructions ?? JSON.stringify(stubs.modelRequests[0]!.body.input)).toContain("VegaChart");
  const chart = page.locator(`[data-surface="${SURFACE_ID}"] .a2ui-vega-chart`);
  await expect(chart.locator("svg .mark-rect path")).toHaveCount(3);
  for (const type of ["ROBBERY", "BATTERY", "THEFT"]) await expect(chart.locator("svg text", { hasText: type })).toHaveCount(1);
  await expect(chart.locator(".a2ui-vega-chart-error")).toHaveCount(0);
  expect(stubs.aborted, "the chart loaded nothing").toEqual([]);

  // Not placed, the chart is the chat's alone: nothing in the chat sets it out.
  const answer = page.locator(".chat-assistant", { hasText: "Cases per type, charted." });
  await answer.hover();
  const actions = answer.getByRole("group", { name: "Answer actions" }).getByRole("button");
  await expect(actions).toHaveCount(2);
  expect(await actions.evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label")))).toEqual(["Quote this answer", "Copy answer"]);
  await expect(page.locator(".workspace-panel")).toHaveCount(0);
  expect(stubs.modelRequests).toHaveLength(2);
});

test("a surface the model places moves to a workspace panel where it asked, and the chat keeps its words; dragged by hand, the next turn is told where it sits now; closed by its tab, the chat's note opens it again with no model", async ({ page }) => {
  const chartStep = (title: string): Step => ({
    call: "send_ui",
    args: {
      ui: `root = VegaChart({title: "${title}", mark: "bar", data: {values: $/results/r1/rows}, encoding: {x: {field: "Primary_Ty", type: "nominal"}, y: {field: "count", type: "quantitative"}}})`,
      say: "Cases per type, charted.",
      place: { key: "cases-by-type", title: "Cases per type", at: { side: "left", of: "map", share: 30 } },
    },
  });
  const stubs = await openMap(page, {
    model: [
      { call: "queryFeatures", args: { layer: LAYER_ID, description: "Cases per type", outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }], groupByFieldsForStatistics: ["Primary_Ty"] } },
      chartStep("Cases per type"),
      { say: "It is below the map." },
    ],
    statistics: () => [{ Primary_Ty: "ROBBERY", count: 2 }, { Primary_Ty: "BATTERY", count: 4 }],
  }, "chart");
  await ask(page, "Chart the cases by type.");

  const panel = page.locator('.workspace-panel[data-panel="cases-by-type"]');
  await expect(panel.locator(".a2ui-vega-chart svg .mark-rect path")).toHaveCount(2);
  const tab = page.locator(".dv-tab", { hasText: "Cases per type" });
  await expect(tab).toBeVisible();
  // An answer is in one place: the chat keeps its sentence and names the panel.
  const answer = page.locator(".chat-assistant", { hasText: "Cases per type, charted." });
  await expect(answer.locator(".chat-placed")).toHaveText("Placed beside the map: Cases per type");
  await expect(page.locator(`[data-surface="${SURFACE_ID}"]`)).toHaveCount(0);
  // A plain panel's tab shows, drags and closes it.
  await expect(tab.getByRole("button", { name: "Close tab" })).toHaveCount(1);
  expect(JSON.stringify(stubs.modelRequests[0]!.body.input)).toContain("No panels are open beside the map.");
  // Where the model asked: left of the map, with the share it gave.
  const [left, beside] = [(await panel.boundingBox())!, (await page.locator(".map-app-map").boundingBox())!];
  expect(left.x + left.width).toBeLessThanOrEqual(beside.x + 1);
  expect(left.width / (left.width + beside.width)).toBeCloseTo(0.3, 1);
  // Its one chart fills the panel: as wide as the panel's content, and as tall as the panel has room for.
  const chart = panel.locator(".a2ui-vega-chart svg").first();
  // Nothing under it: a panel's title says what it counted.
  await expect(panel.locator(".answer-conditions")).toHaveCount(0);
  const fills = async () => {
    const [box, room] = [(await chart.boundingBox())!, (await panel.boundingBox())!];
    return { width: box.width / (room.width - 32), bottom: room.y + room.height - (box.y + box.height) };
  };
  await expect.poll(async () => (await fills()).width).toBeGreaterThan(0.95);
  await expect.poll(async () => (await fills()).bottom).toBeLessThan(40);
  expect((await chart.boundingBox())!.height).toBeGreaterThan(290);

  // Dragged by its tab to the map's lower edge: the next turn is told the arrangement as it is, and that the user moved it.
  const map = page.locator(".map-app-map");
  const box = (await map.boundingBox())!;
  await tab.dragTo(map, { targetPosition: { x: box.width / 2, y: box.height - 8 } });
  await expect.poll(async () => (await panel.boundingBox())!.y).toBeGreaterThan(box.y + box.height / 2);
  // Below the map, wide and short: the chart follows, as wide again and within the panel's height.
  await expect.poll(async () => (await fills()).width).toBeGreaterThan(0.95);
  await expect.poll(async () => (await fills()).bottom).toBeGreaterThanOrEqual(0);
  await ask(page, "Where is the chart?");
  await expect(page.getByText("It is below the map.")).toBeVisible();
  const told = JSON.stringify(stubs.modelRequests[2]!.body.input);
  expect(told).toMatch(/Arranged around the map: column\(map \d+%, \\"cases-by-type\\" \d+%\)/);
  expect(told).toContain('Put where they are by the user\'s hand: \\"cases-by-type\\".');
  expect(stubs.modelRequests).toHaveLength(3);

  // Closed by its tab, it is gone; the chat's note opens it again with no model, its query asked again on the map as it is.
  const asked = stubs.queries.length;
  await tab.getByRole("button", { name: "Close tab" }).click();
  await expect(panel).toHaveCount(0);
  await answer.locator(".chat-placed").click();
  await expect(panel.locator(".a2ui-vega-chart svg .mark-rect path")).toHaveCount(2);
  expect(stubs.queries.length).toBeGreaterThan(asked);
  expect(stubs.modelRequests).toHaveLength(3);
});

test("a turn changes a panel's query: the panel shows the new answer, and both answers read back as they were", async ({ page }) => {
  const BY_TYPE = { layer: LAYER_ID, description: "Cases per type", outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }], groupByFieldsForStatistics: ["Primary_Ty"] };
  const stubs = await openMap(page, {
    model: [
      { call: "queryFeatures", args: BY_TYPE },
      {
        call: "send_ui",
        args: {
          ui: 'row = Text(formatString("${Primary_Ty}: ${count}"))\nroot = List(_template($/results/r1/rows, row))',
          say: "Cases per type.",
          place: { key: "types", title: "Cases per type" },
        },
      },
      { call: "send_ui", args: { change: { panel: "types", data: [{ id: "r1", query: { ...BY_TYPE, description: "Cases with an arrest per type", where: "Arrest = 'TRUE'" } }], title: "With an arrest" }, say: "Only those with an arrest." } },
    ],
    statistics: (params) => params.get("where")?.includes("Arrest") ? [{ Primary_Ty: "ROBBERY", count: 1 }] : [{ Primary_Ty: "ROBBERY", count: 2 }, { Primary_Ty: "BATTERY", count: 4 }],
  });
  await ask(page, "Cases per type?");
  const panel = page.locator('.workspace-panel[data-panel="types"]');
  await expect(panel.getByText("BATTERY: 4")).toBeVisible();

  await ask(page, "Only those with an arrest.");
  const second = page.locator(".chat-assistant", { hasText: "Only those with an arrest." });
  await expect(second).toBeVisible();
  // The turn was told the panel's query by the handle it shows, and its change was asked as the model's own query.
  expect(JSON.stringify(stubs.modelRequests[2]!.body.input)).toContain("A panel with its data and ui above can be changed with send_ui's change");
  sent(stubs, (params) => params.get("where")?.includes("Arrest = 'TRUE'") ?? false);
  // The panel shows the new answer under its new title; the earlier one, replaced, never comes back to the chat, which
  // keeps its words and that it was placed.
  await expect(panel.getByText("ROBBERY: 1")).toBeVisible();
  await expect(panel.getByText("BATTERY: 4")).toHaveCount(0);
  await expect(page.locator(".dv-tab", { hasText: "With an arrest" })).toBeVisible();
  const first = page.locator(".chat-assistant", { hasText: "Cases per type." });
  await expect(first.locator('[data-surface="turn-1"]')).toHaveCount(0);
  await expect(first.locator(".chat-placed")).toHaveText("Placed beside the map: Cases per type");
  await expect(second.locator(".chat-placed")).toHaveText("Placed beside the map: With an arrest");
  expect(stubs.modelRequests).toHaveLength(3);
  expect(stubs.aborted, "nothing went unanswered").toEqual([]);
});

test("a chart placed to refresh on the filter is asked again and redrawn in its panel when the filter changes, saying under which; what it counted is drawn under the chat's answer alone, the filter once over the map, where a click clears it with no model, clear of a launcher and in the narrow page; the chat's answer keeps what it showed", async ({ page }, testInfo) => {
  const stubs = await openMap(page, {
    model: [
      { call: "queryFeatures", args: { layer: LAYER_ID, description: "Cases per type", outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }], groupByFieldsForStatistics: ["Primary_Ty"] } },
      {
        call: "send_ui",
        args: {
          ui: [
            'title = Text(formatString("Cases per type, ${/results/r1/filter}"))',
            'chart = VegaChart({mark: "bar", height: 180, data: {values: $/results/r1/rows}, encoding: {x: {field: "Primary_Ty", type: "nominal"}, y: {field: "count", type: "quantitative"}}})',
            "root = Column([title, chart])",
          ].join("\n"),
          say: "Cases per type, charted.",
          place: { key: "cases-by-type", title: "Cases per type", watch: ["layerFilter"] },
        },
      },
      { call: "setLayerFilter", args: { layer: LAYER_ID, where: "Year = 2015" } },
      { say: "The chart shows 2015 now." },
      { call: "send_ui", args: { ui: "row = Text($Primary_Ty)\nroot = List(_template($/results/r1/rows, row))", say: "The types, in a launcher.", place: { key: "types", title: "Types", at: { controller: "top-right" } } } },
    ],
    statistics: (params) => params.get("where")?.includes("2015")
      ? [{ Primary_Ty: "ROBBERY", count: 2 }]
      : [{ Primary_Ty: "ROBBERY", count: 2 }, { Primary_Ty: "BATTERY", count: 4 }],
  }, "chart");
  await ask(page, "Chart the cases by type.");
  const panel = page.locator('.workspace-panel[data-panel="cases-by-type"]');
  await expect(panel.locator(".a2ui-vega-chart svg .mark-rect path")).toHaveCount(2);
  // The spec gave its height, so the chart keeps it as the panel changes size, and only its width follows.
  const drawn = () => panel.locator(".a2ui-vega-chart svg").evaluate((svg) => svg.getBoundingClientRect().toJSON() as DOMRect);
  await expect.poll(async () => Math.round((await drawn()).height)).toBe(180);
  const wide = (await drawn()).width;
  await page.setViewportSize({ width: 1100, height: 900 });
  await expect.poll(async () => (await drawn()).width).toBeLessThan(wide - 10);
  expect(Math.round((await drawn()).height)).toBe(180);
  // No filter, nothing to say; and a bound filter is empty rather than the Host's words. Under the chat's answer, what it
  // counted, in the Host's words; none under the chart.
  await expect(panel.locator(".workspace-note")).toHaveCount(0);
  await expect(panel.getByText("Cases per type,", { exact: true })).toBeVisible();
  await expect(panel.locator(".answer-conditions")).toHaveCount(0);
  const conditions = page.locator(".chat-log .answer-conditions");
  await expect(conditions).toHaveText(/^\s*Counted\s*“ChicagoCr”: every feature, counted per Primary_Ty\s*$/);
  // Folded under its heading until its user opens it.
  const countedLine = conditions.getByText("“ChicagoCr”: every feature, counted per Primary_Ty");
  await expect(countedLine).toBeHidden();
  await conditions.getByText("Counted", { exact: true }).click();
  await expect(countedLine).toBeVisible();
  const filters = page.getByRole("group", { name: "Map filters" });
  await expect(filters, "no filter, none said").toHaveCount(0);

  await ask(page, "Only 2015.");
  await expect(page.getByText("The chart shows 2015 now.")).toBeVisible();
  await expect(panel.locator(".a2ui-vega-chart svg .mark-rect path")).toHaveCount(1);
  await expect(panel.locator(".workspace-note")).toHaveCount(0);
  await expect(panel.locator(".answer-conditions")).toHaveCount(0);
  await expect(panel.getByText("Cases per type, Year = 2015")).toBeVisible();
  // The filter, once at the map's bottom right in the Host's words, whatever follows it.
  await expect(filters).toHaveText(/^\s*Filtered\s*“ChicagoCr”: Year is 2015\s*$/);

  // With a launcher open on a corner, and in the narrow page, it is drawn clear of the launcher, inside the map.
  await ask(page, "Keep the types in a launcher.");
  const launcher = page.getByRole("toolbar", { name: "Launcher, top right" });
  await expect(launcher).toBeVisible();
  const clear = async () => {
    const [chip, icons, map] = [(await filters.boundingBox())!, (await launcher.boundingBox())!, (await page.locator(".map-app-map").boundingBox())!];
    const apart = chip.x + chip.width <= icons.x || icons.x + icons.width <= chip.x || chip.y + chip.height <= icons.y || icons.y + icons.height <= chip.y;
    // Nothing drawn over it: the launcher's open panel starts below it too.
    const seen = await filters.evaluate((row) => {
      const box = row.getBoundingClientRect();
      return row.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    });
    return apart && seen && chip.x >= map.x && chip.x + chip.width <= map.x + map.width;
  };
  await page.screenshot({ path: testInfo.outputPath("filters-1100x900.png") });
  expect(await clear()).toBe(true);
  await page.setViewportSize({ width: 700, height: 900 });
  await page.getByRole("button", { name: "Close the conversation" }).click();
  await expect.poll(clear).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("filters-700x900.png") });

  // Its clear runs the map's own action, with no model: the panel following the filter is asked again without it.
  await filters.getByRole("button", { name: "Clear the filter on “ChicagoCr”" }).click();
  await expect(filters).toHaveCount(0);
  await expect(panel.locator(".a2ui-vega-chart svg .mark-rect path")).toHaveCount(2);
  expect(stubs.modelRequests).toHaveLength(5);
});

test("a table placed in the workspace goes below the map, scrolls under its header within the height left, and a click on a row locates it without the model", async ({ page }) => {
  const stubs = await openMap(page, {
    model: [
      { call: "queryFeatures", args: { layer: LAYER_ID, description: "Robberies in 2015", where: "Year = 2015 AND Primary_Ty = 'ROBBERY'", outFields: ["Case_Numbe", "Primary_Ty"] } },
      {
        call: "send_ui",
        args: {
          ui: `root = Column([Text($/results/r1/description), Table(rows=$/results/r1/rows, columns=[{key: "Case_Numbe", label: "Case"}, {key: "Primary_Ty", label: "Type"}], action=Event("zoomTo", {layer: "${LAYER_ID}", objectId: $objectId}))])`,
          say: "The robberies of 2015, as a table.",
          place: { key: "robberies", title: "Robberies in 2015" },
        },
      },
    ],
  });
  await page.setViewportSize({ width: 1280, height: 1000 });
  await ask(page, "Table the robberies of 2015.");
  const panel = page.locator('.workspace-panel[data-panel="robberies"]');
  const table = panel.getByRole("table");
  await expect(table.getByRole("columnheader")).toHaveText(["Case", "Type"]);
  await expect(table.getByRole("row")).toHaveCount(7);
  const map = (await page.locator(".map-app-map").boundingBox())!;
  const placed = (await panel.boundingBox())!;
  expect(placed.y, "below the map").toBeGreaterThanOrEqual(map.y + map.height - 1);
  // Seven rows need less than its share: the panel is as tall as what it holds, all of it, and the map keeps the rest.
  const workspaceHeight = (await page.locator(".workspace").boundingBox())!.height;
  await expect.poll(async () => (await panel.boundingBox())!.height).toBeLessThan(workspaceHeight * 0.35 - 20);
  const fitted = (await panel.boundingBox())!;
  expect(fitted.height, "every row in sight").toBeGreaterThanOrEqual((await table.boundingBox())!.height);
  const content = await panel.evaluate((element) => [...element.children].reduce((bottom, child) => Math.max(bottom, child.getBoundingClientRect().bottom), 0));
  expect(fitted.y + fitted.height - content, "no empty space under the table").toBeLessThan(40);

  // Made shorter than it needs, the table scrolls under its header below the text, and the panel itself does not.
  await page.setViewportSize({ width: 1280, height: 820 });
  const scroll = panel.locator(".a2ui-table-scroll");
  await expect.poll(() => scroll.evaluate((element) => element.scrollHeight > element.clientHeight + 1)).toBe(true);
  await expect.poll(() => panel.evaluate((element) => element.scrollHeight - element.clientHeight), "one scrollbar").toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 1280, height: 1000 });

  const before = stubs.queries.length;
  await table.getByRole("row", { name: /HY288269/ }).click();
  await expect.poll(() => stubs.queries.slice(before).some((params) => params.get("objectIds") === "2" && params.get("returnExtentOnly") === "true")).toBe(true);
  expect(stubs.modelRequests).toHaveLength(2);
});

test("a row's button marks its feature and another shows a result apart, each said at the map's bottom right in the Host's words, under a launcher there, and each cleared there, all without the model", async ({ page }) => {
  const stubs = await openMap(page, {
    model: [
      { call: "queryFeatures", args: { layer: LAYER_ID, description: "Robberies in 2015", where: "Year = 2015 AND Primary_Ty = 'ROBBERY'", outFields: ["Case_Numbe"], zoom: false, select: "none" } },
      {
        call: "send_ui",
        args: {
          ui: [
            `row = Row([Text($Case_Numbe), IconButton("mark", formatString("Mark \${Case_Numbe}"), Event("markFeatures", {how: "add", layer: "${LAYER_ID}", objectId: $objectId}))])`,
            `show = Button(Text("Show them all"), action=Event("showOnMap", {how: "add", result: "r1"}))`,
            "root = Column([List(_template($/results/r1/rows, row)), show])",
          ].join("\n"),
          say: "The robberies of 2015.",
          place: { key: "robberies", title: "Robberies", at: { controller: "bottom-right" } },
        },
      },
    ],
  });
  await ask(page, "List the robberies of 2015.");
  const answer = page.locator(".map-controller-panel");
  const marks = page.getByRole("group", { name: "Map marks" });
  const shown = page.getByRole("group", { name: "Shown apart" });
  await expect(marks).toHaveCount(0);

  const before = stubs.queries.length;
  await answer.getByRole("button", { name: "Mark HY288269" }).click();
  await expect(marks).toHaveText(/^\s*Marked\s*“[^”]+”\s*$/);
  // Its pin is drawn where the feature is, asked by its id with its shape.
  await expect.poll(() => stubs.queries.slice(before).some((params) => params.get("objectIds") === "2" && params.get("returnGeometry") !== "false")).toBe(true);
  await answer.getByRole("button", { name: "Show them all" }).click();
  await expect(shown).toHaveText(/^\s*Shown\s*Robberies in 2015\s*$/);
  // At the map's bottom right, the launcher on that corner above it, nothing over it.
  const box = page.locator(".map-held");
  const launcher = page.getByRole("toolbar", { name: "Launcher, bottom right" });
  const placed = async () => {
    const [held, map] = [(await box.boundingBox())!, (await page.locator(".map-app-map").boundingBox())!];
    const above = await Promise.all([launcher, answer].map(async (each) => (await each.boundingBox())!.y + (await each.boundingBox())!.height <= held.y));
    return map.x + map.width - (held.x + held.width) < 30 && map.y + map.height - (held.y + held.height) < 50 && above.every(Boolean);
  };
  await expect.poll(placed).toBe(true);
  await page.screenshot({ path: test.info().outputPath("marks-and-shown.png") });

  await marks.getByRole("button", { name: "Take every mark off the map" }).click();
  await expect(marks).toHaveCount(0);
  await shown.getByRole("button", { name: "Take “Robberies in 2015” off the map" }).click();
  await expect(shown).toHaveCount(0);
  expect(stubs.modelRequests).toHaveLength(2);
});

test("a value with another reading in view is asked about first, with the Host's card alone, its choice the user's next message; then a table of what is in view watches the view: a pan asks again once, without the model or the question; a row selects its feature without moving the view, a feature clicked on the map is marked, and a click on nothing clears it", async ({ page }) => {
  const THEFTS = { call: "queryFeatures", args: { layer: LAYER_ID, description: "Thefts in view", where: "Primary_Ty = 'THEFT'", spatial: { view: true }, outFields: ["Case_Numbe", "Primary_Ty"], zoom: false, select: "none" } };
  const stubs = await openMap(page, {
    model: [
      // Centres the view on a feature, so the test knows where it is on screen.
      { call: "zoomTo", args: { layer: LAYER_ID, objectIds: [2] } },
      // Another reading in view: not answered, the user asked; and asked again once they choose, it asks no one.
      THEFTS,
      THEFTS,
      {
        call: "send_ui",
        args: {
          ui: `root = Table(rows=$/results/r1/rows, columns=[{key: "Case_Numbe", label: "Case"}, {key: "Primary_Ty", label: "Type"}], action=Event("zoomTo", {layer: "${LAYER_ID}", objectId: $objectId}))`,
          say: "The cases in view.",
          place: { key: "in-view", title: "Cases in view", watch: ["view"] },
        },
      },
    ],
    // The field's common values, read once a page; then, in view, the other readings counted.
    statistics: (params) => params.get("where") === "1=1"
      ? [{ Primary_Ty: "THEFT", count: 5 }, { Primary_Ty: "MOTOR VEHICLE THEFT", count: 2 }]
      : [{ Primary_Ty: "MOTOR VEHICLE THEFT", count: 1 }],
  });
  await page.setViewportSize({ width: 1280, height: 1000 });
  await ask(page, "Which cases are in view?");
  // The Host's card alone, with no count: the values compared, the other reading, and all of them.
  const question = page.locator(".chat-log").getByText(/^Which .+ do you mean by “THEFT”\?$/);
  await expect(question).toBeVisible();
  const card = page.locator(".chat-log .chat-assistant").last();
  for (const label of ["“THEFT” only", "“MOTOR VEHICLE THEFT”", "All of these"]) await expect(card.getByRole("button", { name: label })).toBeVisible();
  expect(await card.innerText()).not.toMatch(/\d/);
  await expect(page.locator('.workspace-panel[data-panel="in-view"]')).toHaveCount(0);
  expect(stubs.modelRequests).toHaveLength(2);
  await card.getByRole("button", { name: "“THEFT” only" }).click();
  await expect(page.locator(".chat-log").getByText(/^.+ “THEFT” only$/).last()).toBeVisible();
  const table = page.locator('.workspace-panel[data-panel="in-view"]').getByRole("table");
  await expect(table.getByRole("row")).toHaveCount(7);
  const marked = table.locator("tbody tr[data-selected]");
  // One selection: the model's zoom selected feature 2, and its query, told to, left that as it was.
  await expect(marked).toHaveCount(1);

  // A row selects its feature and the view stays, so the table keeps its rows. (The panel set out below
  // shrinks the map, which is a new view the panel is asked again on, once; under load that comes late, so it is awaited.)
  const inView = () => stubs.queries.filter((params) => params.has("geometry") && params.get("returnGeometry") === "false" && params.get("returnCountOnly") !== "true" && !params.has("outStatistics"));
  // The question's turn asked it too, its rows unused, before the answer's turn asked it again.
  await expect.poll(() => inView().length).toBe(3);
  const asked = inView().length;
  const zooms = () => stubs.queries.filter((params) => params.get("returnExtentOnly") === "true").length;
  const zoomed = zooms();
  await table.getByRole("row", { name: /HY288269/ }).click();
  await expect(marked).toHaveText(/HY288269/);
  await page.waitForTimeout(1000);
  expect(zooms(), "no zoom").toBe(zoomed);
  expect(inView().length).toBe(asked);
  await expect(table.getByRole("row")).toHaveCount(7);

  // On the map: a click on nothing clears it; on the feature, once the view is centred on it, selects it again.
  const view = page.getByTestId("map");
  const box = (await view.boundingBox())!;
  await view.click({ position: { x: box.width * 0.85, y: box.height * 0.3 } });
  await expect(marked).toHaveCount(0);
  await view.click({ position: { x: box.width / 2, y: box.height / 2 } });
  await expect(marked).toHaveText(/HY288269/);

  // What it counted is said under the chat's answer that placed it, not under the panel.
  await expect(page.locator(".chat-log .answer-conditions")).toContainText("“THEFT”");
  await expect(page.locator('.workspace-panel[data-panel="in-view"] .answer-conditions')).toHaveCount(0);

  // A pan comes to rest once: the panel's query is asked once more, inside the new view, alone: asked again with no model,
  // it asks no one, and no other reading is counted.
  const before = inView();
  const sent = stubs.queries.length;
  const sentSince = () => stubs.queries.slice(sent).filter((params) => params.get("returnGeometry") === "false" && params.get("returnCountOnly") !== "true");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 200, box.y + box.height / 2, { steps: 10 });
  await page.mouse.up();
  await expect.poll(() => inView().length).toBe(before.length + 1);
  expect(inView().at(-1)!.get("geometry")).not.toBe(before.at(-1)!.get("geometry"));
  await page.waitForTimeout(1500);
  expect(inView().length, "one query per pan").toBe(before.length + 1);
  expect(sentSince().map((params) => (params.get("outStatistics") ? params.get("where") : "rows")), "one request per pan").toEqual(["rows"]);
  await expect(table.getByRole("row")).toHaveCount(7);
  expect(stubs.modelRequests).toHaveLength(4);
});

test("a row's checkbox in a panel is the map's selection: checked while its feature is selected, a click adds or takes it out without the model, a click on the map moves it; placed as the page narrows, it is a panel still, the chat's note showing it", async ({ page }) => {
  const stubs = await openMap(page, {
    model: [
      // Centres the view on a feature, so the test knows where it is on screen; it is selected.
      { call: "zoomTo", args: { layer: LAYER_ID, objectIds: [2] } },
      { call: "queryFeatures", args: { layer: LAYER_ID, description: "Cases", outFields: ["Case_Numbe"], zoom: false, select: "none" } },
      {
        call: "send_ui",
        args: {
          ui: "item = ListItem(leading=Check(), title=$Case_Numbe)\nroot = List(_template($/results/r1/rows, item))",
          say: "The cases.",
          place: { key: "cases", title: "Cases" },
        },
      },
      // The same, placed as the page narrows.
      {
        call: "send_ui",
        args: { ui: "item = ListItem(leading=Check(), title=$Case_Numbe)\nroot = List(_template($/results/r1/rows, item))", say: "The cases, here.", place: { key: "here", title: "Cases here" } },
      },
    ],
  });
  await page.setViewportSize({ width: 1280, height: 1000 });
  await ask(page, "Which cases are there?");
  const boxes = page.locator('.workspace-panel[data-panel="cases"]').getByRole("checkbox");
  await expect(boxes).toHaveCount(6);
  const checked = () => boxes.evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).checked));
  // The model's zoom selected HY288269, the second row; its query left that as it was.
  await expect.poll(checked).toEqual([false, true, false, false, false, false]);

  // A click adds the row's feature to the selection, and on a checked box takes it out: the box shows what the map has.
  await boxes.nth(0).click();
  await expect.poll(checked).toEqual([true, true, false, false, false, false]);
  await boxes.nth(1).click();
  await expect.poll(checked).toEqual([true, false, false, false, false, false]);

  // On the map: a click on nothing clears the selection; on the feature at the centre, it is the selection.
  const view = page.getByTestId("map");
  const box = (await view.boundingBox())!;
  await view.click({ position: { x: box.width * 0.85, y: box.height * 0.3 } });
  await expect.poll(checked).toEqual([false, false, false, false, false, false]);
  await view.click({ position: { x: box.width / 2, y: box.height / 2 } });
  await expect.poll(checked).toEqual([false, true, false, false, false, false]);
  expect(stubs.modelRequests, "no click is a turn").toHaveLength(3);

  // Placed as the page narrows, it is a panel still, and the chat a drawer over the workspace, which keeps the whole width.
  await askNarrowing(page, "Show them here.");
  const here = page.locator(".chat-assistant", { hasText: "The cases, here." });
  await expect(here.getByText("HY288269")).toHaveCount(0);
  await expect(page.locator('.workspace-panel[data-panel="here"]').getByRole("checkbox")).toHaveCount(6);
  const chat = page.getByRole("complementary", { name: "Conversation" });
  // All of the page but its navigation.
  expect((await page.locator(".workspace").boundingBox())!.width).toBe(800 - 48);
  expect((await chat.boundingBox())!.x).toBe(800 - 440);
  // Its note shows the panel, the drawer giving way to it.
  await here.locator(".chat-placed").click();
  await expect(chat).toBeHidden();
  const shownAt = (await page.locator('.workspace-panel[data-panel="here"]').boundingBox())!;
  const atPanel = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest(".workspace-panel")?.getAttribute("data-panel"), { x: shownAt.x + shownAt.width / 2, y: shownAt.y + 20 });
  expect(atPanel).toBe("here");
  // The panel's answer, placed, is said to be so, and is not drawn in the chat.
  await page.getByRole("button", { name: "Open the conversation" }).click();
  const first = page.locator(".chat-assistant", { hasText: "The cases." }).first();
  await expect(first.locator(".chat-placed")).toHaveText("Placed beside the map: Cases");
  await expect(first.getByText("HY288269")).toHaveCount(0);
});

test("a panel of what is selected follows the selection, without the model: a row's checkbox in another panel or a click on the map changes what it shows, and while nothing is selected the Host says what to select where its rows would be", async ({ page }) => {
  const stubs = await openMap(page, {
    model: [
      { call: "queryFeatures", args: { layer: LAYER_ID, description: "Cases", outFields: ["Case_Numbe"], zoom: false, select: "none" } },
      { call: "send_ui", args: { ui: "item = ListItem(leading=Check(), title=$Case_Numbe)\nroot = List(_template($/results/r1/rows, item))", say: "The cases.", place: { key: "cases", title: "Cases" } } },
      { call: "queryFeatures", args: { layer: LAYER_ID, description: "Picked cases", outFields: ["Case_Numbe"], selection: true, zoom: false } },
      {
        call: "send_ui",
        args: {
          ui: "item = ListItem(title=$Case_Numbe)\nroot = Column([Heading(\"Picked cases\", 2), List(_template($/results/r2/rows, item))])",
          say: "What you pick.", place: { key: "picked", title: "Picked", watch: ["selection"] },
        },
      },
    ],
  });
  await page.setViewportSize({ width: 1280, height: 1000 });
  await ask(page, "Which cases are there?");
  const boxes = page.locator('.workspace-panel[data-panel="cases"]').getByRole("checkbox");
  await expect(boxes).toHaveCount(6);
  await ask(page, "Show me what I pick.");
  const picked = page.locator('.workspace-panel[data-panel="picked"]');
  const waiting = picked.locator(".a2ui-no-rows");
  await expect(waiting).toHaveText("Select features of “ChicagoCr”.");
  const shown = picked.getByText(/^HY\d+$/);
  await expect(shown).toHaveCount(0);

  await boxes.nth(0).click();
  await expect(shown).toHaveText(["HY290547"]);
  await expect(waiting).toHaveCount(0);
  await boxes.nth(1).click();
  await expect(shown).toHaveText(["HY290547", "HY288269"]);
  // A click on nothing on the map clears the selection, and the panel follows.
  const view = page.getByTestId("map");
  const box = (await view.boundingBox())!;
  await view.click({ position: { x: box.width * 0.85, y: box.height * 0.3 } });
  await expect(shown).toHaveCount(0);
  await expect(waiting).toBeVisible();
  expect(stubs.modelRequests, "no click is a turn").toHaveLength(4);
});

test("a filter control in the workspace draws the group chosen, or all, without the model, and shows the choice the map has; in the chat it claims no choice", async ({ page }) => {
  const stubs = await openMap(page, {
    model: [
      { call: "queryFeatures", args: { layer: LAYER_ID, description: "Cases per type", outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }], groupByFieldsForStatistics: ["Primary_Ty"] } },
      {
        call: "send_ui",
        args: {
          ui: 'root = Filter(options=$/results/r1/rows, key="Primary_Ty", detail="count", all="All types")',
          say: "Choose a type to draw.",
          place: { key: "types", title: "Case types" },
        },
      },
      { call: "send_ui", args: { ui: 'root = Filter(options=$/results/r1/rows, key="Primary_Ty", detail="count", all="All types")', say: "Or pick here." } },
    ],
    statistics: () => [{ Primary_Ty: "ROBBERY", count: 2 }, { Primary_Ty: "BATTERY", count: 4 }],
  });
  await ask(page, "Let me pick a type.");
  const control = page.locator('.workspace-panel[data-panel="types"]').getByRole("group");
  const option = (name: string) => control.getByRole("button", { name: new RegExp(name) });
  const pressed = () => control.locator('[aria-pressed="true"]');
  await expect(pressed()).toHaveText(["All types"]);

  const before = stubs.queries.length;
  await option("BATTERY").click();
  await expect(pressed()).toHaveText([/BATTERY/]);
  await expect.poll(() => stubs.queries.slice(before).some((params) => params.get("where") === "Primary_Ty = 'BATTERY'")).toBe(true);
  await option("All types").click();
  await expect(pressed()).toHaveText(["All types"]);
  expect(stubs.modelRequests).toHaveLength(2);
  await expect(page.getByText(/Filter on/)).toHaveCount(0);

  // In the chat, which never changes, the same control claims no choice: its options are plain buttons, a click the map's.
  await ask(page, "And in the chat?");
  const inChat = page.locator(".chat-assistant", { hasText: "Or pick here." }).locator(".a2ui-filter");
  await expect(inChat.getByRole("button")).toHaveCount(3);
  await expect(inChat.locator("[aria-pressed]")).toHaveCount(0);
  await inChat.getByRole("button", { name: /ROBBERY/ }).click();
  await expect(pressed()).toHaveText([/ROBBERY/]);
  await expect(inChat.locator("[aria-pressed]")).toHaveCount(0);
  expect(stubs.modelRequests).toHaveLength(3);
});

test("a panel's AttributeInput and Run ask its query again with the value the user picked of those the Host offers, without the model, and say what was set; with Run, a pick alone asks nothing, and with none it asks at once, starting at the query's initial; folded in a launcher, the chat's note opens it; a Draw lets the user draw a shape on the map, which Run asks within, as far from it as the user sets, and an AttributeInput type a text, offered the field's values for it, which Enter or a value picked asks with", async ({ page }) => {
  const CHOOSING_UI = [
    'pick = AttributeInput(name="type", label="Type", none="All types")',
    'go = Run(label="Show cases")',
    "row = Text($Case_Numbe)",
    "root = Column([pick, go, List(_template($/results/r1/rows, row))])",
  ].join("\n");
  const BESIDE_UI = CHOOSING_UI.replace('Run(label="Show cases")', 'Run(label="Show cases", icon="filter")')
    .replace("Column([pick, go,", 'Column([Row([pick, go], align="end"),');
  const stubs = await openMap(page, {
    model: [
      { call: "queryFeatures", args: { layer: LAYER_ID, description: "Cases of the type picked", inputs: { type: { field: "Primary_Ty", operator: "is" } }, outFields: ["Case_Numbe"], zoom: false, select: "none" } },
      { call: "send_ui", args: { ui: CHOOSING_UI, say: "Pick a type, then show its cases.", place: { key: "cases", title: "Cases by type" } } },
      // The same, in a launcher, its Run beside the choice as an icon.
      { call: "send_ui", args: { ui: BESIDE_UI, say: "Pick a type here.", place: { key: "pick", title: "Pick a type", at: { controller: "top-right" } } } },
      {
        call: "queryFeatures",
        args: {
          layer: LAYER_ID, description: "Cases in the area drawn, by the number typed", outFields: ["Case_Numbe"], zoom: false, select: "none",
          inputs: { area: { spatial: { drawn: true, distance: 1, units: "kilometers" } }, number: { field: "Case_Numbe", operator: "contains" } },
        },
      },
      {
        call: "send_ui",
        args: {
          ui: 'area = Draw(name="area", label="Area", none="No area drawn")\nnumber = AttributeInput(name="number", label="Case number", none="Any number")'
            + '\ngo = Run(label="Show cases here")\nrow = Text($Case_Numbe)\nroot = Column([area, number, go, List(_template($/results/r4/rows, row))])',
          say: "Draw an area, then show its cases.", place: { key: "area", title: "Cases in an area" },
        },
      },
      // With no Run: each input asks as it is set; the query's initial starts it.
      {
        call: "queryFeatures",
        args: {
          layer: LAYER_ID, description: "Cases of the type picked, by the number typed", outFields: ["Case_Numbe"], zoom: false, select: "none",
          inputs: {
            type: { field: "Primary_Ty", operator: "is", initial: "ROBBERY" }, number: { field: "Case_Numbe", operator: "startsWith" },
            days: { field: "Date", operator: "isBetween" },
          },
        },
      },
      {
        call: "send_ui",
        args: {
          ui: 'pick = AttributeInput(name="type", label="Type", none="All types")\nnumber = AttributeInput(name="number", label="Case number", none="Any number")'
            + '\ndays = AttributeInput(name="days", label="Dates", none="Any day")'
            + "\nrow = Text($Case_Numbe)\nroot = Column([pick, number, days, List(_template($/results/r9/rows, row))])",
          say: "Pick a type to see its cases.", place: { key: "at-once", title: "Cases as picked" },
        },
      },
    ],
    statistics: (params) => params.get("groupByFieldsForStatistics") === "Case_Numbe"
      ? [{ Case_Numbe: "HY284321", count: 1 }, { Case_Numbe: "HY289014", count: 1 }]
      : [{ Primary_Ty: "ROBBERY", count: 3 }, { Primary_Ty: "BATTERY", count: 2 }],
  });
  await ask(page, "Let me pick a type and see its cases.");
  const panel = page.locator('.workspace-panel[data-panel="cases"]');
  const choice = panel.getByRole("combobox", { name: "Type" });
  await expect(choice).toHaveValue("");
  // The values to pick are the Host's: the field's in the query's scope, each with how many hold it, in order of their words.
  await expect(choice.locator("option")).toHaveText(["All types", "BATTERY (2)", "ROBBERY (3)"]);
  await expect(panel.locator(".workspace-note"), "nothing set, nothing said").toHaveCount(0);
  // What it counted is said under the chat's answer, never under the panel.
  const counted = panel.locator(".answer-conditions");
  await expect(counted).toHaveCount(0);
  await expect(page.locator(".chat-log .answer-conditions")).toHaveText(/^\s*Counted\s*“ChicagoCr”: every feature\s*$/);
  // Asked without the value: every case, inside the layer's own scope.
  expect(sent(stubs, (params) => params.get("outFields") === "FID,Case_Numbe").get("where")).toBe("1=1");

  const before = stubs.queries.length;
  await choice.selectOption({ label: "BATTERY (2)" });
  await expect(choice).toHaveValue("BATTERY");
  expect(stubs.queries.length, "a pick alone asks nothing").toBe(before);
  await panel.getByRole("button", { name: "Show cases" }).click();
  await expect.poll(() => stubs.queries.slice(before).map((params) => params.get("where"))).toContain("Primary_Ty = 'BATTERY'");
  await expect(panel.locator(".workspace-note")).toHaveText("Primary_Ty is “BATTERY”");
  await expect(counted).toHaveCount(0);
  await choice.selectOption({ label: "All types" });
  await panel.getByRole("button", { name: "Show cases" }).click();
  await expect(panel.locator(".workspace-note")).toHaveCount(0);
  expect(stubs.modelRequests, "no press is a turn").toHaveLength(2);

  // In a launcher, folded by hand, the chat's note opens it again, the chat staying where it is beside the workspace.
  await ask(page, "Let me pick one here.");
  const launched = page.getByRole("region", { name: "Pick a type" });
  await expect(launched.getByRole("combobox", { name: "Type" })).toBeVisible();
  // Beside the choice in its row, however narrow the launcher: the choice takes what the icon leaves, the label its name.
  const beside = launched.getByRole("button", { name: "Show cases" });
  await expect(beside).toHaveAttribute("title", "Show cases");
  await expect(beside.locator("svg")).toHaveCount(1);
  const [picked, pressed] = [(await launched.getByRole("combobox", { name: "Type" }).boundingBox())!, (await beside.boundingBox())!];
  expect(pressed.y < picked.y + picked.height && picked.y < pressed.y + pressed.height, "on the choice's line").toBe(true);
  expect(pressed.x, "after it").toBeGreaterThanOrEqual(picked.x + picked.width);
  expect(picked.width, "the choice takes the row").toBeGreaterThan(pressed.width * 4);
  expect(Math.abs(pressed.y + pressed.height - picked.y - picked.height), "level with its box").toBeLessThanOrEqual(1);
  expect(Math.abs(pressed.height - picked.height), "as tall").toBeLessThanOrEqual(2);
  await expect(panel.getByRole("button", { name: "Show cases" }), "with no icon, its words").toHaveText("Show cases");
  await page.getByRole("button", { name: "Fold Pick a type" }).click();
  await expect(launched).toHaveCount(0);
  await page.locator(".chat-assistant", { hasText: "Pick a type here." }).locator(".chat-placed").click();
  await expect(launched.getByRole("combobox", { name: "Type" })).toBeVisible();
  await expect(page.getByRole("complementary", { name: "Conversation" })).toBeVisible();
  await page.getByRole("button", { name: "Fold Pick a type" }).click();

  // A shape drawn by hand: Draw starts it, a drag on the map draws it, and Run asks within it, without the model.
  await ask(page, "Let me draw an area and see the cases in it.");
  const area = page.locator('.workspace-panel[data-panel="area"]');
  await expect(area.getByText("No area drawn")).toBeVisible();
  await expect(area.locator(".workspace-note")).toHaveCount(0);
  expect(sent(stubs, (params) => params.get("outFields") === "FID,Case_Numbe" && !params.has("geometry")).get("where")).toBe("1=1");
  const drawnAsked = () => stubs.queries.filter((params) => params.get("geometryType") === "esriGeometryPolygon");
  await area.getByRole("button", { name: "Draw a rectangle" }).click();
  await expect(area.getByText("Drawing a rectangle on the map…")).toBeVisible();
  const box = (await page.getByTestId("map").boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6, { steps: 10 });
  await page.mouse.up();
  await expect(area.getByText(/^Rectangle about [\d.]+ km across$/)).toBeVisible();
  expect(drawnAsked(), "a shape alone asks nothing").toHaveLength(0);
  await area.getByRole("button", { name: "Show cases here" }).click();
  await expect.poll(() => drawnAsked().length).toBeGreaterThan(0);
  expect([drawnAsked().at(-1)!.get("distance"), drawnAsked().at(-1)!.get("units")]).toEqual(["1", "esriSRUnit_Kilometer"]);
  await expect(area.locator(".workspace-note")).toHaveText(/^Drawn: rectangle about [\d.]+ km across, within 1 kilometers$/);
  // How far from it is the query's to begin with, and the user's to change, in its units.
  const within = area.getByRole("spinbutton", { name: "Within" });
  await expect(within).toHaveValue("1");
  await expect(area.getByText("kilometers of it")).toBeVisible();
  await within.fill("2.5");
  await area.getByRole("button", { name: "Show cases here" }).click();
  await expect.poll(() => drawnAsked().at(-1)!.get("distance")).toBe("2.5");
  expect(drawnAsked().at(-1)!.get("outSR"), "an output spatial reference in degrees").toBe("4326");
  await expect(area.locator(".workspace-note")).toHaveText(/^Drawn: rectangle about [\d.]+ km across, within 2\.5 kilometers$/);
  await area.getByRole("button", { name: "Clear" }).click();
  await expect(area.getByText("No area drawn")).toBeVisible();
  // A text typed: Enter asks with it, matched in its field case aside, the text a quoted value.
  const number = area.getByRole("combobox", { name: "Case number" });
  await expect(number).toHaveAttribute("placeholder", "Any number");
  // As typing pauses, the field's values for it are offered under the box; one picked asks as Enter does.
  const suggestedAsked = () => stubs.queries.filter((params) => params.get("groupByFieldsForStatistics") === "Case_Numbe");
  await number.fill("hy");
  await expect(area.locator("datalist option")).toHaveCount(2);
  expect(await area.locator("datalist option").evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value))).toEqual(["HY284321", "HY289014"]);
  expect(suggestedAsked().at(-1)!.get("where")).toBe("UPPER(Case_Numbe) LIKE '%HY%'");
  await expect(area.locator(".workspace-note"), "suggesting asks nothing the panel shows").toHaveText(/^Drawn: rectangle about [\d.]+ km across, within 2\.5 kilometers$/);
  await number.evaluate((input: HTMLInputElement) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "HY289014");
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertReplacementText" }));
  });
  await expect(area.locator(".workspace-note")).toHaveText("Case_Numbe holds “HY289014”");
  expect(stubs.queries.map((params) => params.get("where"))).toContain("UPPER(Case_Numbe) LIKE '%HY289014%'");
  await number.fill("hy'28");
  await number.press("Enter");
  await expect.poll(() => stubs.queries.map((params) => params.get("where"))).toContain("UPPER(Case_Numbe) LIKE '%HY''28%'");
  await expect(area.locator(".workspace-note")).toHaveText("Case_Numbe holds “hy'28”");
  await expect(number).toHaveValue("hy'28");
  expect(stubs.modelRequests, "neither drawing, typing nor a press is a turn").toHaveLength(5);

  // With no Run, each input asks as it is set: a value picked at once, a text as the user leaves it. The query's initial starts it.
  await ask(page, "Let me pick a type and see its cases at once.");
  const atOnce = page.locator('.workspace-panel[data-panel="at-once"]');
  const startsAt = atOnce.getByRole("combobox", { name: "Type" });
  await expect(startsAt).toHaveValue("ROBBERY");
  await expect(atOnce.locator(".workspace-note")).toHaveText("Primary_Ty is “ROBBERY”");
  expect(stubs.queries.map((params) => params.get("where"))).toContain("Primary_Ty = 'ROBBERY'");
  await startsAt.selectOption({ label: "BATTERY (2)" });
  await expect(atOnce.locator(".workspace-note")).toHaveText("Primary_Ty is “BATTERY”");
  const startingWith = atOnce.getByRole("combobox", { name: "Case number" });
  await startingWith.fill("hy");
  await startsAt.focus();
  await expect(atOnce.locator(".workspace-note")).toHaveText("Primary_Ty is “BATTERY”; Case_Numbe starts with “hy”");
  expect(stubs.queries.map((params) => params.get("where"))).toContain("(Primary_Ty = 'BATTERY') AND (UPPER(Case_Numbe) LIKE 'HY%')");
  // Days from and to, picked as days: one alone asks nothing; both ask, the moments bounding them, in the Host's words.
  const days = atOnce.getByRole("group", { name: "Dates" });
  const beforeDays = stubs.queries.length;
  await days.getByLabel("From").fill("2015-01-01");
  await days.getByLabel("From").blur();
  expect(stubs.queries.length, "one bound alone asks nothing").toBe(beforeDays);
  await days.getByLabel("To").fill("2015-01-31");
  await expect(atOnce.locator(".workspace-note")).toHaveText("Primary_Ty is “BATTERY”; Case_Numbe starts with “hy”; Date is between 2015-01-01 and 2015-01-31");
  expect(stubs.queries.map((params) => params.get("where")))
    .toContain("((Primary_Ty = 'BATTERY') AND (UPPER(Case_Numbe) LIKE 'HY%')) AND (Date >= TIMESTAMP '2015-01-01 00:00:00' AND Date < TIMESTAMP '2015-02-01 00:00:00')");
  expect(stubs.modelRequests, "nor is a value picked or left").toHaveLength(7);
});

test("a layer list the model composes, each layer's legend under it as the map draws it, shows and hides layers without the model, and follows whoever does: a tool, an answer's button; the next turn is told; Home brings the map back to where it opened, without the model", async ({ page }) => {
  const HIDE = { call: "send_ui", args: { ui: `root = Button(Text("Hide the cases"), action=Event("setLayerVisibility", {layers: ["${LAYER_ID}"], visible: false}))`, say: "It is shown." } } as const;
  const LIST = {
    call: "send_ui",
    args: {
      ui: "entry = Row([Swatch($symbol), Text($label)])\nitem = Column([ListItem(leading=Check(), title=$title), List(_template($legend, entry))])"
        + "\nroot = List(_template($/layers/rows, item))",
      say: "The layers.", place: { key: "layers", title: "Layers" },
    },
  } as const;
  const stubs = await openMap(page, { model: [
    LIST,
    { call: "setLayerVisibility", args: { layers: [LAYER_ID], visible: false } }, { say: "It is hidden." },
    { call: "setLayerVisibility", args: { layers: [LAYER_ID], visible: true } }, HIDE,
    { say: "Hidden again." },
    { say: "Back home." },
  ] });
  // The map draws only its zoom and Home: its corners are the workspace's.
  await expect(page.locator(".esri-ui arcgis-home")).toHaveCount(1);
  await expect(page.locator("arcgis-expand, arcgis-legend, arcgis-layer-list")).toHaveCount(0);
  await expect(page.getByText("Powered by Esri")).toBeVisible();

  await ask(page, "List the layers.");
  const list = page.locator('.workspace-panel[data-panel="layers"]');
  await expect(list).toContainText("ChicagoCr");
  const box = list.getByRole("checkbox");
  await expect(box).toBeChecked();
  // Its legend: the layer's one symbol, drawn by the map as an image.
  const swatch = list.locator("img.a2ui-swatch");
  await expect(swatch).toHaveCount(1);
  expect(await swatch.getAttribute("src")).toMatch(/^data:image\/svg\+xml;charset=utf-8,%3Csvg/);
  expect(await swatch.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  await ask(page, "Hide the cases.");
  await expect(page.getByText("It is hidden.")).toBeVisible();
  await expect(box).not.toBeChecked();
  await ask(page, "Show them.");
  await expect(page.getByText("It is shown.")).toBeVisible();
  await expect(box).toBeChecked();
  expect(stubs.modelRequests.some((request) => request.body.input.some((item) => item["type"] === "function_call_output" && String(item["output"]).includes('Shown: "ChicagoCr".')))).toBe(true);
  const requests = stubs.modelRequests.length;
  await page.getByRole("button", { name: "Hide the cases" }).click();
  await expect(page.locator(".chat-note", { hasText: 'Hidden: "ChicagoCr".' })).toBeVisible();
  await expect(box).not.toBeChecked();
  // The list's own box shows and hides the layer, as the button does.
  await box.click();
  await expect(box).toBeChecked();
  await box.click();
  await expect(box).not.toBeChecked();
  expect(stubs.modelRequests).toHaveLength(requests);

  await ask(page, "And now?");
  await expect(page.getByText("Hidden again.")).toBeVisible();
  const told = JSON.stringify(stubs.modelRequests.at(-1)!.body.input);
  expect(told).toContain("Hidden, so nothing of them is drawn");

  const viewOf = (input: unknown) => /Map view: extent \[[^\]]+\]/.exec(JSON.stringify(input))?.[0];
  // What the web map opens on, and what of it is seen: the layer list has narrowed the map, which kept its scale.
  const widths = () => page.evaluate(() => {
    const { view } = document.querySelector("arcgis-home") as unknown as { view: { extent: { width: number }; map: { initialViewProperties: { viewpoint: { targetGeometry: { width: number } } } } } };
    return [view.map.initialViewProperties.viewpoint.targetGeometry.width, view.extent.width] as const;
  });
  const [whole, seen] = await widths();
  expect(seen, "cropped").toBeLessThan(whole * .95);
  const cropped = viewOf(stubs.modelRequests.at(-1)!.body.input);
  expect(cropped).toBeTruthy();
  await page.locator(".esri-ui").getByRole("button", { name: "Zoom in" }).click();
  await expect.poll(async () => page.evaluate(() => document.querySelector(".esri-view")?.getAttribute("aria-busy") ?? "")).not.toBe("true");
  await page.locator("arcgis-home").getByRole("button").click();
  await expect.poll(async () => Math.round((await widths())[1] / whole * 100), "Home shows all of it, in the room there is").toBe(100);
  const before = stubs.modelRequests.length;
  await ask(page, "Where is the map?");
  await expect(page.getByText("Back home.")).toBeVisible();
  expect(before, "Home asks no model").toBe(requests + 1);
  expect(viewOf(stubs.modelRequests.at(-1)!.body.input)).not.toBe(cropped);
});

test("a named place is found with one unstored geocode, and features near it are queried by a point and a distance", async ({ page }) => {
  const stubs = await openMap(page, {
    model: [
      { call: "findPlace", args: { text: "Union Station" } },
      { call: "queryFeatures", args: { layer: LAYER_ID, description: "Cases near Union Station", spatial: { place: "p1", distance: 2, units: "kilometers" }, select: "none", zoom: false } },
      { call: "zoomTo", args: { place: "p1" } },
      { say: "Shown." },
    ],
  });
  await ask(page, "Cases within 2 km of Union Station?");
  await expect(page.getByText("Shown.")).toBeVisible();

  expect(stubs.modelRequests[0]!.body.tools?.some((tool) => tool.name === "findPlace")).toBe(true);
  expect(stubs.geocodes).toHaveLength(1);
  const geocode = stubs.geocodes[0]!;
  expect([geocode.get("SingleLine"), geocode.get("forStorage"), geocode.get("maxLocations")]).toEqual(["Union Station", "false", "3"]);
  expect(toolOutputs(stubs.modelRequests[1]!)[0]).toMatch(/^Place p1 — Union Station \(POI, score 100, about [\d.]+ km across\)\./);

  const near = sent(stubs, (params) => params.get("geometryType") === "esriGeometryPoint");
  expect([near.get("distance"), near.get("units")]).toEqual(["2", "esriSRUnit_Kilometer"]);
  // Named on every query by distance, rows and counts alike, or a layer stored in feet measures it 3.28 times too far.
  const byDistance = stubs.queries.filter((params) => params.has("distance"));
  expect(byDistance.map((params) => params.get("outSR")), "an output spatial reference in degrees").toEqual(byDistance.map(() => "4326"));
  expect(toolOutputs(stubs.modelRequests[3]!).at(-1)).toBe("Moved the view to Union Station (place p1) and marked it.");
  expect(stubs.aborted, "no batch geocode, nothing else unanswered").toEqual([]);
});

test("the home page and New chat each start a workspace on a map with no model call, offering questions made from it; while it is answered, every way out of the workspace asks first, and refused, all of it stays; not started, or once it is saved, none does", async ({ page }) => {
  const symbol = { type: "esriSMS", style: "esriSMSCircle", color: [200, 30, 30, 255], size: 6 };
  const stubs = await stub(page, {
    model: [{ say: "Theft is the most common." }], modelDelayMs: 8_000,
    layer: (layer) => ({ ...layer, drawingInfo: { renderer: { type: "uniqueValue", field1: "Primary_Ty", defaultSymbol: symbol, uniqueValueInfos: [{ value: "THEFT", label: "Theft", symbol }] } } }),
  });
  await seedCredential(page);
  // Each question asked, refused.
  const asked: string[] = [];
  page.on("dialog", (dialog) => { asked.push(dialog.type()); void dialog.dismiss(); });
  const nav = page.getByRole("navigation", { name: "Main" });
  const composer = page.getByRole("textbox", { name: "Ask about this map" });
  const home = page.getByRole("heading", { name: "Ask your map anything" });
  const picker = page.getByRole("dialog", { name: "New chat: choose a web map" });
  const here = /\/chat\?webmap=[0-9a-f]{32}$/;

  await page.goto("/chat");
  await expect(page, "no map, no workspace").toHaveURL(/:\d+\/$/);
  await expect(page.getByRole("heading", { name: "Recent chats" }), "none is saved").toHaveCount(0);
  await expect(page.locator(".map-card")).toHaveCount(2);
  await page.getByRole("button", { name: "Browse all maps" }).click();
  await expect(picker.locator(".map-card")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await page.locator(".map-card").first().click();
  await expect(page).toHaveURL(here);
  await expect(composer).toBeEnabled();
  // It offers questions made from its map, the first of the field its layer is drawn by.
  const examples = page.locator('[data-surface="turn-0"]').getByRole("button", { name: /“ChicagoCr”/ });
  await expect(examples).toHaveText(["Count “ChicagoCr” features by “Primary_Ty”.", "Show “ChicagoCr” over time by “Date”.", "Give me an overview of “ChicagoCr”."]);
  expect(stubs.modelRequests).toHaveLength(0);
  // Its navigation is beside it: the app starts where that ends.
  const [navBox, body] = [(await nav.boundingBox())!, (await page.locator(".map-app-body").boundingBox())!];
  expect([navBox.width, body.x]).toEqual([48, 48]);

  // Not started: left without a word, back again, and to another map from its title.
  await nav.getByRole("link", { name: "Home" }).click();
  await expect(home).toBeVisible();
  await page.goBack();
  await expect(composer).toBeEnabled();
  await page.getByRole("button", { name: /^Map: / }).click();
  await page.getByRole("dialog").getByLabel("Web map item id").fill(OTHER_ITEM_ID);
  await page.getByRole("dialog").getByRole("button", { name: "Open" }).click();
  await expect(page).toHaveURL(new RegExp(`webmap=${OTHER_ITEM_ID}$`));
  await expect(page.getByRole("button", { name: "Map: ChicagoCr without arrests" })).toBeVisible();
  await expect(composer).toBeEnabled();
  expect(asked).toEqual([]);

  // One of its questions pressed is asked, its answer still on its way, and none is offered after.
  await examples.filter({ hasText: "overview" }).click();
  await expect(page.locator(".chat-user")).toContainText("Give me an overview of “ChicagoCr”.");
  await expect(examples).toHaveCount(0);
  await nav.getByRole("link", { name: "Home" }).click();
  expect(asked).toEqual(["confirm"]);

  // Back, another map, signing out and a reload ask too, and refused leave the page and its address as they were.
  const stays = async (count: number, last: string) => {
    await expect.poll(() => asked.length).toBe(count);
    expect(asked.at(-1)).toBe(last);
    await expect(page).toHaveURL(new RegExp(`webmap=${OTHER_ITEM_ID}$`));
    await expect(page.getByTestId("chat-pending")).toBeVisible();
  };
  await page.evaluate(() => history.back());
  await stays(2, "confirm");
  await nav.getByRole("button", { name: "New chat" }).click();
  await picker.locator(".map-card").first().click();
  await stays(3, "confirm");
  await page.getByRole("button", { name: "Account: stub_user" }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await stays(4, "confirm");
  await page.evaluate(() => location.reload());
  await stays(5, "beforeunload");

  // Answered, it is saved under an address of its own, and nothing asks: Back goes where it was going.
  await expect(page.getByText("Theft is the most common.")).toBeVisible();
  await expect(saidOf(page)).toHaveText("Saved");
  await expect(page).toHaveURL(/\/chat\?id=\w+$/);
  await page.evaluate(() => history.back());
  await expect(page).toHaveURL(new RegExp(`webmap=${ITEM_ID}$`));
  await expect(composer).toBeEnabled();
  await expect(page.locator(".chat-user")).toHaveCount(0);
  await nav.getByRole("link", { name: "Apps" }).click();
  await expect(page.getByText("No apps are saved in this browser yet.", { exact: false })).toBeVisible();
  await nav.getByRole("link", { name: "Home" }).click();
  await expect(page.getByRole("region", { name: "Recent chats" }).locator(".map-card")).toHaveCount(1);
  expect(asked).toHaveLength(5);
  expect(stubs.modelRequests).toHaveLength(1);
});

test("a workspace is saved as its first question is answered, under an address of its own, its conversation staying, and as its user's hand changes it; reloaded, its map, panel, input and layout are set out again from the service with no model; it is listed, renamed, and gone once deleted", async ({ page }) => {
  const stubs = await openMap(page, {
    model: [
      { call: "findPlace", args: { text: "the station" } },
      { call: "setLayerFilter", args: { layer: LAYER_ID, where: "Year = 2015", spatial: { place: "p1", distance: 40, units: "kilometers" }, description: "2015, near the station" } },
      { call: "queryFeatures", args: { layer: LAYER_ID, description: "Cases of the type picked", inputs: { type: { field: "Primary_Ty", operator: "is" }, area: { spatial: { drawn: true } } }, ignoreFilter: true, outFields: ["Case_Numbe"], zoom: false, select: "none" } },
      { call: "send_ui", args: {
        ui: 'pick = AttributeInput(name="type", label="Type", none="All types")\narea = Draw(name="area", label="Area", none="No area drawn")\ngo = Run(label="Show cases")\nrow = Text($Case_Numbe)'
          + '\nall = Button(Text("Zoom to all"), action=Event("zoomTo", {result: "r1"}))\nroot = Column([pick, area, go, all, List(_template($/results/r1/rows, row))])',
        say: "Pick a type.", place: { key: "cases", title: "Cases by type", at: { side: "left", of: "map", share: 30 } },
      } },
    ],
    statistics: () => [{ Primary_Ty: "ROBBERY", count: 3 }, { Primary_Ty: "BATTERY", count: 2 }],
  });
  const dialogs: string[] = [];
  page.on("dialog", (dialog) => { dialogs.push(dialog.message()); void dialog.accept(); });
  const said = saidOf(page);
  const panel = page.locator('.workspace-panel[data-panel="cases"]');
  const held = page.locator(".map-held");
  await ask(page, "Let me pick a type.");
  await expect(panel.getByText("HY290547")).toBeVisible();
  await expect(said).toHaveText("Saved");
  await expect(page).toHaveURL(/\/chat\?id=\w+$/);
  await expect(page.locator(".chat-user"), "the page is the same").toHaveText("Let me pick a type.");
  await expect(page.locator(".workspace-title"), "its first question").toHaveText("Let me pick a type.");
  const address = page.url();

  // A type picked and an area drawn, asked at Run; then another type picked, and not run.
  await panel.getByRole("combobox", { name: "Type" }).selectOption("BATTERY");
  const map = page.locator(".map-app-map");
  await panel.getByRole("button", { name: /rectangle/i }).click();
  await expect(panel.getByText("Drawing a rectangle on the map…")).toBeVisible();
  const box = (await map.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6, { steps: 10 });
  await page.mouse.up();
  await expect(panel.getByText(/^Rectangle about/)).toBeVisible();
  await panel.getByRole("button", { name: "Show cases" }).click();
  const note = panel.locator(".workspace-note");
  await expect(note).toHaveText(/^Primary_Ty is “BATTERY”; Drawn: rectangle about/);
  const noted = await note.textContent();
  await panel.getByRole("combobox", { name: "Type" }).selectOption("ROBBERY");
  // Put below the map by hand.
  await page.locator(".dv-tab", { hasText: "Cases by type" }).dragTo(map, { targetPosition: { x: box.width / 2, y: box.height - 8 } });
  await expect.poll(async () => (await panel.boundingBox())!.y).toBeGreaterThan(box.y + box.height / 2);

  await expect(said).toHaveText("Saved, except inputs not run");
  await page.locator(".workspace-title").click();
  await page.getByRole("dialog", { name: "Rename the chat" }).getByLabel("Title").fill("By the station");
  await page.getByRole("dialog").getByRole("button", { name: "Rename" }).click();
  await expect(page.locator(".workspace-title")).toHaveText("By the station");
  // What is kept: nothing a panel showed and no credential; a place as it was found.
  await expect.poll(async () => JSON.stringify(await recordsOf(page))).toContain("BATTERY");
  await page.waitForTimeout(1_200);
  await expect(said).toHaveText("Saved, except inputs not run");
  const kept = JSON.stringify(await recordsOf(page));
  for (const absent of [STUB_TOKEN, "HY290547"]) expect(kept).not.toContain(absent);
  expect(kept).toContain("Union Station");

  // Reloaded: all of it is set out again.
  const [models, asked, filter, height] = [stubs.modelRequests.length, stubs.queries.length, await held.textContent(), (await panel.boundingBox())!.height];
  await page.reload();
  await expect(panel.getByText("HY290547")).toBeVisible();
  await expect(note).toHaveText(noted!);
  await expect(panel.getByRole("combobox", { name: "Type" })).toHaveValue("BATTERY");
  await expect(panel.getByText(/^Rectangle about/)).toBeVisible();
  await expect(held).toHaveText(filter!);
  await expect(page.locator(".workspace-title")).toHaveText("By the station");
  await expect(page.locator(".chat-user")).toHaveText("Let me pick a type.");
  await expect(said).toHaveText("Saved");
  expect(Math.abs((await panel.boundingBox())!.height - height)).toBeLessThan(12);
  expect((await panel.boundingBox())!.y).toBeGreaterThan((await map.boundingBox())!.y + 100);
  const again = stubs.queries.slice(asked);
  expect(again.filter((params) => params.get("outFields") === "FID,Case_Numbe").map((params) => [params.get("where"), params.get("geometryType")]))
    .toEqual([["Primary_Ty = 'BATTERY'", "esriGeometryPolygon"]]);
  expect(stubs.modelRequests).toHaveLength(models);
  expect(stubs.geocodes, "never looked up again").toHaveLength(1);
  await expect(page.locator(".workspace-lost")).toHaveCount(0);
  // Renamed from its title, at once, and nothing else of it is written.
  await page.locator(".workspace-title").click();
  await page.getByRole("dialog", { name: "Rename the chat" }).getByLabel("Title").fill("Near the station");
  await page.getByRole("dialog").getByRole("button", { name: "Rename" }).click();
  await expect(page.locator(".workspace-title")).toHaveText("Near the station");
  // Its button is on what the panel shows now.
  const zooms = stubs.queries.length;
  await panel.getByRole("button", { name: "Zoom to all" }).click();
  await expect.poll(() => stubs.queries.slice(zooms).some((params) => params.get("where") === "Primary_Ty = 'BATTERY'" && params.get("returnExtentOnly") === "true")).toBe(true);

  // On a narrow page the title gives way, and what is done stays whole beside the account.
  const wide = page.viewportSize()!;
  await page.setViewportSize({ width: 600, height: wide.height });
  const [saveAs, account] = [(await page.getByRole("button", { name: "Share as app" }).boundingBox())!, (await page.getByRole("button", { name: "Account: stub_user" }).boundingBox())!];
  const chip = (await page.locator(".map-chip").boundingBox())!;
  expect(saveAs.x + saveAs.width).toBeLessThan(account.x);
  expect(chip.x + chip.width).toBeLessThan(saveAs.x);
  expect(account.x + account.width).toBeLessThanOrEqual(600);
  await page.setViewportSize(wide);
  await expect(page).toHaveURL(address);
  // Changed and left at once: leaving waits until it is written, and asks nothing; it keeps its new name.
  await held.getByRole("button", { name: /^Clear the filter/ }).click();
  await expect(held).toHaveCount(0);
  const nav = page.getByRole("navigation", { name: "Main" });
  await nav.getByRole("link", { name: "Chats" }).click();
  const listed = page.locator(".workspace-cards > li");
  await expect(listed).toHaveCount(1);
  expect(dialogs, "nothing lost, nothing asked").toEqual([]);
  await expect(listed.getByText("ChicagoCr", { exact: true }), "which map it is on").toBeVisible();
  await expect(listed.locator("img.map-card-thumbnail")).toHaveAttribute("src", /^blob:/);
  await listed.getByRole("button", { name: "Rename" }).click();
  await page.getByRole("dialog").getByLabel("Title").fill("Batteries");
  await page.getByRole("dialog").getByRole("button", { name: "Rename" }).click();
  // The home page has it too, and opens it.
  await nav.getByRole("link", { name: "Home" }).click();
  await page.getByRole("region", { name: "Recent chats" }).getByRole("link", { name: "Batteries" }).click();
  await expect(panel.getByText("HY290547")).toBeVisible();
  await expect(held).toHaveCount(0);

  await nav.getByRole("link", { name: "Chats" }).click();
  await listed.getByRole("button", { name: "Delete" }).click();
  await expect(listed).toHaveCount(0);
  await page.goto(address.replace("http://127.0.0.1:5186", ""));
  await expect(page.getByRole("heading", { name: "No such chat" })).toBeVisible();
  expect(stubs.modelRequests).toHaveLength(models);
});

test("a conversation saved is there again after a reload: its answers as they were with their own data and pictures, no model asked and nothing asked for them, above a divider, a panel beside them with the data of now; an answer's button and the panel a note opens work, the next question goes on from it; a browser with no room keeps what was saved, says so, and is tried again", async ({ page }) => {
  let count = 41234;
  const stubs = await openMap(page, {
    privateLayers: true,
    attachments: { 2: [{ id: 10, name: "a.png", contentType: "image/png" }] },
    statistics: () => [{ Primary_Ty: "ROBBERY", count }],
    model: [
      { call: "queryFeatures", args: { layer: LAYER_ID, description: "Cases in 2015", where: "Year = 2015", outFields: ["Case_Numbe"], zoom: false, select: "none" } },
      { call: "send_ui", args: { ui: `item = Row([Picture(attachment=true, size="small", description=$Case_Numbe), Text($Case_Numbe), IconButton("locate", formatString("Locate \${Case_Numbe}"), Event("zoomTo", {layer: "${LAYER_ID}", objectId: $objectId}))])\nroot = List(_template($/results/r1/rows, item))`, say: "Here are the cases." } },
      ...["types", "closed"].flatMap((key, index) => [
        { call: "queryFeatures", args: { layer: LAYER_ID, description: `Cases per type, ${key}`, groupByFieldsForStatistics: ["Primary_Ty"], outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }] } },
        { call: "send_ui", args: { ui: `row = Text(formatString("\${Primary_Ty}: \${count}"))\nroot = List(_template($/results/r${index + 2}/rows, row))`, say: "Per type.", place: { key, title: `Types ${key}`, at: { side: "left", of: "map", share: 30 } } } },
      ]),
      { say: "They are robberies." },
    ],
  });
  const answer = page.locator('[data-surface="turn-1"]');
  const panel = (key: string) => page.locator(`.workspace-panel[data-panel="${key}"]`);
  const said = saidOf(page);
  const divider = page.getByRole("separator").filter({ hasText: "Saved" });
  for (const [index, text] of ["Show the cases", "Per type", "Again"].entries()) {
    await ask(page, text);
    await expect(page.locator(".chat-user")).toHaveCount(index + 1);
    await expect(page.getByTestId("chat-pending")).toBeHidden();
  }
  await expect(answer.locator(".a2ui-picture img")).toHaveCount(1);
  await expect(panel("types")).toContainText("ROBBERY: 41,234");
  await panel("closed").getByRole("button", { name: /close/i }).or(page.locator(".dv-tab", { hasText: "Types closed" }).getByRole("button")).first().click();
  await expect(panel("closed")).toHaveCount(0);
  await expect(page.locator("time"), "an answer just given says no time").toHaveCount(0);
  const words = () => page.getByTestId("chat-log").locator(".chat-user, .chat-assistant").allInnerTexts();
  const before = await words();
  await page.waitForTimeout(1_200);
  await expect(said).toHaveText("Saved");
  const record = async () => JSON.stringify(await recordsOf(page));
  const kept = await record();
  expect(kept).toContain("HY290547");
  for (const absent of [STUB_TOKEN, "41234", "blob:"]) expect(kept).not.toContain(absent);

  count = 51234;
  const [models, asked] = [stubs.modelRequests.length, stubs.queries.length];
  await page.reload();
  await expect(said).toHaveText("Saved");
  await expect(panel("types")).toContainText("ROBBERY: 51,234");
  await expect(panel("closed")).toHaveCount(0);
  await expect(divider).toHaveText(/^Saved [A-Z][a-z]{2} \d+, \d+:\d\d\s[AP]M\. Earlier answers keep their original data; panels show current data\.$/);
  await expect(page.locator("time")).toHaveCount(3);
  await expect(answer.locator(".a2ui-picture img"), "its picture is fetched again").toHaveCount(1);
  expect((await words()).map((text) => text.replace(/\n[A-Z][a-z]{2} \d+, \d+:\d\d\s[AP]M$/, "").trim())).toEqual(before.map((text) => text.trim()));
  await expect(page.locator(".chat-log").getByRole("alert")).toHaveCount(0);
  const again = stubs.queries.slice(asked).filter((params) => params.get("returnGeometry") === "false" || params.has("outStatistics"));
  expect(again.filter((params) => params.has("outStatistics")), "the open panel alone").toHaveLength(1);
  expect(again.filter((params) => params.get("where") === "Year = 2015"), "nothing for an answer").toEqual([]);
  expect([stubs.modelRequests.length, stubs.geocodes.length]).toEqual([models, 0]);

  expect(await record(), "opened, nothing is written").toBe(kept);

  // Its buttons act, the closed panel's note opens it, and the next question knows what was said.
  const pressed = stubs.queries.length;
  await answer.getByRole("button", { name: "Locate HY288269" }).click();
  await expect.poll(() => stubs.queries.slice(pressed).some((params) => params.get("objectIds") === "2")).toBe(true);
  await page.getByRole("button", { name: "Placed beside the map: Types closed" }).click();
  await expect(panel("closed")).toContainText("ROBBERY: 51,234");
  await ask(page, "What are these?");
  await expect(page.getByText("They are robberies.")).toBeVisible();
  const told = JSON.stringify(stubs.modelRequests.at(-1)!.body.input);
  for (const each of ["Here are the cases.", "ran before this conversation was opened again", "Cases per type, closed"]) expect(told).toContain(each);
  await expect(said).toHaveText("Saved");

  // No room left: not saved, and said, leaving asks, and what was saved is as it was; tried again, it is.
  const last = await record();
  await page.evaluate(() => {
    const { put } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.put = () => { throw new DOMException("full", "QuotaExceededError"); };
    Object.assign(window, { room: () => { IDBObjectStore.prototype.put = put; } });
  });
  await answer.getByRole("button", { name: "Locate HY288269" }).click();
  await panel("closed").getByRole("button", { name: /close/i }).or(page.locator(".dv-tab", { hasText: "Types closed" }).getByRole("button")).first().click();
  await expect(said).toHaveText("Not saved: this browser has no room for it. What was saved before is unchanged.");
  expect(await record()).toBe(last);
  const dialogs: string[] = [];
  page.once("dialog", (dialog) => { dialogs.push(dialog.message()); void dialog.dismiss(); });
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Home" }).click();
  expect(dialogs).toEqual(["Leave now? What changed since it was last saved will be lost."]);
  await page.evaluate(() => (window as unknown as { room(): void }).room());
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(said).toHaveText("Saved");
  await page.reload();
  await expect(divider).toHaveCount(1);
  await expect(page.locator(".chat-user")).toHaveCount(4);
});

/** A saved workspace of a long answer with a chart, a row of buttons and a picture, a panel, and words, on a page whose map waits or fails as told. */
async function savedWithChart(page: Page) {
  let count = 41234;
  const stubs = await openMap(page, {
    attachments: { 2: [{ id: 10, name: "a.png", contentType: "image/png" }] },
    statistics: () => [{ Primary_Ty: "ROBBERY", count }, { Primary_Ty: "BATTERY", count: 20000 }],
    model: [
      { call: "queryFeatures", args: { layer: LAYER_ID, description: "Cases", outFields: ["Case_Numbe"], zoom: false, select: "none" } },
      { call: "queryFeatures", args: { layer: LAYER_ID, description: "Cases per type", groupByFieldsForStatistics: ["Primary_Ty"], outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }] } },
      { call: "send_ui", args: {
        ui: 'chart = VegaChart(spec={mark: "bar", data: {values: $/results/r2/rows}, encoding: {y: {field: "Primary_Ty", type: "nominal"}, x: {field: "count", type: "quantitative"}}})'
          + `\nitem = Row([Picture(attachment=true, size="small", description=$Case_Numbe), Text($Case_Numbe), IconButton("locate", formatString("Locate \${Case_Numbe}"), Event("zoomTo", {layer: "${LAYER_ID}", objectId: $objectId}))])`
          + '\nmore = Button(Text("Tell me more"), action=Event("ask", {text: "Tell me more"}))\nsite = Link("The city\'s site", "https://example.com/")'
          + "\nfirst = List(_template($/results/r1/rows, item))\nagain = List(_template($/results/r1/rows, item))\nroot = Column([chart, more, site, first, again])",
        say: "The cases, by type and one by one.",
      } },
      { call: "queryFeatures", args: { layer: LAYER_ID, description: "Types now", groupByFieldsForStatistics: ["Primary_Ty"], outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }] } },
      { call: "send_ui", args: { ui: 'row = Text(formatString("${Primary_Ty}: ${count}"))\nroot = List(_template($/results/r3/rows, row))', say: "Per type.", place: { key: "types", title: "Types", at: { side: "left", of: "map", share: 30 } } } },
      ...["One.", "Two.", "Three.", "Four.", "Five."].map((say) => ({ say: `${say} ${"There is more to say of them. ".repeat(12)}` })),
      { say: "They go on." },
    ],
  }, "chart");
  for (const text of ["Show the cases", "Per type", "First?", "Second?", "Third?", "Fourth?", "Fifth?"]) {
    await ask(page, text);
    await expect(page.locator(".chat-user", { hasText: text })).toBeVisible();
    await expect(page.getByTestId("chat-pending")).toBeHidden();
  }
  await page.waitForTimeout(1_200);
  await expect(saidOf(page)).toHaveText("Saved");
  count = 51234;

  /** What the map's request does next: goes on, or waits until it is let go, or fails. */
  let next: "goes" | "waits" | "fails" = "goes";
  let release = () => {};
  await page.route(`${PORTAL}/sharing/rest/content/items/${ITEM_ID}/data*`, async (route) => {
    if (next === "fails") return route.fulfill({ status: 500, headers: { "access-control-allow-origin": "http://127.0.0.1:5186", "access-control-allow-credentials": "true" }, body: "" });
    if (next === "waits") await new Promise<void>((resolve) => { release = resolve; });
    return route.fallback().catch(() => undefined);
  });
  return { stubs, map: { does: (what: typeof next) => { next = what; }, letGo: () => release() } };
}

test("a workspace opened again shows its conversation before its map, to read alone: nothing pressed or asked is done, then or later, and it stays as it is read, its chart, what was unfolded and where it was scrolled, once the map is there and all of it is in use", async ({ page }) => {
  const { stubs, map } = await savedWithChart(page);
  const log = page.getByTestId("chat-log");
  const answer = page.locator('[data-surface="turn-1"]');
  const divider = page.getByRole("separator").filter({ hasText: "Saved" });
  const composer = page.getByRole("textbox", { name: "Ask about this map" });
  const placed = page.getByRole("button", { name: "Placed beside the map: Types" });
  const said = saidOf(page);
  const quotes = page.getByRole("button", { name: "Quote this answer" });
  const locate = answer.locator('.a2ui-icon-button[aria-label="Locate HY288269"]').first();
  const more = answer.locator("a2ui-basic-button button");
  const fromEnd = () => log.evaluate((element) => Math.abs(element.scrollHeight - element.clientHeight - element.scrollTop));

  map.does("waits");
  await page.reload();
  await expect(answer.locator("svg.marks")).toBeAttached();
  await expect(page.locator(".map-app-status")).toHaveText("Loading the map…");
  await expect(divider).toBeInViewport();
  await expect.poll(fromEnd, "read from its end").toBeLessThan(2);
  await expect(page.locator(".chat-user")).toHaveCount(7);
  await expect(composer).toBeDisabled();
  await expect(composer).toHaveAttribute("placeholder", "You can ask once the map is ready.");
  await expect(page.getByTestId("chat-pending")).toHaveCount(0);
  await expect(placed).toBeDisabled();
  for (const quote of await quotes.all()) await expect(quote).toBeDisabled();
  await expect(page.getByRole("button", { name: "Share as app" }), "not while it opens").toHaveCount(0);
  await expect(said).toHaveText("");
  await expect(locate).toHaveAttribute("inert");
  await expect(more).toHaveAttribute("inert");
  await expect(answer.locator(".a2ui-picture img")).toHaveCount(0);
  await expect(answer.getByRole("link", { name: "The city's site" })).toHaveAttribute("href", "https://example.com/");

  // Unfolded and read in its middle; what is pressed all the same is not done.
  await answer.getByRole("button", { name: "Show all" }).click();
  await more.evaluate((button: HTMLElement) => button.click());
  await locate.evaluate((button: HTMLElement) => button.click());
  const [asked, models] = [stubs.queries.length, stubs.modelRequests.length];
  const reading = page.locator(".chat-user", { hasText: "First?" });
  await log.evaluate((element) => { element.scrollTop = 300; });
  await page.evaluate(() => {
    const chart = document.querySelector('[data-surface="turn-1"] svg.marks')!;
    const seen = window as unknown as { chart: Element; mutated: number; tops: number[] };
    Object.assign(seen, { chart, mutated: 0, tops: [] });
    new MutationObserver((changes) => { seen.mutated += changes.length; }).observe(chart, { childList: true, subtree: true });
    // Where it is read, in every frame until it is all there.
    const entry = document.querySelector('[data-surface="turn-1"]')!;
    // Read as the frame is painted: after the page's own observers, as one made later is told later.
    const frame = () => {
      const painted = new ResizeObserver(() => { painted.disconnect(); seen.tops.push(entry.getBoundingClientRect().top); });
      painted.observe(entry);
      requestAnimationFrame(frame);
    };
    frame();
  });
  const top = (await reading.boundingBox())!.y;
  expect(await fromEnd()).toBeGreaterThan(100);

  map.letGo();
  await expect(said).toHaveText("Saved");
  await expect(page.locator('.workspace-panel[data-panel="types"]')).toContainText("ROBBERY: 51,234");
  await expect(log.locator(":scope > li").first(), "what the map holds, above it").toContainText("This map has");
  await expect(answer.locator(".a2ui-picture img")).toHaveCount(2);
  expect(Math.abs((await reading.boundingBox())!.y - top)).toBeLessThan(2);
  const seen = await page.evaluate(() => {
    const { chart, mutated, tops } = window as unknown as { chart: Element; mutated: number; tops: number[] };
    return { same: chart === document.querySelector('[data-surface="turn-1"] svg.marks'), mutated, frames: tops.length, moved: Math.max(...tops) - Math.min(...tops) };
  });
  expect(seen.frames).toBeGreaterThan(5);
  expect(seen.moved, "in no frame").toBeLessThan(2);
  expect({ same: seen.same, mutated: seen.mutated }).toEqual({ same: true, mutated: 0 });
  await expect(answer.getByRole("button", { name: "Show less" })).toBeVisible();
  await expect(divider).toHaveCount(1);
  await expect(page.locator(".chat-user")).toHaveCount(7);
  await expect(answer.locator("[inert]")).toHaveCount(0);
  expect(stubs.modelRequests).toHaveLength(models);
  const again = stubs.queries.slice(asked);
  expect(again.filter((params) => params.has("outStatistics")), "the open panel alone").toHaveLength(1);
  expect(again.filter((params) => params.has("objectIds")), "what was pressed before is not done now").toEqual([]);

  await expect(placed).toBeEnabled();
  await expect(quotes.first()).toBeEnabled();
  await locate.click();
  await expect.poll(() => stubs.queries.slice(asked).some((params) => params.get("objectIds") === "2")).toBe(true);
  await more.click();
  await expect(page.getByText("They go on.")).toBeInViewport();
  await expect(page.locator(".chat-user").last()).toContainText("Tell me more");
});

test("a workspace whose map does not load is still read; Retry opens it, its conversation there once; left before its map is there, nothing of it is on the next page; read from its top, it stays there", async ({ page }) => {
  const { stubs, map } = await savedWithChart(page);
  const chart = page.locator('[data-surface="turn-1"] svg.marks');
  const divider = page.getByRole("separator").filter({ hasText: "Saved" });
  const composer = page.getByRole("textbox", { name: "Ask about this map" });
  const said = saidOf(page);
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));

  map.does("fails");
  await page.reload();
  const failed = page.locator(".map-app-status").filter({ hasText: "The map did not load" });
  await expect(failed).toBeVisible();
  await expect(chart).toBeAttached();
  await expect(divider).toHaveCount(1);
  await expect(composer).toBeDisabled();
  await expect(said).toHaveText("");
  await expect(page.getByRole("button", { name: "Share as app" }), "not while it opens").toHaveCount(0);
  await chart.evaluate((element) => { (window as unknown as { chart: Element }).chart = element; });
  map.does("goes");
  await failed.getByRole("button", { name: "Retry" }).click();
  await expect(said).toHaveText("Saved");
  await expect(composer).toBeEnabled();
  await expect(page.locator('.workspace-panel[data-panel="types"]')).toContainText("ROBBERY: 51,234");
  await expect(divider).toHaveCount(1);
  await expect(page.locator(".chat-user")).toHaveCount(7);
  await expect(page.locator('[data-surface="turn-0"]')).toHaveCount(1);
  expect(await chart.evaluate((element) => element === (window as unknown as { chart: Element }).chart)).toBe(true);
  await expect(divider, "read from its end").toBeInViewport();

  map.does("waits");
  await page.reload();
  await expect(chart).toBeAttached();
  const models = stubs.modelRequests.length;
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Chats" }).click();
  await expect(page.locator(".workspace-cards > li")).toHaveCount(1);
  await expect(page.getByTestId("chat-log")).toHaveCount(0);
  map.letGo();

  // Read from its very top, it stays there too, what the map holds put in above it.
  await page.locator(".workspace-cards > li").getByRole("link").first().click();
  await expect(chart).toBeAttached();
  const log = page.getByTestId("chat-log"), first = page.locator(".chat-user").first();
  await log.evaluate((element) => { element.scrollTop = 0; });
  const top = (await first.boundingBox())!.y;
  map.letGo();
  await expect(said).toHaveText("Saved");
  await expect(log.locator(":scope > li").first()).toContainText("This map has");
  expect(Math.abs((await first.boundingBox())!.y - top)).toBeLessThan(2);

  map.does("goes");
  await page.goto(`/chat?webmap=${ITEM_ID}`);
  await expect(composer).toBeEnabled();
  await expect(page.locator(".chat-user")).toHaveCount(0);
  await expect(divider).toHaveCount(0);
  expect(stubs.modelRequests).toHaveLength(models);
  expect(problems).toEqual([]);
});

test("a workspace opened again is as its user's hand left it: a dock folded, the tab shown, the launcher's panel open, and a feature marked under its name, nothing written; the dock unfolds at the width it had", async ({ page }) => {
  const asks = { layer: LAYER_ID, ignoreFilter: true, outFields: ["Case_Numbe"], zoom: false, select: "none" };
  const placed = (key: string, index: number, at: object) => [
    { call: "queryFeatures", args: { ...asks, description: key } },
    { call: "send_ui", args: { ui: `row = Text($Case_Numbe)\nroot = List(_template($/results/r${index}/rows, row))`, say: `Placed ${key}.`, place: { key, title: `Cases ${key}`, at } } },
  ];
  const stubs = await openMap(page, {
    model: [
      { call: "findPlace", args: { text: "the station" } }, { call: "zoomTo", args: { place: "p1" } }, { call: "markFeatures", args: { how: "add", layer: LAYER_ID, objectIds: [1] } },
      ...placed("docked", 1, { edge: "left" }), ...placed("launched", 2, { controller: "top-right" }),
      ...placed("first", 3, { side: "bottom", of: "map", share: 30 }), ...placed("second", 4, { tabWith: "first" }),
      { say: "As you left it." },
    ],
  });
  page.on("dialog", (dialog) => void dialog.accept());
  for (const [index, text] of ["dock", "launcher", "below", "with it"].entries()) {
    await ask(page, text);
    await expect(page.locator(".chat-user")).toHaveCount(index + 1);
    await expect(page.getByTestId("chat-pending")).toBeHidden();
  }
  await expect(page.locator(".chat-log").getByRole("alert")).toHaveCount(0);
  const dock = page.locator(".workspace-pane");
  const launched = page.locator(".map-controller-panel");
  const first = page.locator('.workspace-panel[data-panel="first"]');
  const second = page.locator('.workspace-panel[data-panel="second"]');
  const held = page.locator(".map-held");
  const said = saidOf(page);
  await expect(second).toBeVisible();
  const width = (await dock.boundingBox())!.width;
  await page.locator(".dv-tab", { hasText: "Cases first" }).click();
  await dock.getByRole("button", { name: "Collapse the dock" }).click();
  await expect(dock).toHaveAttribute("data-collapsed", "true");
  const icon = page.getByRole("toolbar", { name: "Launcher, top right" }).getByRole("button", { name: "Cases launched" });
  if (await launched.count() === 0) await icon.click();
  const asLeft = async () => {
    await expect(first).toBeVisible();
    await expect(second).toBeHidden();
    await expect(dock).toHaveAttribute("data-collapsed", "true");
    await expect(launched).toBeVisible();
    await expect(held).toContainText("Marked");
  };
  await asLeft();
  const marked = await held.textContent();
  // None of it is written by itself, but with what is said next.
  await ask(page, "is it so?");
  await expect(page.getByText("As you left it.")).toBeVisible();
  await expect(said).toHaveText("Saved");
  await asLeft();
  const kept = JSON.stringify(await recordsOf(page));
  const [models, narrowed] = [stubs.modelRequests.length, (await dock.boundingBox())!.width];
  expect(narrowed).toBeLessThan(width / 2);

  await page.reload();
  await expect(said).toHaveText("Saved");
  await asLeft();
  await expect(held).toHaveText(marked!);
  await page.waitForTimeout(1_500);
  expect(JSON.stringify(await recordsOf(page)), "opened, nothing is written").toBe(kept);
  expect(Math.abs((await dock.boundingBox())!.width - narrowed)).toBeLessThan(3);
  expect([stubs.modelRequests.length, stubs.geocodes.length]).toEqual([models, 1]);
  await dock.getByRole("button", { name: "Expand Cases docked" }).click();
  await expect.poll(async () => Math.abs((await dock.boundingBox())!.width - width)).toBeLessThan(12);
});

test("a workspace opened and only looked at is not written and stays where it is listed: not as a panel is asked again on the view, nor as the page is resized and fits its panels; a panel moved by hand is, and it is then the first", async ({ page }) => {
  const asks = { layer: LAYER_ID, outFields: ["Case_Numbe"], zoom: false, select: "none" };
  const stubs = await openMap(page, {
    model: [
      { call: "queryFeatures", args: { ...asks, description: "All" } },
      { call: "send_ui", args: { ui: "row = Text($Case_Numbe)\nroot = List(_template($/results/r1/rows, row))", say: "All.", place: { key: "all", title: "All cases", at: { side: "left", of: "map", share: 30 } } } },
      // Last, as it is asked again by itself, which takes numbers.
      { call: "queryFeatures", args: { ...asks, description: "In view", spatial: { view: true } } },
      { call: "send_ui", args: { ui: "row = Text($Case_Numbe)\nroot = List(_template($/results/r2/rows, row))", say: "In view.", place: { key: "seen", title: "Cases in view", watch: ["view"], at: { side: "left", of: "all", share: 50 } } } },
      { say: "Newer." },
    ],
  });
  const said = saidOf(page);
  const nav = page.getByRole("navigation", { name: "Main" });
  const panel = (key: string) => page.locator(`.workspace-panel[data-panel="${key}"]`);
  for (const [index, text] of ["What is there?", "And in view?"].entries()) {
    await ask(page, text);
    await expect(page.locator(".chat-user")).toHaveCount(index + 1);
    await expect(page.getByTestId("chat-pending")).toBeHidden();
  }
  await expect(page.locator(".chat-log").getByRole("alert")).toHaveCount(0);
  await page.waitForTimeout(1_200);
  await expect(said).toHaveText("Saved");
  const older = page.url();
  await page.goto(`/chat?webmap=${ITEM_ID}`);
  await ask(page, "A newer one");
  await expect(page.getByText("Newer.")).toBeVisible();
  await expect(said).toHaveText("Saved");
  const before = JSON.stringify(await recordsOf(page));

  await page.goto(older);
  await expect(said).toHaveText("Saved");
  await expect(panel("seen")).toBeVisible();
  const asked = stubs.queries.length;
  const wide = page.viewportSize()!;
  const drawn = await page.locator(".dv-groupview").count();
  await page.setViewportSize({ width: 700, height: 560 });
  await expect.poll(() => stubs.queries.length, "asked again on the view").toBeGreaterThan(asked);
  await expect.poll(() => page.locator(".dv-groupview").count(), "with less room its panels are tabs of one").toBeLessThan(drawn);
  await page.waitForTimeout(1_500);
  await page.setViewportSize(wide);
  await expect(page.locator(".dv-groupview")).toHaveCount(drawn);
  await page.waitForTimeout(1_500);
  await expect(said).toHaveText("Saved");
  expect(JSON.stringify(await recordsOf(page))).toBe(before);
  const titles = page.locator(".workspace-cards .map-card-title");
  await nav.getByRole("link", { name: "Chats" }).click();
  await expect(titles).toHaveText(["A newer one", "What is there?"]);

  await titles.last().click();
  await expect(said).toHaveText("Saved");
  const map = page.locator(".map-app-map");
  const box = (await map.boundingBox())!;
  await page.locator(".dv-tab", { hasText: "All cases" }).dragTo(map, { targetPosition: { x: box.width / 2, y: box.height - 8 } });
  await expect.poll(async () => (await panel("all").boundingBox())!.y).toBeGreaterThan(box.y + box.height / 2);
  await nav.getByRole("link", { name: "Chats" }).click();
  await expect(titles).toHaveText(["What is there?", "A newer one"]);
});

test("a workspace only looked at since it was saved is opened as it was left, however it is left: the view, a dock folded, the tab shown and the launcher's panel open, its record and its place in the list as they were, nothing asked or said to be saving, another tab finding no change; the map opens there and nowhere before, a panel on the view asked nowhere else; and as a small window drew it is not how it was left", async ({ page }) => {
  const asks = { layer: LAYER_ID, ignoreFilter: true, outFields: ["Case_Numbe"], zoom: false, select: "none" };
  const placed = (key: string, index: number, at: object, more: object = {}, watch?: string[]) => [
    { call: "queryFeatures", args: { ...asks, ...more, description: key } },
    { call: "send_ui", args: { ui: `row = Text($Case_Numbe)\nroot = List(_template($/results/r${index}/rows, row))`, say: `Placed ${key}.`, place: { key, title: `Cases ${key}`, at, ...(watch ? { watch } : {}) } } },
  ];
  const stubs = await openMap(page, {
    model: [
      ...placed("docked", 1, { edge: "left" }), ...placed("launched", 2, { controller: "top-right" }),
      ...placed("first", 3, { side: "bottom", of: "map", share: 30 }), ...placed("second", 4, { tabWith: "first" }),
      ...placed("seen", 5, { side: "right", of: "map", share: 25 }, { spatial: { view: true } }, ["view"]),
      { say: "Newer." }, { say: "Theirs." },
    ],
  });
  const asked: string[] = [];
  const answerDialogs = (of: Page) => of.on("dialog", (dialog) => { asked.push(dialog.message()); void dialog.accept(); });
  answerDialogs(page);
  for (const [index, text] of ["dock", "launcher", "below", "with it", "in view"].entries()) {
    await ask(page, text);
    await expect(page.locator(".chat-user")).toHaveCount(index + 1);
    await expect(page.getByTestId("chat-pending")).toBeHidden();
  }
  await expect(page.locator(".chat-log").getByRole("alert")).toHaveCount(0);
  await page.waitForTimeout(1_200);
  await expect(saidOf(page)).toHaveText("Saved");
  const address = page.url();
  await page.goto(`/chat?webmap=${ITEM_ID}`);
  await ask(page, "A newer one");
  await expect(page.getByText("Newer.")).toBeVisible();
  await expect(saidOf(page)).toHaveText("Saved");
  const records = JSON.stringify(await recordsOf(page));

  const parts = (of: Page) => ({
    dock: of.locator(".workspace-pane"), launched: of.locator(".map-controller-panel"),
    icon: of.getByRole("toolbar", { name: "Launcher, top right" }).getByRole("button", { name: "Cases launched" }),
    tab: (title: string) => of.locator(".dv-tab", { hasText: title }), panel: (key: string) => of.locator(`.workspace-panel[data-panel="${key}"]`),
  });
  const ready = async (of: Page) => {
    await expect(saidOf(of)).toHaveText("Saved");
    await expect(parts(of).icon).toBeVisible();
    await of.waitForTimeout(600);
  };
  /** Where each query on the view looked, by its middle. */
  const middles = () => stubs.queries.flatMap((params) => {
    const geometry = params.get("geometryType") === "esriGeometryEnvelope" || params.get("geometry")?.includes("xmin") ? JSON.parse(params.get("geometry")!) as { xmin: number; xmax: number; ymin: number; ymax: number } : undefined;
    return geometry && params.get("outFields")?.includes("Case_Numbe") ? [[(geometry.xmin + geometry.xmax) / 2, (geometry.ymin + geometry.ymax) / 2]] : [];
  });
  /** Pans the map, folds or unfolds the dock and the launcher, and shows the other tab: how it is then. */
  const look = async (of: Page, { folded, launched, shown }: { readonly folded: boolean; readonly launched: boolean; readonly shown: string }) => {
    const { dock, icon, tab, launched: open } = parts(of);
    // Nothing is said of it as it is done, nor after.
    await saidOf(of).evaluate((element) => {
      const seen = (window as unknown as { seen: string[] }).seen = [element.textContent ?? ""];
      new MutationObserver(() => seen.push(element.textContent ?? "")).observe(element, { childList: true, characterData: true, subtree: true });
    });
    if ((await dock.getAttribute("data-collapsed") === "true") !== folded) await dock.getByRole("button", { name: folded ? "Collapse the dock" : /^Expand / }).first().click();
    await tab(`Cases ${shown}`).click();
    const box = (await of.locator(".map-app-map").boundingBox())!;
    const before = middles().length;
    await of.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.3);
    await of.mouse.down();
    await of.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.45, { steps: 6 });
    await of.waitForTimeout(150);
    await of.mouse.up();
    await expect.poll(() => middles().length).toBeGreaterThan(before);
    // Last, so what is left at once is not kept yet.
    if (await open.count() > 0 !== launched) await icon.click();
    return middles().at(-1)!;
  };
  const isAs = async (of: Page, left: { readonly folded: boolean; readonly launched: boolean; readonly shown: string }, middle: readonly number[], before: number) => {
    const { dock, launched, panel } = parts(of);
    await ready(of);
    await expect(panel(left.shown)).toBeVisible();
    expect(await dock.getAttribute("data-collapsed") === "true").toBe(left.folded);
    await expect(launched).toHaveCount(left.launched ? 1 : 0);
    const since = middles().slice(before);
    for (const each of since) for (const axis of [0, 1]) expect(Math.abs(each[axis]! - middle[axis]!), "it opens there, and nowhere before").toBeLessThan(20);
    // As any workspace is opened: on the whole map, and again once its panels have narrowed it.
    expect(since.length).toBeLessThanOrEqual(2);
    expect(JSON.stringify(await recordsOf(of))).toBe(records);
  };

  await page.goto(address);
  await ready(page);
  /** The workspace in a tab of its own, signed in as `from` is. */
  const inTab = async (from: Page) => {
    const opening = from.context().waitForEvent("page");
    await from.evaluate((to) => { window.open(to); }, address);
    const tab = await opening;
    answerDialogs(tab);
    return tab;
  };
  // Open all along, it finds no change.
  const other = await inTab(page);
  await ready(other);
  await page.bringToFront();

  // By a link, where it is listed as it was.
  let left = { folded: true, launched: false, shown: "first" };
  let middle = await look(page, left);
  expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual(["Saved"]);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Chats" }).click();
  const titles = page.locator(".workspace-cards .map-card-title");
  await expect(titles).toHaveText(["A newer one", "dock"]);
  let before = middles().length;
  await titles.last().click();
  await isAs(page, left, middle, before);

  // Reloaded at once.
  left = { folded: false, launched: true, shown: "second" };
  middle = await look(page, left);
  before = middles().length;
  await page.reload();
  await isAs(page, left, middle, before);

  // Closed at once.
  left = { folded: true, launched: false, shown: "first" };
  middle = await look(page, left);
  before = middles().length;
  await page.close({ runBeforeUnload: true });
  await expect.poll(() => page.isClosed()).toBe(true);
  const third = await inTab(other);
  await isAs(third, left, middle, before);

  // Drawn by a small window as tabs of one, and only its map moved: the tab shown is the one left, not the one drawn.
  const wide = third.viewportSize()!;
  await third.setViewportSize({ width: 700, height: 560 });
  await third.waitForTimeout(600);
  await third.getByRole("button", { name: "Zoom in" }).click();
  await third.waitForTimeout(1_000);
  await third.setViewportSize(wide);
  await third.waitForTimeout(600);
  await third.reload();
  await ready(third);
  await expect(parts(third).panel("first")).toBeVisible();
  await expect(parts(third).dock).toHaveAttribute("data-collapsed", "true");
  await expect(parts(third).launched).toHaveCount(0);

  await ask(other, "Anything else?");
  await expect(other.getByText("Theirs.")).toBeVisible();
  await expect(saidOf(other)).toHaveText("Saved");
  await expect(other.locator(".workspace-lost")).toHaveCount(0);
  expect(asked).toEqual([]);
});

test("a workspace changed in another tab since is written no more here, and says so on the page: it goes on, and is kept as a copy, saved from then on, or let go of for the latest; one deleted there is saved as new, or left", async ({ page }) => {
  const stubs = await openMap(page, { model: ["One.", "Theirs.", "Mine.", "Copied.", "Theirs again.", "Lost.", "Alone."].map((say) => ({ say })) });
  const dialogs: string[] = [];
  page.on("dialog", (dialog) => { dialogs.push(dialog.message()); void dialog.accept(); });
  const said = saidOf(page);
  const users = (of: Page) => of.locator(".chat-user");
  const notice = page.locator(".workspace-lost");
  const say = async (of: Page, text: string, answer: string) => {
    await ask(of, text);
    await expect(of.getByText(answer, { exact: true })).toBeVisible();
    await expect(of.getByTestId("chat-pending")).toBeHidden();
  };
  await say(page, "First", "One.");
  await expect(said).toHaveText("Saved");
  const address = page.url();
  const opening = page.context().waitForEvent("page");
  await page.evaluate((to) => { window.open(to); }, address);
  const other = await opening;
  await expect(saidOf(other)).toHaveText("Saved");
  await say(other, "Second", "Theirs.");
  await expect(saidOf(other)).toHaveText("Saved");

  await users(page).first().evaluate((element) => { (window as unknown as { same: Element }).same = element; });
  const same = () => users(page).first().evaluate((element) => (window as unknown as { same: Element }).same === element);
  await say(page, "Elsewhere", "Mine.");
  await expect(notice).toContainText("This was changed in another tab, so what you do here is no longer saved.");
  await expect(said).toHaveText("Not saved");
  expect(await recordsOf(page)).toHaveLength(1);
  await notice.getByRole("button", { name: "Keep this as a copy" }).click();
  await expect(said).toHaveText("Saved");
  await expect(notice).toHaveCount(0);
  await expect(page).not.toHaveURL(address);
  await expect(page.locator(".workspace-title")).toHaveText("First (copy)");
  await say(page, "Go on", "Copied.");
  await expect(said).toHaveText("Saved");
  expect(await same(), "the page is the same").toBe(true);
  const sizes = async () => (await recordsOf(page)).map(({ title, conversation }) => [title, (conversation as { entries: unknown[] }).entries.length]).sort(([one], [other]) => String(one).localeCompare(String(other)));
  expect(await sizes()).toEqual([["First", 4], ["First (copy)", 6]]);

  // The latest instead: what is here is let go of, with nothing asked.
  const copy = page.url();
  await other.evaluate((to) => { location.href = to; }, copy);
  await expect(users(other)).toHaveCount(3);
  await expect(saidOf(other)).toHaveText("Saved");
  await say(other, "Theirs too", "Theirs again.");
  await expect(saidOf(other)).toHaveText("Saved");
  await say(page, "Mine too", "Lost.");
  await notice.getByRole("button", { name: "Open the latest" }).click();
  await expect(said).toHaveText("Saved");
  await expect(users(page)).toHaveText(["First", "Elsewhere", "Go on", "Theirs too"]);

  // Deleted there: saved as new, then left for good.
  const remove = () => other.evaluate(() => new Promise<void>((resolve) => {
    const open = indexedDB.open("agentic-workspace");
    open.onsuccess = () => {
      const change = open.result.transaction("workspaces", "readwrite");
      change.objectStore("workspaces").clear();
      change.oncomplete = () => { open.result.close(); resolve(); };
    };
  }));
  await remove();
  await say(page, "Still here?", "Alone.");
  await expect(notice).toContainText("This was deleted in another tab");
  expect(await recordsOf(page), "never made again unasked").toEqual([]);
  await notice.getByRole("button", { name: "Save as new" }).click();
  await expect(said).toHaveText("Saved");
  await expect(page).not.toHaveURL(copy);
  expect(await sizes()).toEqual([["First (copy)", 10]]);
  await remove();
  // A question no answer comes to is a change all the same.
  await ask(page, "And now?");
  await expect(notice).toBeVisible();
  await notice.getByRole("button", { name: "Leave without saving" }).click();
  await expect(page.getByText(/^None yet\./)).toBeVisible();
  expect(await recordsOf(page)).toEqual([]);
  expect(dialogs, "nothing is asked over the page").toEqual([]);
  expect(stubs.modelRequests.length).toBeGreaterThan(6);
});

test("Back pressed as a workspace is first being saved waits for it and asks nothing: it is saved once, and Forward comes to it under its own address", async ({ page }) => {
  await stub(page, { model: [{ say: "Kept." }] });
  await seedCredential(page);
  const dialogs: string[] = [];
  page.on("dialog", (dialog) => { dialogs.push(dialog.type()); void dialog.accept(); });
  await page.goto("/");
  await page.locator(".map-card").first().click();
  await expect(page.getByRole("textbox", { name: "Ask about this map" })).toBeEnabled();
  // Its write is slow to begin, and Back is pressed as it does.
  await page.evaluate(() => {
    const { transaction } = IDBDatabase.prototype;
    let first = true;
    IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...given: Parameters<typeof transaction>) {
      const made = transaction.apply(this, given);
      if (first && given[1] === "readwrite") { first = false; history.back(); }
      return made;
    } as typeof transaction;
  });
  await ask(page, "Keep this");
  await expect(page.getByRole("region", { name: "Recent chats" }).getByRole("link", { name: "Keep this" })).toBeVisible();
  expect(await recordsOf(page)).toHaveLength(1);
  await page.goForward();
  await expect(page).toHaveURL(/\/chat\?id=\w+$/);
  await expect(page.locator(".chat-user")).toHaveText("Keep this");
  await expect(saidOf(page)).toHaveText("Saved");
  expect(dialogs).toEqual([]);
});

test("a saved app, exported as a file of its definition and imported as a new app, opens with what its map holds and its starters, before any model call; a starter asks itself; a file that is no definition is refused, saying why", async ({ page }) => {
  const stubs = await stub(page, { model: [{ say: "Theft is the most common." }] });
  await seedCredential(page);
  const app = {
    id: "opening",
    version: 1,
    savedAt: "2026-11-12T00:00:00Z",
    definition: { map: { portal: PORTAL, itemId: ITEM_ID }, intent: "Help residents follow cases.", starters: ["Which type of case is most common?", "Where were the robberies?"] },
  };
  await page.addInitScript((stored) => localStorage.setItem(`agentic-workspace/app/${stored.id}`, JSON.stringify(stored)), app);
  await page.goto("/apps");
  const apps = page.locator(".apps-list > li");
  const downloaded = page.waitForEvent("download");
  await apps.getByRole("button", { name: "Export" }).click();
  const file = await downloaded;
  expect(file.suggestedFilename()).toBe("opening.app.json");
  const text = readFileSync((await file.path())!, "utf8");
  expect(JSON.parse(text), "the definition alone, nothing of this browser's record").toEqual(app.definition);

  const picker = page.locator('input[type="file"]');
  await picker.setInputFiles({ name: "record.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(app)) });
  await expect(page.getByRole("alert")).toHaveText("record.json was not imported: map is missing.");
  await expect(apps).toHaveCount(1);
  await picker.setInputFiles({ name: "opening.app.json", mimeType: "application/json", buffer: Buffer.from(text) });
  await expect(page.getByRole("status")).toHaveText(`Imported “${ITEM_ID}” as a new app.`);
  await expect(apps).toHaveCount(2);
  const opened = (await apps.getByRole("link").evaluateAll((links) => links.map((link) => link.getAttribute("href")))).find((href) => !href?.endsWith(`?app=${app.id}`));
  expect(opened, "under a new id").toMatch(/\?app=[0-9a-f]{12}$/);
  await page.goto(opened!);

  const opening = page.locator('[data-surface="turn-0"]');
  await expect(opening.getByText(/^This map has one layer: /)).toBeVisible();
  await expect(opening.getByRole("button")).toHaveText(app.definition.starters);
  expect(stubs.modelRequests, "the opening is the Host's").toEqual([]);

  await opening.getByRole("button", { name: "Which type of case is most common?" }).click();
  await expect(opening.getByRole("button")).toHaveCount(0);
  await expect(opening.getByText("Try asking")).toHaveCount(0);
  await expect(opening.getByText(/^This map has one layer:/)).toBeVisible();
  await expect(page.getByText("Theft is the most common.")).toBeVisible();
  await expect(page.locator(".chat-user")).toHaveText("Which type of case is most common?");
  expect(JSON.stringify(stubs.modelRequests[0]!.body.input)).toContain("Which type of case is most common?");
});

test("a workspace's open panels are saved as a new app with no builder: its filter written into the panel asked inside it, its texts written by one request that never has a row, one changed by hand; the workspace stays as it was; the app opens in a tab of its own, signed in, with the same panels where they sat and the same numbers, and no model", async ({ page }) => {
  const stubs = await openMap(page, {
    model: [
      { call: "setLayerFilter", args: { layer: LAYER_ID, where: "Year = 2015", description: "2015" } },
      { call: "queryFeatures", args: { layer: LAYER_ID, description: "Cases per type", outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }], groupByFieldsForStatistics: ["Primary_Ty"] } },
      { call: "send_ui", args: {
        ui: 'row = Row([Text($Primary_Ty), Text($count)])\nroot = List(_template($/results/r1/rows, row))', say: "By type.",
        place: { key: "types", title: "Cases by type", watch: ["layerFilter"], at: { side: "left", of: "map", share: 30 } },
      } },
      { call: "queryFeatures", args: { layer: LAYER_ID, description: "Cases", ignoreFilter: true, outFields: ["Case_Numbe"], zoom: false, select: "none" } },
      { call: "send_ui", args: { ui: "row = Text($Case_Numbe)\nroot = List(_template($/results/r2/rows, row))", say: "All of them.", place: { key: "cases", title: "All cases", at: { side: "bottom", of: "map", share: 30 } } } },
      { call: "writeAppTexts", args: {
        panels: [{ key: "types", purpose: "Counts cases by type.", withFixed: "Counts the 2015 cases by type." }, { key: "cases", purpose: "Lists every case by its number." }],
        title: "Reported cases", intent: "Help its users explore cases by type.", starters: ["Which types are there?", "Where are the cases?"],
      } },
    ],
    // What the filter keeps, and what every feature is.
    statistics: (params) => (params.get("where") === "Year = 2015" ? [{ Primary_Ty: "ROBBERY", count: 3 }, { Primary_Ty: "BATTERY", count: 2 }] : [{ Primary_Ty: "ROBBERY", count: 77 }]),
  });
  const saveAs = page.getByRole("button", { name: "Share as app" });
  await expect(page.getByRole("textbox", { name: "Ask about this map" })).toBeEnabled();
  await expect(saveAs, "no panel is open").toHaveCount(0);
  const types = (of: Page) => of.locator('.workspace-panel[data-panel="types"]');
  const cases = (of: Page) => of.locator('.workspace-panel[data-panel="cases"]');
  await ask(page, "Count the 2015 cases by type.");
  await expect(types(page).getByText("ROBBERY")).toBeVisible();
  await ask(page, "And list them all.");
  await expect(cases(page).getByText("HY290547")).toBeVisible();
  const shown = [await types(page).innerText(), await cases(page).innerText()];
  const placed = async (of: Page) => {
    const [left, below, map] = await Promise.all([types(of), cases(of), of.locator(".map-app-map")].map((each) => each.boundingBox()));
    return [left!.x < map!.x, below!.y > map!.y + 100];
  };
  expect(await placed(page)).toEqual([true, true]);
  await expect(saidOf(page)).toHaveText("Saved");
  const [address, workspace] = [page.url(), JSON.stringify(await recordsOf(page))];

  await saveAs.click();
  const dialog = page.getByRole("dialog", { name: "Share as app" });
  await expect(dialog.getByRole("textbox", { name: "Title" }), "written, never a question of the conversation").toHaveValue("Reported cases");
  const card = (name: string) => dialog.getByRole("region", { name });
  const purpose = (name: string) => card(name).getByRole("textbox", { name: "What it answers" });
  await expect(purpose("Cases by type")).toHaveValue("Counts the 2015 cases by type.");
  await expect(card("Cases by type").getByRole("radio", { name: /^Keep in the panel/ })).toBeChecked();
  await expect(card("Cases by type").getByRole("list", { name: "What it asks" })).toHaveText("“ChicagoCr”: Year is 2015, counted per Primary_Ty");
  await expect(card("Cases by type").getByRole("combobox", { name: "“ChicagoCr”: Year is 2015" })).toHaveValue("fixed");
  await expect(card("All cases").getByRole("radio")).toHaveCount(0);
  await expect(dialog.getByRole("textbox", { name: "Starter question 2" })).toHaveValue("Where are the cases?");
  await purpose("All cases").fill("Lists all the cases there are.");
  const texts = stubs.modelRequests.at(-1)!;
  for (const absent of ["HY290547", "BATTERY", "Count the 2015", STUB_TOKEN]) expect(JSON.stringify(texts.body), "how they are made, never what they show").not.toContain(absent);
  await dialog.getByRole("button", { name: "Share app" }).click();
  const ready = page.getByRole("dialog", { name: "“Reported cases” is ready" });
  await expect(ready.getByRole("link", { name: "Open app" }), "made: it can be gone to at once").toBeFocused();
  expect([page.url(), JSON.stringify(await recordsOf(page))], "the workspace is as it was").toEqual([address, workspace]);
  const kept = await page.evaluate(() => JSON.stringify({ ...localStorage }));
  expect(kept).toContain("Lists all the cases there are.");
  for (const absent of [STUB_TOKEN, "HY290547", "ROBBERY", "Count the 2015"]) expect(kept).not.toContain(absent);

  const [models, asked] = [stubs.modelRequests.length, stubs.queries.length];
  const dialogs: string[] = [];
  page.on("dialog", (each) => { dialogs.push(each.message()); void each.dismiss(); });
  const opening = page.context().waitForEvent("page");
  await page.getByRole("link", { name: "Open app" }).click();
  const app = await opening;
  await expect(types(app).getByText("ROBBERY")).toBeVisible();
  await expect(cases(app).getByText("HY290547")).toBeVisible();
  expect(new URL(app.url()).search).toMatch(/^\?app=\w+$/);
  expect([await types(app).innerText(), await cases(app).innerText()], "the same numbers").toEqual(shown);
  expect(await placed(app)).toEqual([true, true]);
  await expect(app.locator(".map-held"), "the app has no filter of its own").toHaveCount(0);
  expect(stubs.queries.slice(asked).filter((params) => params.get("outStatistics")).map((params) => params.get("where"))).toEqual(["Year = 2015"]);
  await expect(app.getByRole("button", { name: "Which types are there?" })).toBeVisible();
  expect(stubs.modelRequests, "opening asks no model").toHaveLength(models);
  await expect(page.locator(".chat-user"), "the workspace is as it was, unasked").toHaveCount(2);
  expect(dialogs).toEqual([]);
  await expect(ready, "gone to, it is done with").toHaveCount(0);

  // Offered only while a panel is open. The card counts those open.
  const home = page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Home" });
  const recent = page.getByRole("region", { name: "Recent chats" }).locator(".map-card");
  const close = (title: string) => page.locator(".dv-tab", { hasText: title }).getByRole("button", { name: "Close tab" }).click();
  await close("Cases by type");
  await expect(types(page)).toHaveCount(0);
  await expect(saveAs).toBeEnabled();
  await home.click();
  await expect(recent).toContainText(/1 panel · Saved /);
  await recent.click();
  await expect(cases(page).getByText("HY290547")).toBeVisible();
  await expect(saveAs).toBeEnabled();
  await close("All cases");
  await expect(saveAs).toHaveCount(0);
  await home.click();
  await expect(recent).toContainText("Saved ");
  await expect(recent).not.toContainText("panel");
});

/** An app opened by someone who never saw it made: a panel that asks, moves the map and runs, and one whose layer is gone. */
const GIVEN = (() => {
  const count = { layer: LAYER_ID, description: "Cases per type", outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }], groupByFieldsForStatistics: ["Primary_Ty"] };
  const surface = (key: string, title: string, query: Record<string, unknown>, ui: string) => ({ key, title, purpose: "Which types are most common.", mode: "live", data: [{ id: "d1", query }], ui });
  const rows = "row = Row([Text($Primary_Ty), Text($count)])\nlist = List(_template($/results/d1/rows, row))\n";
  return {
    types: surface("types", "Cases by type", { ...count, inputs: { year: { field: "Year", operator: "is" } } }, `${rows}year = AttributeInput(name="year", label="Year", none="Any year")
go = Run("Show")
why = Button(Text("Why these?"), action=Event("ask", {text: "Why are these the most common?"}))
all = Button(Text("Whole city"), action=Event("zoomTo", {layer: "${LAYER_ID}"}))
root = Column([year, go, list, why, all])`),
    plain: surface("plain", "Counts", count, `${rows}root = Column([list])`),
    gone: surface("gone", "Old beats", { ...count, layer: "gone" }, `${rows}root = Column([list])`),
  };
})();
const beside = (...tabs: string[]) => ({ split: "row", parts: [{ map: true, share: 60 }, { tabs, share: 40 }] });
async function giveApp(page: Page, id: string, definition: object): Promise<void> {
  await page.addInitScript(({ id, definition }) => localStorage.setItem(`agentic-workspace/app/${id}`, JSON.stringify({ id, savedAt: "2026-12-31T00:00:00Z", version: 1, definition })),
    { id, definition: { title: "Reported cases", intent: "INTENT for the assistant.", map: { portal: PORTAL, itemId: ITEM_ID }, ...definition } });
}

test("an app with panels opens on them, its chat folded to a row that says one may ask: a starter or a panel's ask button opens the chat and asks, a map action or Run does not, and what fails meanwhile is said there until the chat is opened; nothing leads to the author's lists", async ({ page }, testInfo) => {
  const stubs = await stub(page, { statistics: () => [{ Primary_Ty: "ROBBERY", count: 2 }, { Primary_Ty: "BATTERY", count: 4 }], model: [{ say: "By type, battery leads." }, { say: "They are reported most." }] });
  await seedCredential(page);
  let down = true;
  await page.context().route((url) => url.href.startsWith(LAYER_URL), (route) => {
    const extent = `${route.request().url()}&${route.request().postData() ?? ""}`.includes("returnExtentOnly=true");
    return down && extent ? route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*" }, contentType: "application/json", body: JSON.stringify({ error: { code: 400, message: "Extent is down" } }) }) : route.fallback();
  });
  const starters = ["Which type of case is most common?", "Where were the robberies reported in the last year?", "How do cases change over the months?"];
  await giveApp(page, "given", { starters, surfaces: [GIVEN.types, GIVEN.gone], layout: beside("types", "gone") });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?app=given");
  const panel = page.locator('.workspace-panel[data-panel="types"]');
  const chat = page.getByRole("complementary", { name: "Conversation" }), box = page.getByRole("textbox", { name: "Ask about this map" });
  const row = page.getByRole("group", { name: "Ask", exact: true }), askButton = row.getByRole("button", { name: "Ask about this map" });
  const said = page.locator(".map-app-failed"), tab = page.getByRole("button", { name: "Open the conversation" });
  const press = (name: string) => panel.getByRole("button", { name }).click();
  await expect(panel).toContainText("BATTERY");
  await expect(row.getByRole("button")).toHaveText(["Ask about this map", ...starters]);
  await expect(chat).toBeHidden();
  await expect(tab).toHaveCount(0);
  await expect(said).toHaveText(/^“Old beats” did not open\. "Cases per type" could not be asked: its layer is no longer in this mapDetails$/);
  await expect(page.getByRole("link", { name: "All apps" })).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Main" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Agentic Experience" })).toHaveAttribute("href", "/");
  await expect(page.getByText("INTENT for the assistant.")).toHaveCount(0);
  // Over nothing: the map and its panels start under it.
  const bottom = async (of: ReturnType<Page["locator"]>) => { const at = (await of.boundingBox())!; return at.y + at.height; };
  expect((await page.locator(".workspace").boundingBox())!.y).toBeGreaterThanOrEqual(await bottom(page.locator(".map-app-ask")) - 1);
  await page.screenshot({ path: testInfo.outputPath("app-1440x900.png") });

  await press("Whole city");
  await expect(said).toHaveText(/^The map did not move\. .*1 more$/);
  const asked = stubs.queries.length;
  await panel.getByRole("combobox", { name: "Year" }).or(panel.getByRole("spinbutton")).first().fill("2015");
  await press("Show");
  await expect.poll(() => stubs.queries.slice(asked).some((params) => params.get("where")?.includes("Year = 2015"))).toBe(true);
  await expect(chat, "neither a map action nor Run opens it").toBeHidden();
  await askButton.click();
  await expect(box).toBeFocused();
  await expect(row).toHaveCount(0);
  await expect(chat.locator(".chat-note, .chat-error"), "the chat holds what was said").toHaveCount(2);
  await page.getByRole("button", { name: "Close the conversation" }).click();
  await expect(row).toBeVisible();
  await expect(said, "seen in the chat").toHaveCount(0);

  await row.getByRole("button", { name: starters[0]! }).click();
  await expect(chat.locator(".chat-user")).toHaveText(starters[0]!);
  await expect(chat.getByText("By type, battery leads.")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("app-asked-1440x900.png") });
  // Folded again, it has the conversation to open, and says what fails since all the same.
  await page.getByRole("button", { name: "Close the conversation" }).click();
  await expect(tab).toBeVisible();
  await expect(row).toHaveCount(0);
  await expect(said).toHaveCount(0);
  await press("Whole city");
  await expect(said).toHaveText("The map did not move. Extent is downDetails");
  await expect(tab).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("app-failed-1440x900.png") });
  await said.click();
  await expect(chat).toBeVisible();
  await expect(said).toHaveCount(0);
  await page.getByRole("button", { name: "Close the conversation" }).click();
  down = false;
  await press("Whole city");
  await press("Why these?");
  await expect(chat.locator(".chat-user").last()).toContainText("Why are these the most common?");
  await expect(chat.getByText("They are reported most.")).toBeVisible();
  await expect(chat.locator(".chat-error"), "the last press moved the map").toHaveCount(2);

  // Narrow, the same: the drawer starts folded, the row one line, its starters scrolling aside.
  await page.setViewportSize({ width: 600, height: 900 });
  await page.reload();
  await expect(panel).toContainText("BATTERY");
  await expect(chat).toBeHidden();
  expect((await row.boundingBox())!.height).toBeLessThan(60);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(600);
  await page.screenshot({ path: testInfo.outputPath("app-600x900.png") });
  await row.getByRole("button", { name: starters[2]! }).click();
  await expect(chat.locator(".chat-user")).toHaveText(starters[2]!);
  await page.screenshot({ path: testInfo.outputPath("app-asked-600x900.png") });

  // The list tells an app by its panels, never by what its assistant is told.
  await page.goto("/apps");
  await expect(page.locator(".apps-list > li")).toContainText("Cases by type · Old beats");
  await expect(page.locator(".apps-list > li")).not.toContainText("INTENT");
});

test("an app with no panel to open on opens on its chat, as does one whose every panel fails, unless its user opened or folded it before; one with no starters has the ask button alone", async ({ page }) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await stub(page, { statistics: () => [], model: [] });
  await seedCredential(page);
  await giveApp(page, "demand", { surfaces: [GIVEN.plain] });
  await giveApp(page, "broken", { surfaces: [GIVEN.gone], layout: beside("gone") });
  await giveApp(page, "slow", { surfaces: [GIVEN.plain], layout: { map: true, controllers: [{ corner: "top-right", keys: ["plain"] }] } });
  const chat = page.getByRole("complementary", { name: "Conversation" }), row = page.getByRole("group", { name: "Ask", exact: true });
  await page.goto("/?app=demand");
  await expect(chat, "its surface is on demand").toBeVisible();
  await expect(row).toHaveCount(0);
  await page.goto("/?app=broken");
  await expect(chat.getByText(/The surface "Old beats" did not open/)).toBeVisible();

  await page.context().route((url) => url.href.startsWith(LAYER_URL), async (route) => {
    if (!`${route.request().url()}&${route.request().postData() ?? ""}`.includes("outStatistics=")) return route.fallback();
    await held;
    return route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*" }, contentType: "application/json", body: JSON.stringify({ error: { code: 400, message: "Counting is down" } }) });
  });
  await page.goto("/?app=slow");
  await expect(row.getByRole("button"), "a launcher's panel is one to open on").toHaveText(["Ask about this map"]);
  await expect(chat).toBeHidden();
  await row.getByRole("button").click();
  await page.getByRole("button", { name: "Close the conversation" }).click();
  release();
  await expect(page.locator(".map-app-failed")).toHaveText(/^“Counts” did not open\. .*Counting is down/);
  await expect(chat, "its user folded it").toBeHidden();
});

test("a panel's ask button opens a chat folded beside it, in a chat and in the builder's Live, and there a map action does not", async ({ page }) => {
  const stubs = await openMap(page, {
    statistics: () => [{ Primary_Ty: "ROBBERY", count: 2 }],
    model: [
      { call: "queryFeatures", args: GIVEN.plain.data[0]!.query },
      { call: "send_ui", args: { ui: GIVEN.types.ui.replace("/results/d1/", "/results/r1/").replace(/^(year|go) = .*\n/gm, "").replace("[year, go, ", "["), say: "By type.", place: { key: "types", title: "Cases by type" } } },
      { say: "Here is why." }, { say: "And why in Live." },
    ],
  });
  const chat = page.getByRole("complementary", { name: "Conversation" }), panel = page.locator('.workspace-panel[data-panel="types"]');
  const foldedAsk = async (answer: string) => {
    await page.getByRole("button", { name: "Close the conversation" }).click();
    await panel.getByRole("button", { name: "Whole city" }).click();
    await expect(chat).toBeHidden();
    await expect(page.locator(".map-app-ask")).toHaveCount(0);
    await panel.getByRole("button", { name: "Why these?" }).click();
    await expect(chat).toBeVisible();
    await expect(chat.getByText(answer)).toBeVisible();
  };
  await ask(page, "Count them by type.");
  await expect(panel).toContainText("ROBBERY");
  await foldedAsk("Here is why.");
  await giveApp(page, "lived", { starters: ["Which is most common?"], surfaces: [GIVEN.types], layout: beside("types") });
  await expect(page.locator(".workspace-save > [role]")).toHaveText("Saved");
  await page.goto("/build?app=lived");
  await expect(panel).toContainText("ROBBERY");
  await expect(page.locator(".map-app-ask"), "Design has none").toHaveCount(0);
  await page.getByRole("button", { name: "Live", exact: true }).click();
  await expect(chat, "Live starts with it open").toBeVisible();
  await expect(panel).toContainText("ROBBERY");
  await foldedAsk("And why in Live.");
  expect(stubs.modelRequests).toHaveLength(4);
});

test("a panel that cannot be saved is fixed for the app, and another's condition given to its users, each shown before it is used; closed and opened again, all of it is as it was left; the workspace's own panels stay; the app opens on the same numbers, and another value picked there shows its own, with no model", async ({ page }) => {
  const counts = { layer: LAYER_ID, description: "Cases per type", outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }], groupByFieldsForStatistics: ["Primary_Ty"] };
  const cases = { layer: LAYER_ID, outFields: ["Case_Numbe"], zoom: false, select: "none" };
  const typesUi = (id: string, more = "") => `row = Row([Text($Primary_Ty), Text($count)])\nlist = List(_template($/results/${id}/rows, row))\n${more ? `year = ${more}\nroot = Column([year, list])` : "root = Column([list])"}`;
  const casesUi = (id: string) => `row = Text($Case_Numbe)\nroot = List(_template($/results/${id}/rows, row))`;
  const stubs = await openMap(page, {
    model: [
      { call: "queryFeatures", args: { ...counts, where: "Year = 2015" } },
      { call: "send_ui", args: { ui: typesUi("r1"), say: "By type.", place: { key: "types", title: "Cases in 2015", at: { side: "left", of: "map", share: 30 } } } },
      { call: "queryFeatures", args: { ...cases, description: "Those cases", where: "FID IN (1, 2)" } },
      { call: "send_ui", args: { ui: casesUi("r2"), say: "Those.", place: { key: "cases", title: "Those cases", at: { side: "bottom", of: "map", share: 30 } } } },
      { call: "writeAppTexts", args: { panels: [{ key: "types", purpose: "Counts the 2015 cases by type." }, { key: "cases", purpose: "Lists cases." }], intent: "Help its users explore cases.", starters: ["Which types are there?"] } },
      // The surface agent, once for each panel.
      { call: "send_ui", args: { key: "cases", title: "Recent cases", purpose: "Lists the cases since 2015.", data: [{ query: { ...cases, description: "Recent cases", where: "Year >= 2015" } }], ui: casesUi("d1"), say: "Since 2015." } },
      { call: "send_ui", args: {
        key: "types", title: "Cases by type", purpose: "Counts the cases of the year its user sets, by type.",
        data: [{ query: { ...counts, description: "Cases per type, in the year set", inputs: { year: { field: "Year", operator: "is", initial: 2015 } } } }],
        ui: typesUi("d1", 'AttributeInput(name="year", label="Year", none="Any year")'), say: "By the year set.",
      } },
    ],
    statistics: (params) => [{ Primary_Ty: "ROBBERY", count: params.get("where")?.includes("Year = 2015") ? 31 : params.get("where")?.includes("Year = 2016") ? 47 : 99 }],
  });
  const types = (of: Page) => of.locator('.workspace-panel[data-panel="types"]');
  await ask(page, "Count the 2015 cases by type.");
  await expect(types(page).getByText("31")).toBeVisible();
  await ask(page, "And list those two.");
  await expect(page.locator('.workspace-panel[data-panel="cases"]')).toBeVisible();
  const shown = await page.locator(".workspace-panel").allInnerTexts();
  const said: string[] = [];
  page.on("dialog", (each) => { said.push(each.message()); void each.dismiss(); });

  await page.getByRole("button", { name: "Share as app" }).click();
  const dialog = page.getByRole("dialog", { name: "Share as app" });
  const card = (name: string) => dialog.getByRole("region", { name });
  await expect(card("Those cases")).toContainText("Cannot be saved");
  await expect(dialog.getByText("We drafted the text below. Edit anything you like.")).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: "Title" }), "none was written: the map's").toHaveValue("ChicagoCr");
  await card("Those cases").getByRole("button", { name: "Fix" }).click();
  await expect(card("Those cases").getByRole("figure").getByText("HY290547")).toBeVisible();
  await expect(card("Those cases").getByRole("list", { name: "What changed" })).toContainText("Title: “Those cases” is now “Recent cases”.");
  await expect(dialog.getByRole("button", { name: "Share app" })).toBeDisabled();
  await card("Those cases").getByRole("button", { name: "Use this" }).click();
  await expect(card("Recent cases")).toContainText("Ready");

  await card("Cases in 2015").getByRole("combobox", { name: "“ChicagoCr”: Year is 2015" }).selectOption("Let users choose");
  await expect(dialog.getByRole("button", { name: "Share app" }), "chosen, and not made").toBeDisabled();
  await card("Cases in 2015").getByRole("button", { name: "Change the panel" }).click();
  const preview = card("Cases in 2015").getByRole("figure");
  await expect(preview.getByText("31")).toBeVisible();
  // Set in the preview, it asks as it will in the app; Enter there saves nothing.
  const year = (of: ReturnType<Page["locator"]>) => of.getByRole("spinbutton");
  await year(preview).fill("2016");
  await year(preview).press("Enter");
  await expect(preview.getByText("47")).toBeVisible();
  await expect(dialog).toBeVisible();
  for (const leave of [() => page.keyboard.press("Escape"), () => dialog.getByRole("button", { name: "Close", exact: true }).click()]) {
    await leave();
    await expect(dialog).toHaveCount(0);
    await page.getByRole("button", { name: "Share as app" }).click();
    await expect(preview.getByText("47"), "the preview too").toBeVisible();
    await expect(card("Recent cases")).toContainText("Ready");
  }
  // Starting over asks first, as it alone loses anything.
  await dialog.getByRole("button", { name: "Start over" }).click();
  expect(said).toEqual(["Start over? What you changed here will be lost."]);
  await expect(preview.getByText("47")).toBeVisible();
  await card("Cases in 2015").getByRole("button", { name: "Use this" }).click();
  await dialog.getByRole("button", { name: "Share app" }).click();
  await expect(page.getByRole("link", { name: "Open app" })).toBeVisible();
  expect(await page.locator(".workspace-panel").allInnerTexts(), "the workspace's own panels").toEqual(shown);

  const models = stubs.modelRequests.length;
  const opening = page.context().waitForEvent("page");
  await page.getByRole("link", { name: "Open app" }).click();
  const app = await opening;
  await expect(types(app).getByText("31")).toBeVisible();
  await expect(app.locator('.workspace-panel[data-panel="cases"]').getByText("HY290547")).toBeVisible();
  await year(types(app)).fill("2016");
  await year(types(app)).press("Enter");
  await expect(types(app).getByText("47")).toBeVisible();
  expect(stubs.modelRequests, "opening it and setting a year ask no model").toHaveLength(models);
});

test("while an app's words are written each box says so and may be written in; its questions are added and removed; closed, it goes on, and opened again on other panels keeps what was written of the app and says so; started over, nothing is left; made, it is said where it was asked for", async ({ page }) => {
  const place = (key: string, title: string, result: string) => ({ call: "send_ui", args: { ui: `row = Text($Case_Numbe)\nroot = List(_template($/results/${result}/rows, row))`, say: `${title}.`, place: { key, title, at: { side: "left", of: "map", share: 30 } } } });
  const cases = { call: "queryFeatures", args: { layer: LAYER_ID, description: "Cases", outFields: ["Case_Numbe"], zoom: false, select: "none" } };
  const texts = (title: string) => ({ call: "writeAppTexts", args: { panels: [{ key: "cases", purpose: "Lists the cases." }], title, intent: "Help its users find cases.", starters: ["Which are new?", "Where are they?"] } });
  await openMap(page, { model: [cases, place("cases", "Cases", "r1"), texts("Reported cases"), cases, place("more", "More cases", "r2"), texts("Second"), texts("Third")] });
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/responses", async (route) => {
    if ((route.request().postData() ?? "").includes("writeAppTexts")) await held;
    await route.fallback();
  });
  await ask(page, "List the cases.");
  await expect(page.locator('.workspace-panel[data-panel="cases"]')).toContainText("HY290547");
  const share = page.getByRole("button", { name: "Share as app" });
  const dialog = page.getByRole("dialog", { name: "Share as app" });
  const box = (name: string) => dialog.getByRole("textbox", { name, exact: true });
  const questions = dialog.getByRole("textbox", { name: /^Starter question/ });
  const values = () => questions.evaluateAll((all) => all.map((each) => (each as HTMLInputElement).value));

  await share.click();
  await expect(dialog.getByText("Drafting the text for you…")).toBeVisible();
  for (const name of ["Title", "What the app is for", "What it answers"]) await expect(box(name), `${name}: nothing stands in it as if written`).toHaveAttribute("aria-busy", "true");
  await page.screenshot({ path: test.info().outputPath("writing.png") });
  await box("Title").fill("Mine");
  await dialog.getByRole("button", { name: "Add question" }).click();
  await expect(questions).toBeFocused();
  await questions.fill("My own?");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  release();
  await share.click();
  await expect(box("What the app is for"), "written while it was closed").toHaveValue("Help its users find cases.");
  await expect(box("Title")).toHaveValue("Mine");
  expect(await values()).toEqual(["My own?", "Which are new?", "Where are they?"]);
  await dialog.getByRole("button", { name: "Remove starter question 2" }).click();
  await expect(dialog.getByRole("button", { name: "Add question" })).toBeFocused();
  for (let n = 3; n <= 5; n += 1) await dialog.getByRole("button", { name: "Add question" }).click();
  await expect(questions).toHaveCount(5);
  await expect(dialog.getByRole("button", { name: "Add question" }), "five at most").toHaveCount(0);
  await questions.nth(2).fill("A third?");
  await dialog.getByRole("button", { name: "Leave out" }).click();
  await expect(dialog.getByRole("region", { name: "Cases" })).toContainText("Left out");
  await page.screenshot({ path: test.info().outputPath("edited.png") });
  await page.keyboard.press("Escape");

  // Another panel: what was set of the panels goes, what was written of the app stays.
  await ask(page, "Again, in another panel.");
  await expect(page.locator('.workspace-panel[data-panel="more"]')).toContainText("HY290547");
  await share.click();
  await expect(dialog.getByText(/^Your panels changed, so their settings here start again/)).toBeVisible();
  await expect(dialog.getByRole("region", { name: "More cases" })).toContainText("Ready");
  await expect(dialog.getByRole("region", { name: "Cases", exact: true })).toContainText("Ready");
  await expect(box("Title")).toHaveValue("Mine");
  await expect(dialog.getByText("We drafted the text below.")).toBeVisible();
  expect(await values()).toEqual(["My own?", "Where are they?", "A third?", "", ""]);
  page.once("dialog", (each) => void each.accept());
  await dialog.getByRole("button", { name: "Start over" }).click();
  await expect(box("Title")).toHaveValue("Third");
  expect(await values()).toEqual(["Which are new?", "Where are they?"]);
  await expect(dialog.getByRole("button", { name: "Start over" }), "nothing to lose").toHaveCount(0);
  await dialog.getByRole("button", { name: "Remove starter question 1" }).click();
  await dialog.getByRole("button", { name: "Share app" }).click();
  const ready = page.getByRole("dialog", { name: "“Third” is ready" });
  await expect(ready.getByText(/find it any time under Apps/)).toBeVisible();
  // Copied, it is the app's own address, with nothing of the sign-in; refused by the browser, it is there to copy by hand.
  const href = await ready.getByRole("link", { name: "Open app" }).evaluate((link) => (link as HTMLAnchorElement).href);
  await page.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(new Error("refused")); });
  await ready.getByRole("button", { name: "Copy link" }).click();
  await expect(ready.getByRole("textbox", { name: /could not be copied/ })).toHaveValue(href);
  await page.evaluate(() => { navigator.clipboard.writeText = (text) => { document.body.dataset["copied"] = text; return Promise.resolve(); }; });
  await ready.getByRole("button", { name: "Copy link" }).click();
  await expect(ready.getByRole("button", { name: "Link copied" })).toBeVisible();
  await expect(ready.getByRole("textbox")).toHaveCount(0);
  expect(await page.evaluate(() => document.body.dataset["copied"])).toBe(href);
  expect(new URL(href).search).toMatch(/^\?app=\w+$/);
  await page.screenshot({ path: test.info().outputPath("ready.png") });
  await ready.getByRole("button", { name: "Done" }).click();
  await expect(ready).toHaveCount(0);
  await share.click();
  await expect(dialog.getByText("We drafted the text below."), "another app, begun anew").toHaveCount(0);
});

test("a surface the author asks the builder for is made by the app's assistant from the builder's instructions, shown in Design and written with an Undo, ending the builder's turn; another joins it there, which asks nothing again; one whose value has another reading is held on its row, Save waiting, until the author chooses; saved, the app opens with them made again from the service before any model call", async ({ page }) => {
  const key = "agentic-workspace/app/surfaces";
  const byType = { layer: LAYER_ID, description: "Cases per type", outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }], groupByFieldsForStatistics: ["Primary_Ty"] };
  const stubs = await stub(page, {
    model: [
      { call: "draftSurface", args: { surfaces: [{ instructions: "How many cases there are of each type." }] } },
      // The surface agent: the surface's data with its ui and names, in one call.
      { call: "send_ui", args: { data: [{ query: byType }], ui: "row = Row([Text($Primary_Ty), Text($count)])\nroot = List(_template($/results/d1/rows, row))", say: "Cases per type, most first.", key: "types", title: "Cases per type", purpose: "Which types of case are most common." } },
      // Its one round on what the app's surfaces let its users do: the builder does without each, saying why.
      { call: "declineInteractions", args: { declined: ["find", "narrow", "inspect", "orient"].map((kind) => ({ kind, why: "residents only read the counts." })) } },
      { call: "draftSurface", args: { surfaces: [{ instructions: "The same, fewest first." }] } },
      { call: "send_ui", args: { data: [{ query: { ...byType, description: "Cases per type, fewest first" } }], ui: "row = Row([Text($Primary_Ty), Text($count)])\nroot = List(_template($/results/d1/rows, row))", say: "Cases per type, fewest first.", key: "fewest", title: "Fewest first", purpose: "Which types of case are least common." } },
      { call: "draftSurface", args: { surfaces: [{ instructions: "How many battery cases there are." }] } },
      { call: "send_ui", args: { data: [{ query: { layer: LAYER_ID, description: "Battery cases", where: "Primary_Ty = 'BATTERY'", outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }] } }], ui: "root = Text(formatString(\"${/results/d1/rows/0/count} cases\"))", say: "Battery cases.", key: "battery", title: "Battery", purpose: "How many battery cases there are." } },
    ],
    // By type; the other reading of BATTERY, counted; or the battery cases.
    statistics: (params) => params.get("where") === "1=1" ? [{ Primary_Ty: "ROBBERY", count: 2 }, { Primary_Ty: "BATTERY", count: 4 }, { Primary_Ty: "DOMESTIC BATTERY", count: 1 }]
      : params.get("where")?.includes(" IN (") ? [{ Primary_Ty: "DOMESTIC BATTERY", count: 1 }] : [{ count: 4 }],
  });
  await seedCredential(page);
  await page.addInitScript(({ key, map }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({
      id: "surfaces", savedAt: new Date().toISOString(), version: 1, definition: { title: "Case desk", intent: "Help residents follow cases.", starters: ["Which type of case is most common?"], map },
    }));
  }, { key, map: { portal: PORTAL, itemId: ITEM_ID } });
  await page.goto("/build?app=surfaces");
  const preview = page.locator(".builder-preview"), builder = page.locator(".builder-conversation");
  // A surface is made on the open map: until it has loaded, draftSurface refuses.
  await expect(page.getByRole("button", { name: /^Map: / })).toHaveAccessibleName(/^Map: (?!Loading|Could not load|Choose a map)/);
  const ask = builder.getByRole("textbox", { name: "Ask the builder" });
  await ask.fill("Show the cases per type beside the map."); await ask.press("Enter");
  // The turn ends on the surface written: the app's assistant's sentence and the change's card, with no reply of the
  // builder's; the card says what the app lets its users do, and why not where the builder did without.
  await expect(builder.getByText("Cases per type, most first.")).toBeVisible();
  await expect(builder.getByText("Lets its users none of find, narrow, inspect, orient")).toBeVisible();
  await expect(builder.getByText("Not inspect: the builder says residents only read the counts.")).toBeVisible();
  expect(JSON.stringify(stubs.modelRequests[2]!.body.input)).toContain("It does not let them find a particular feature");
  // The app card is one line, so the conversation keeps its room; opened, each surface says how it opens.
  await expect(cardLine(page)).toContainText("1 surface · 1 starter");
  await expect(appCard(page).getByText("Cases per type", { exact: true })).toBeHidden();
  await openAppCard(page);
  await expect(cardSurface(page, "Cases per type")).toContainText("Right of the map");
  // Its starters, the author's least concern, are folded behind a button.
  await expect(appCard(page).getByText("“Which type of case is most common?”")).toHaveCount(0);
  await appCard(page).getByRole("button", { name: "Show the starter" }).click();
  await expect(appCard(page).getByText("“Which type of case is most common?”")).toBeVisible();
  await expect(builder.getByRole("button", { name: "Undo" })).toBeVisible();
  // The app's assistant was given the builder's instructions and the author's words that turn, quoted, not the builder's conversation.
  const surfaceInput = JSON.stringify(stubs.modelRequests[1]!.body.input);
  expect(surfaceInput).toContain("How many cases there are of each type.");
  expect(surfaceInput).toContain("The author wrote this turn");
  expect(surfaceInput).toContain("Show the cases per type beside the map.");
  // Design shows the app as it will be saved, with the surface made again.
  await expect(page.getByRole("region", { name: "Design", exact: true })).toBeVisible();
  const panel = preview.locator('.workspace-panel[data-panel="types"]');
  await expect(panel).toContainText("BATTERY");

  // Another surface: the one open stays as it is, and only the new one is made.
  const statistics = () => stubs.queries.filter((query) => query.has("outStatistics")).length;
  const before = statistics();
  await panel.evaluate((element) => { element.dataset["kept"] = "yes"; });
  await ask.fill("And the same, fewest first."); await ask.press("Enter");
  await expect(builder.getByText("Cases per type, fewest first.")).toBeVisible();
  await expect(preview.locator(".dv-tab", { hasText: "Fewest first" })).toBeVisible();
  await expect(panel).toHaveAttribute("data-kept", "yes");
  expect(statistics() - before, "the app's assistant's query and the new surface's, not the open one's again").toBe(2);
  // Its brief quotes this turn's words, never an earlier turn's.
  const second = JSON.stringify(stubs.modelRequests[4]!.body.input);
  expect(second).toContain("And the same, fewest first.");
  expect(second).not.toContain("Show the cases per type beside the map.");

  // Its value has another reading: held out of the app, its row asking the author with the Host's options, and Save waits.
  await ask.fill("And how many battery cases."); await ask.press("Enter");
  await expect(builder.getByText("Which Primary_Ty do you mean by “BATTERY”?", { exact: true })).toBeVisible();
  await expect(preview.locator(".dv-tab", { hasText: "Battery" })).toHaveCount(0);
  const save = page.getByRole("button", { name: /^Save \(/ });
  await expect(save).toBeDisabled();
  await expect(save).toHaveAttribute("title", /Choose, on its build card, what “Battery” compares, or remove it\./);
  expect(JSON.stringify(stubs.modelRequests[5]!.body.input), "the app's assistant is not told").not.toContain("DOMESTIC BATTERY");
  // What it compares, chosen: written as made, with no model.
  await builder.getByRole("button", { name: "“BATTERY” only" }).click();
  await expect(preview.locator(".dv-tab", { hasText: "Battery" })).toBeVisible();
  expect(stubs.modelRequests).toHaveLength(7);

  await page.getByRole("button", { name: /^Save \(/ }).click();
  const stored = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!).definition, key);
  expect(stored.surfaces).toEqual([
    expect.objectContaining({ key: "types", title: "Cases per type", mode: "live", data: [{ id: "d1", query: byType }] }),
    expect.objectContaining({ key: "fewest", title: "Fewest first" }),
    expect.objectContaining({ key: "battery", title: "Battery" }),
  ]);
  await page.getByRole("link", { name: "Open saved app" }).click(); await page.reload();
  await expect(page.locator('.workspace-panel[data-panel="types"]')).toContainText("ROBBERY");
  expect(stubs.modelRequests, "only the builder's three turns asked the model, the first with its one round, not again after").toHaveLength(7);
});

test("what the author arranges in Design is the app's layout and is saved; a surface on demand still opens, and is put back by hand; a preview runs the app afresh each time it is entered, its assistant opens an on-demand surface by key, and nothing done there reaches the draft or Design", async ({ page }) => {
  const key = "agentic-workspace/app/arranged";
  const query = (description: string) => [{ id: "d1", query: { layer: LAYER_ID, description, outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }], groupByFieldsForStatistics: ["Primary_Ty"] } }];
  const ui = "row = Row([Text($Primary_Ty), Text($count)])\nroot = List(_template($/results/d1/rows, row))";
  const surfaces = [
    { key: "types", title: "Cases per type", purpose: "Which types are most common.", mode: "live", data: query("Cases per type"), ui },
    { key: "again", title: "Types again", purpose: "The same, to arrange.", mode: "live", data: query("Types again"), ui },
  ];
  const stubs = await stub(page, {
    statistics: () => [{ Primary_Ty: "ROBBERY", count: 2 }, { Primary_Ty: "BATTERY", count: 4 }],
    model: [{ call: "send_ui", args: { saved: "types", say: "Battery is the most common." } }],
  });
  await seedCredential(page);
  await page.addInitScript(({ key, map, surfaces }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({
      id: "arranged", savedAt: new Date().toISOString(), version: 1,
      definition: { title: "Case desk", intent: "Help residents follow cases.", starters: ["Which type of case is most common?"], map, surfaces,
        layout: { split: "row", parts: [{ map: true, share: 60 }, { tabs: ["again"], share: 40 }] } },
    }));
  }, { key, map: { portal: PORTAL, itemId: ITEM_ID }, surfaces });
  await page.goto("/build?app=arranged");
  const pane = page.locator(".builder-preview");
  const design = page.getByRole("region", { name: "Design", exact: true }), preview = page.getByRole("region", { name: "Live", exact: true });
  const panelOf = (key: string) => pane.locator(`.workspace-panel[data-panel="${key}"]`);
  // Design: the app as it will be saved, with no conversation.
  await expect(panelOf("again")).toContainText("BATTERY");
  await expect(design.getByRole("textbox", { name: "Ask about this map" })).toHaveCount(0);
  // No column beside the workspace: it has the pane's whole width, as near the app's own as the page allows.
  await expect(pane.locator(".map-app-chat")).toBeHidden();
  const paneWidth = (await pane.locator(".map-app-body").boundingBox())!.width;
  expect((await pane.locator(".workspace").first().boundingBox())!.width).toBeGreaterThan(paneWidth - 2);
  const save = page.getByRole("button", { name: /^Save \(/ });
  await expect(save).toBeDisabled();
  const sameView = await pane.locator(".esri-view-surface").elementHandle();

  // Dragged by its tab to the map's lower edge: below the map.
  const map = pane.getByTestId("map");
  const box = (await map.boundingBox())!;
  await pane.locator(".dv-tab", { hasText: "Types again" }).dragTo(map, { targetPosition: { x: box.width / 2, y: box.height - 8 } });
  await expect(save).toBeEnabled();
  // On demand: it does not open with the app, and is not deleted; made with no model, it still opens. Said in the app's summary beside the conversation: Design's workspace has the whole width.
  const onDemand = appCard(page).getByRole("button", { name: "Put back" });
  await openAppCard(page);
  await expect(cardLine(page)).toContainText("1 surface · 1 on demand");
  await expect(appCard(page)).toContainText("On demand: the app's assistant opens one when it answers a question.");
  await expect(cardSurface(page, "Cases per type")).toContainText("It opens");
  await expect(panelOf("types")).toHaveCount(0);
  await save.click();
  const stored = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)!).definition, key);
  const arranged = { split: "column", parts: [{ map: true, share: expect.any(Number) }, { tabs: ["again"], share: expect.any(Number) }] };
  expect((await stored()).layout).toEqual(arranged);
  expect((await stored()).surfaces.map((surface: { key: string }) => surface.key)).toEqual(["types", "again"]);

  // Live: the app as its users open it, a conversation of its own.
  const live = page.getByRole("button", { name: "Live", exact: true });
  await expect(live).toHaveAttribute("aria-pressed", "false");
  await live.click();
  await expect(live).toHaveAttribute("aria-pressed", "true");
  const tryApp = preview.getByRole("textbox", { name: "Ask about this map" });
  await expect(tryApp).toBeEnabled();
  await expect(panelOf("again")).toContainText("ROBBERY");
  await expect(panelOf("types")).toHaveCount(0);
  // The app's assistant opens the on-demand surface by key when it answers, made with no ui written; there is no menu.
  await expect(preview.getByRole("combobox", { name: "Open a surface" })).toHaveCount(0);
  await tryApp.fill("Which type is most common?"); await tryApp.press("Enter");
  await expect(preview.getByText("Battery is the most common.")).toBeVisible();
  await expect(panelOf("types")).toContainText("BATTERY");
  // What the author's hand does in the preview is not the app's: dragged to the map's left edge, nothing changes to save.
  const mapBox = (await map.boundingBox())!;
  await pane.locator(".dv-tab", { hasText: "Types again" }).dragTo(map, { targetPosition: { x: 8, y: mapBox.height / 2 } });
  await expect.poll(async () => (await panelOf("again").boundingBox())!.x - (await map.boundingBox())!.x).toBeLessThan(0);
  await expect(save).toHaveAccessibleName("Save (Saved)");
  await expect(save).toBeDisabled();

  // Live turned off is Design, the draft as it was: no trace of the run.
  await live.click();
  await expect(panelOf("again")).toContainText("ROBBERY");
  await expect(panelOf("types")).toHaveCount(0);
  await expect(pane.getByText("Battery is the most common.")).toHaveCount(0);
  await expect(save).toBeDisabled();
  expect((await stored()).layout).toEqual(arranged);
  // Turned on again, Live is a new run: nothing of the last one, its conversation or its panels.
  await live.click();
  await expect(tryApp).toBeEnabled();
  await expect(panelOf("again")).toContainText("ROBBERY");
  await expect(panelOf("types")).toHaveCount(0);
  await expect(preview.locator(".chat-user")).toHaveCount(0);
  await expect(preview.getByText("Battery is the most common.")).toHaveCount(0);
  expect(await sameView!.evaluate((element) => element.isConnected), "the map is not mounted again").toBe(true);

  // Put back in Design by hand, with no model: it opens with the app again, a change Save keeps.
  await live.click();
  await onDemand.click();
  await expect(panelOf("types")).toContainText("BATTERY");
  await expect(onDemand).toHaveCount(0);
  await expect(save).toBeEnabled();
  await save.click();
  expect(layoutKeysOf((await stored()).layout).sort()).toEqual(["again", "types"]);

  await page.goto("/?app=arranged");
  const below = page.locator('.workspace-panel[data-panel="again"]');
  await expect(below).toContainText("ROBBERY");
  expect((await below.boundingBox())!.y).toBeGreaterThan((await page.getByTestId("map").boundingBox())!.y + 40);
  await expect(page.locator('.workspace-panel[data-panel="types"]')).toContainText("BATTERY");
  await expect(page.getByRole("combobox", { name: "Open a surface" })).toHaveCount(0);
  expect(stubs.modelRequests, "only the preview's question asked the model").toHaveLength(1);
});

test("a layout that cannot be drawn with every part at its least size in the workspace it has is drawn fitted: neighbouring panels share a tab group and nothing is pushed out of the workspace", async ({ page }) => {
  const key = "agentic-workspace/app/crowded";
  const query = (description: string) => [{ id: "d1", query: { layer: LAYER_ID, description, outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }], groupByFieldsForStatistics: ["Primary_Ty"] } }];
  const ui = "row = Row([Text($Primary_Ty), Text($count)])\nroot = List(_template($/results/d1/rows, row))";
  const surfaces = ["below-1", "below-2", "right"].map((each) => ({ key: each, title: each, purpose: "Which types are most common.", mode: "live", data: query(each), ui }));
  await stub(page, { statistics: () => [{ Primary_Ty: "ROBBERY", count: 2 }, { Primary_Ty: "BATTERY", count: 4 }], model: [] });
  await seedCredential(page);
  await page.addInitScript(({ key, map, surfaces }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({
      id: "crowded", savedAt: new Date().toISOString(), version: 1,
      definition: { title: "Crowded", intent: "Help residents follow cases.", map, surfaces,
        // Two side by side below the map and one to its right: 660 px at their least.
        layout: { split: "row", parts: [
          { split: "column", share: 65, parts: [{ map: true, share: 60 }, { split: "row", share: 40, parts: [{ tabs: ["below-1"], share: 50 }, { tabs: ["below-2"], share: 50 }] }] },
          { tabs: ["right"], share: 35 },
        ] } },
    }));
  }, { key, map: { portal: PORTAL, itemId: ITEM_ID }, surfaces });
  // The app's chat takes 440 px of 1040: the workspace has about 600.
  await page.setViewportSize({ width: 1040, height: 800 });
  await page.goto("/?app=crowded");
  await page.getByRole("button", { name: "Ask about this map" }).click();
  const panelOf = (each: string) => page.locator(`.workspace-panel[data-panel="${each}"]`);
  await expect(panelOf("right")).toContainText("BATTERY");
  await expect(panelOf("below-1")).toContainText("BATTERY");
  const workspace = (await page.locator(".workspace").boundingBox())!;
  expect(workspace.width).toBeLessThan(620);
  for (const group of await page.locator(".dv-groupview").all()) {
    const box = (await group.boundingBox())!;
    expect(box.x + box.width, "no group is pushed out of the workspace").toBeLessThanOrEqual(workspace.x + workspace.width + 1);
    expect(box.y + box.height).toBeLessThanOrEqual(workspace.y + workspace.height + 1);
  }
  // The two below share one group, one shown at a time.
  const groupOf = (each: string) => page.locator(".dv-tab").filter({ hasText: each }).locator("xpath=..");
  await expect(groupOf("below-1")).toContainText("below-2");

  // Only drawn so: with room again, they are side by side as the app keeps them.
  await page.setViewportSize({ width: 1600, height: 800 });
  await expect(groupOf("below-1")).not.toContainText("below-2");
  await expect(panelOf("below-2")).toBeVisible();

  // In Design, the author is told what is shown as tabs only here; a click on its tab changes nothing of the app.
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.goto("/build?app=crowded");
  await openAppCard(page);
  for (const below of ["below-1", "below-2"]) await expect(cardSurface(page, below)).toContainText("; shown as a tab here for lack of room");
  await expect(appCard(page).getByText("Dragging a tab here saves what is shown.")).toBeVisible();
  await page.locator(".dv-tab").filter({ hasText: "below-2" }).click();
  await expect(panelOf("below-2")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Save \(/ })).toBeDisabled();
});

test("a pane shares its area among its panels, always showing one, switched by its icons; a controller on the map opens one panel over the map at a time, folds it back, and leaves the map its size; either's header closes the panel it shows, in Design putting its surface on demand", async ({ page }, testInfo) => {
  const key = "agentic-workspace/app/containers";
  const query = (description: string) => [{ id: "d1", query: { layer: LAYER_ID, description, outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }], groupByFieldsForStatistics: ["Primary_Ty"] } }];
  const surface = (each: string, title: string, ui: string, icon?: string) => ({ key: each, title, purpose: "Which types are most common.", mode: "live", data: query(title), ui, ...(icon ? { icon } : {}) });
  const list = "row = Row([Text($Primary_Ty), Text($count)])\nroot = List(_template($/results/d1/rows, row))";
  const chart = 'root = VegaChart({mark: "bar", data: {values: $/results/d1/rows}, encoding: {x: {field: "Primary_Ty", type: "nominal"}, y: {field: "count", type: "quantitative"}}})';
  const surfaces = [
    surface("by-type", "Cases by type", list), surface("chart", "Chart of types", chart), surface("count", "Type count", 'root = Column([Text($/results/d1/description), Text(formatString("${/results/d1/total} types")),'
      + ' Stat($/results/d1/rows/1/count, "The second", before=$/results/d1/rows/0/count, since="over the first", rising="bad", amount=true), Meter("The first of the second", $/results/d1/rows/0/count, $/results/d1/rows/1/count)])', "stat"),
    // Two surfaces of one controller with the same icon.
    surface("legend-types", "Types on the map", list, "category"),
    {
      ...surface("top", "Top types", 'root = Table(rows=$/results/d1/rows, columns=[{key: "Primary_Ty", label: "Type"}, {key: "count", label: "Cases", bar: true},'
        + ' {key: "arrests", label: "Cases with an arrest", align: "end"}, {key: "share", label: "Share with an arrest (%)", align: "end", decimals: 1,'
        + ' tone: arcade("IIf($feature.share > 21, \'danger\', \'neutral\')")}])', "category"),
      data: [{ id: "d1", query: { layer: LAYER_ID, description: "Top types", outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }, { statisticType: "sum", onStatisticField: "Year", outStatisticFieldName: "arrests" }, { statisticType: "avg", onStatisticField: "Year", outStatisticFieldName: "share" }], groupByFieldsForStatistics: ["Primary_Ty"] } }],
    },
  ];
  const long = "DECEPTIVE PRACTICE INVOLVING FINANCIAL IDENTITY THEFT OVER THREE HUNDRED DOLLARS";
  await stub(page, { statistics: () => [{ Primary_Ty: long, count: 2010, arrests: 412, share: 20.49 }, { Primary_Ty: "BATTERY", count: 12345, arrests: 2604, share: 21.09 }], model: [] });
  await seedCredential(page);
  await page.addInitScript(({ key, map, surfaces }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({
      id: "containers", savedAt: new Date().toISOString(), version: 1,
      definition: { title: "Containers", intent: "Help residents follow cases.", catalogs: ["chart"], map, surfaces,
        layout: { split: "row", parts: [
          { map: true, share: 65, controllers: [{ corner: "top-right", keys: ["legend-types", "top"] }] },
          { tabs: ["by-type", "chart", "count"], pane: { shown: "chart" }, share: 35 },
        ] } },
    }));
  }, { key, map: { portal: PORTAL, itemId: ITEM_ID }, surfaces });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?app=containers");

  // The pane shows the panel it is saved showing, its icon marked; the others' icons are on its rail, the Host's pick
  // where the surface has none.
  const rail = page.getByRole("navigation", { name: "Dock panels" }).filter({ visible: true });
  const shownPanes = page.locator(".workspace-pane-body").filter({ visible: true });
  await expect(shownPanes).toHaveCount(1);
  await expect(shownPanes).toHaveAccessibleName("Chart of types");
  await expect(shownPanes.locator(".workspace-panel canvas, .workspace-panel svg").first()).toBeVisible();
  // Its header closes the panel it shows; a pane has no tabs to close one by.
  await expect(shownPanes.getByRole("button", { name: "Close Chart of types" })).toBeVisible();
  // Right of the map, its rail is on its outer side, away from the map.
  expect((await rail.boundingBox())!.x).toBeGreaterThan((await shownPanes.boundingBox())!.x);
  const labels = (buttons: ReturnType<Page["locator"]>) => buttons.evaluateAll((each) => each.map((button) => button.getAttribute("aria-label")));
  expect(await labels(rail.getByRole("button"))).toEqual(["Cases by type", "Collapse Chart of types", "Type count"]);
  await expect(rail.getByRole("button", { name: "Chart of types" })).toHaveAttribute("aria-current", "true");
  await expect(page.locator(".dv-tab").filter({ hasText: "Cases by type" }), "a pane has no tabs").toBeHidden();
  await page.screenshot({ path: testInfo.outputPath("pane-1440x900.png") });
  // A click on another icon shows that one instead: always one, never none.
  await rail.getByRole("button", { name: "Cases by type" }).click();
  await expect(shownPanes).toHaveCount(1);
  await expect(shownPanes).toHaveAccessibleName("Cases by type");
  await expect(shownPanes.locator('.workspace-panel[data-panel="by-type"]')).toContainText("BATTERY");
  await rail.getByRole("button", { name: "Type count" }).click();
  await expect(shownPanes).toHaveAccessibleName("Type count");
  await expect(shownPanes.locator('.workspace-panel[data-panel="count"]')).toContainText("2 types");
  // A Stat's change and a Meter's share are worked out by the Host from the numbers bound, never written by a model.
  const counted = shownPanes.locator('.workspace-panel[data-panel="count"]');
  await expect(counted.locator(".a2ui-stat-change")).toHaveText("▲ +10,335 (+514.2%) over the first");
  await expect(counted.locator(".a2ui-stat-change")).toHaveClass(/a2ui-tone-danger/);
  const meter = counted.getByRole("meter", { name: "The first of the second" });
  await expect(meter).toHaveAttribute("aria-valuetext", "16.3%");
  const filled = await meter.locator(".a2ui-bar-track").evaluate((track) => Math.round(100 * track.querySelector(".a2ui-bar")!.getBoundingClientRect().width / track.getBoundingClientRect().width));
  expect(filled).toBe(16);
  await counted.screenshot({ path: testInfo.outputPath("stat-meter.png") });
  await expect(rail.getByRole("button", { name: "Type count" })).toHaveAttribute("aria-current", "true");
  // A click on the one shown collapses the pane to its rail, the map taking its room, and again expands it as it was.
  const mapWidth = async () => (await page.locator(".workspace-map").boundingBox())!.width;
  const wide = await mapWidth();
  await rail.getByRole("button", { name: "Collapse Type count" }).click();
  await expect(shownPanes).toHaveCount(0);
  await expect(rail.getByRole("button", { name: "Expand Type count" })).toHaveAttribute("aria-expanded", "false");
  await expect.poll(async () => (await page.locator(".workspace-pane").filter({ visible: true }).boundingBox())!.width).toBeLessThan(50);
  expect(await mapWidth()).toBeGreaterThan(wide + 300);
  await rail.getByRole("button", { name: "Expand Type count" }).click();
  await expect(shownPanes).toHaveAccessibleName("Type count");
  await expect.poll(mapWidth).toBeCloseTo(wide, 0);
  // Collapsed by its header's button, a click on another icon expands it showing that one.
  await shownPanes.getByRole("button", { name: "Collapse the dock" }).click();
  await expect(shownPanes).toHaveCount(0);
  await rail.getByRole("button", { name: "Cases by type" }).click();
  await expect(shownPanes).toHaveAccessibleName("Cases by type");
  await expect.poll(mapWidth).toBeCloseTo(wide, 0);
  await rail.getByRole("button", { name: "Type count" }).click();
  // An icon says its title on hover, as its accessible name does.
  await rail.getByRole("button", { name: "Chart of types" }).hover();
  await expect(page.getByRole("tooltip", { name: "Chart of types" })).toBeVisible();

  // The controller's surfaces opened with the app, folded to their icons, over the map: none takes room beside it.
  const controller = page.getByRole("toolbar", { name: "Launcher, top right" });
  await expect(controller.getByRole("button")).toHaveCount(2);
  expect(await labels(controller.getByRole("button"))).toEqual(["Types on the map", "Top types"]);
  const over = page.locator(".map-controller-panel");
  await expect(over).toHaveCount(0);
  const map = page.locator(".workspace-map");
  const before = (await map.boundingBox())!;
  await controller.getByRole("button", { name: "Types on the map" }).hover();
  await expect(page.getByRole("tooltip", { name: "Types on the map" })).toBeVisible();
  await controller.getByRole("button", { name: "Types on the map" }).click();
  await expect(over).toHaveCount(1);
  await expect(over).toHaveAccessibleName("Types on the map");
  await expect(over.locator('.workspace-panel[data-panel="legend-types"]')).toContainText("BATTERY");
  const box = (await over.boundingBox())!;
  expect(box.height, "as tall as what it holds: a title and two rows, the long one wrapped").toBeLessThan(220);
  expect(box.x >= before.x && box.x + box.width <= before.x + before.width + 1 && box.y + box.height <= before.y + before.height + 1, "it opens over the map").toBe(true);
  expect(await map.boundingBox(), "the map keeps its size").toEqual(before);
  await page.screenshot({ path: testInfo.outputPath("controller-1440x900.png") });
  // One at a time: another icon opens that one instead; its fold button, or its icon again, folds it back.
  await controller.getByRole("button", { name: "Top types" }).click();
  await expect(over).toHaveCount(1);
  await expect(over).toHaveAccessibleName("Top types");
  await expect(controller.getByRole("button", { name: "Top types" })).toHaveAttribute("aria-expanded", "true");
  // Given the same icon, the two are drawn with different ones.
  const glyphs = await controller.locator("svg path").evaluateAll((paths) => paths.map((path) => path.getAttribute("d")));
  expect(new Set(glyphs).size, "no two icons of a controller alike").toBe(2);
  // A long cell is cut on one line, not broken inside a word, and shows whole on hover.
  const cell = over.locator(".a2ui-cell").filter({ hasText: "DECEPTIVE" });
  const cut = await cell.evaluate((each) => ({ cut: each.scrollWidth > each.clientWidth, lines: Math.round(each.getBoundingClientRect().height / parseFloat(getComputedStyle(each).lineHeight)) }));
  expect(cut).toEqual({ cut: true, lines: 1 });
  await cell.hover();
  await expect(cell).toHaveAttribute("title", long);
  // Four columns fit the launcher's width, a long header wrapping, so none is out of sight to the side.
  const scroller = over.locator(".a2ui-table-scroll");
  expect(await scroller.evaluate((each) => each.scrollWidth - each.clientWidth), "no scrolling to the side").toBeLessThanOrEqual(0);
  const [inside, last] = [(await scroller.boundingBox())!, (await over.getByRole("columnheader", { name: "Share with an arrest (%)" }).boundingBox())!];
  expect(last.x + last.width, "the last column in sight").toBeLessThanOrEqual(inside.x + inside.width + 1);
  await expect(over.locator("td .a2ui-cell")).toContainText(["20.5"]);
  // The count's bars, before its numbers under its one heading, each as long as its value against the greatest.
  const bars = await over.locator(".a2ui-bar-track").evaluateAll((tracks) => tracks.map((track) => {
    const bar = track.querySelector(".a2ui-bar");
    return bar ? Math.round(100 * bar.getBoundingClientRect().width / track.getBoundingClientRect().width) : 0;
  }));
  expect(bars).toEqual([16, 100]);
  await page.screenshot({ path: testInfo.outputPath("controller-table-1440x900.png") });
  await expect(over.locator(".a2ui-cell").filter({ hasText: "BATTERY" }), "one shown whole needs no tip").not.toHaveAttribute("title");
  // A count is grouped, whatever its digits: 2,010 as 12,345.
  expect(await over.locator("td .a2ui-cell").allTextContents()).toEqual(expect.arrayContaining(["2,010", "12,345"]));
  // A column's tone is its row's, worked out by Arcade on that row.
  const shares = over.locator("tbody tr td:last-child");
  expect(await shares.evaluateAll((cells) => cells.map((each) => [each.textContent, each.className]))).toEqual([["20.5", "a2ui-tone-neutral"], ["21.1", "a2ui-tone-danger"]]);
  // A heading sorts the rows: up, down, then back to the query's order.
  const firsts = () => over.locator("tbody tr td:first-child .a2ui-cell").allTextContents();
  const cases = over.getByRole("columnheader", { name: "Cases", exact: true });
  await expect(cases).toHaveAttribute("aria-sort", "none");
  await cases.getByRole("button").click();
  await expect(cases).toHaveAttribute("aria-sort", "ascending");
  expect(await firsts()).toEqual([long, "BATTERY"]);
  await cases.getByRole("button").click();
  await expect(cases).toHaveAttribute("aria-sort", "descending");
  expect(await firsts()).toEqual(["BATTERY", long]);
  await expect(shares.first()).toHaveClass("a2ui-tone-danger");
  await over.getByRole("columnheader", { name: "Type", exact: true }).getByRole("button").click();
  await expect(cases).toHaveAttribute("aria-sort", "none");
  expect(await firsts()).toEqual(["BATTERY", long]);
  await over.getByRole("columnheader", { name: "Type", exact: true }).getByRole("button").click();
  await over.getByRole("columnheader", { name: "Type", exact: true }).getByRole("button").click();
  await expect(over.getByRole("columnheader", { name: "Type", exact: true })).toHaveAttribute("aria-sort", "none");
  expect(await firsts(), "back to the query's order").toEqual([long, "BATTERY"]);
  await over.getByRole("button", { name: "Fold Top types" }).click();
  await expect(over).toHaveCount(0);
  await expect(controller.getByRole("button")).toHaveCount(2);
  await controller.getByRole("button", { name: "Types on the map" }).click();
  await controller.getByRole("button", { name: "Types on the map" }).click();
  await expect(over).toHaveCount(0);
  expect(await map.boundingBox()).toEqual(before);
  // The pane still shows what the user chose.
  await expect(shownPanes).toHaveAccessibleName("Type count");
  // Closed by its header, the panel leaves the pane, which shows another; a controller's leaves the controller.
  await shownPanes.getByRole("button", { name: "Close Type count" }).click();
  await expect(rail.getByRole("button")).toHaveCount(2);
  await expect(rail.getByRole("button", { name: /Type count/ })).toHaveCount(0);
  await expect(shownPanes).toHaveCount(1);
  await controller.getByRole("button", { name: "Top types" }).click();
  await over.getByRole("button", { name: "Close Top types" }).click();
  await expect(over).toHaveCount(0);
  await expect(controller.getByRole("button")).toHaveCount(1);
  await expect(controller.getByRole("button", { name: "Types on the map" })).toBeVisible();

  // Design draws both as the app opens them; showing another panel of the pane, or opening a controller's, is no change.
  await page.goto("/build?app=containers");
  await expect(shownPanes).toHaveAccessibleName("Chart of types");
  await rail.getByRole("button", { name: "Type count" }).click();
  await expect(shownPanes).toHaveAccessibleName("Type count");
  await controller.getByRole("button", { name: "Top types" }).click();
  await expect(over.locator('.workspace-panel[data-panel="top"]')).toContainText("BATTERY");
  const save = page.getByRole("button", { name: /^Save \(/ });
  await expect(save).toBeDisabled();
  // Closed by the author's hand, in a controller or a pane, a surface is on demand, put back by hand.
  await over.getByRole("button", { name: "Close Top types" }).click();
  await shownPanes.getByRole("button", { name: "Close Type count" }).click();
  await expect(controller.getByRole("button")).toHaveCount(1);
  await expect(save).toBeEnabled();
  await openAppCard(page);
  await expect(cardLine(page)).toContainText("2 on demand");
  await expect(appCard(page).getByRole("button", { name: "Put back" })).toHaveCount(2);
});

test("docks at the app's edges run its full height, the left at its far left and the right between the map and the chat, drawn and dragged as any dock; one saved folded opens folded; a rail click collapses, expands or switches a dock; a bottom-center controller opens above its icons, clear of the map's own controls and the docks", async ({ page }, testInfo) => {
  const key = "agentic-workspace/app/edges";
  const query = (description: string) => [{ id: "d1", query: { layer: LAYER_ID, description, outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }], groupByFieldsForStatistics: ["Primary_Ty"] } }];
  const list = "row = Row([Text($Primary_Ty), Text($count)])\nroot = List(_template($/results/d1/rows, row))";
  const surfaces = [["types", "Cases by type"], ["fewest", "Fewest types"], ["top", "Top types"], ["where", "Where types are"]]
    .map(([each, title]) => ({ key: each, title, purpose: "Which types are most common.", mode: "live", data: query(title!), ui: list }));
  await stub(page, { statistics: () => [{ Primary_Ty: "ROBBERY", count: 2 }, { Primary_Ty: "BATTERY", count: 4 }], model: [] });
  await seedCredential(page);
  await page.addInitScript(({ key, map, surfaces }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({
      id: "edges", savedAt: new Date().toISOString(), version: 1,
      definition: { title: "Edges", intent: "Help residents follow cases.", map, surfaces,
        layout: { split: "row", parts: [
          { tabs: ["types", "fewest"], pane: { shown: "types" }, share: 25 },
          { map: true, controllers: [{ corner: "bottom-center", keys: ["where"] }], share: 50 },
          { tabs: ["top"], pane: { shown: "top", collapsed: true }, share: 25 },
        ] } },
    }));
  }, { key, map: { portal: PORTAL, itemId: ITEM_ID }, surfaces });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?app=edges");
  await page.getByRole("button", { name: "Ask about this map" }).click();

  const dock = (name: RegExp) => page.locator(".workspace-pane").filter({ visible: true }).filter({ has: page.getByRole("button", { name }) });
  const left = dock(/Cases by type|Fewest types/);
  const right = dock(/Top types/);
  await expect(left.locator('.workspace-panel[data-panel="types"]')).toContainText("BATTERY");
  const box = async (locator: ReturnType<Page["locator"]>) => (await locator.boundingBox())!;
  // Saved folded, the right dock of one opens as its rail; a click on its icon expands it.
  await expect(right.getByRole("button", { name: "Expand Top types" })).toHaveAttribute("aria-expanded", "false");
  await expect.poll(async () => (await box(right)).width).toBeLessThan(50);
  await right.getByRole("button", { name: "Expand Top types" }).click();
  await expect(right.locator('.workspace-panel[data-panel="top"]'), "a dock of one").toContainText("BATTERY");
  const [body, chat, map] = [await box(page.locator(".map-app-body")), await box(page.locator(".map-app-chat")), await box(page.locator(".workspace-map"))];
  // The left dock at the app's far left, full height; the right one between the map and the chat, never past it.
  const [leftBox, rightBox] = [await box(left), await box(right)];
  expect(leftBox.x).toBeCloseTo(body.x, 0);
  expect(leftBox.height).toBeCloseTo(body.height, 0);
  expect(map.x).toBeGreaterThanOrEqual(leftBox.x + leftBox.width - 1);
  expect(rightBox.x).toBeGreaterThanOrEqual(map.x + map.width - 1);
  expect(rightBox.x + rightBox.width).toBeLessThanOrEqual(chat.x + 1);
  expect(rightBox.height).toBeCloseTo(body.height, 0);
  await page.screenshot({ path: testInfo.outputPath("edges-1440x900.png") });
  // Dragged by its edge, as any dock is, it is wider and the map narrower.
  await page.mouse.move(leftBox.x + leftBox.width + 1, leftBox.y + leftBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(leftBox.x + leftBox.width + 81, leftBox.y + leftBox.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await box(left)).width).toBeGreaterThan(leftBox.width + 60);

  // A click on the shown panel's icon collapses the dock to its rail, and the map takes the room; again, it expands.
  const wide = (await box(page.locator(".workspace-map"))).width;
  await left.getByRole("button", { name: "Collapse Cases by type" }).click();
  await expect.poll(async () => (await box(left)).width).toBeLessThan(50);
  await expect.poll(async () => (await box(page.locator(".workspace-map"))).width).toBeGreaterThan(wide + 100);
  await left.getByRole("button", { name: "Expand Cases by type" }).click();
  await expect(left.locator('.workspace-panel[data-panel="types"]')).toBeVisible();
  // A click on another icon shows that one instead.
  await left.getByRole("button", { name: "Fewest types" }).click();
  await expect(left.getByRole("region", { name: "Fewest types" })).toBeVisible();
  await expect(left.locator('.workspace-panel[data-panel="fewest"]')).toContainText("ROBBERY");
  // Its header closes only the panel it shows.
  await expect(left.getByRole("button", { name: /^Close / })).toHaveCount(1);
  await expect(left.getByRole("button", { name: "Close Fewest types" })).toBeVisible();

  // The bottom-center controller: its icons centred at the map's foot, its panel opening above them.
  const controller = page.getByRole("toolbar", { name: "Launcher, bottom center" });
  const offCentre = async () => {
    const [bar, map] = [await box(controller), await box(page.locator(".workspace-map"))];
    return Math.abs(bar.x + bar.width / 2 - (map.x + map.width / 2));
  };
  await expect.poll(offCentre).toBeLessThanOrEqual(2);
  const bar = await box(controller);
  await controller.getByRole("button", { name: "Where types are" }).click();
  const over = page.locator(".map-controller-panel");
  await expect(over.locator('.workspace-panel[data-panel="where"]')).toContainText("BATTERY");
  const opened = await box(over);
  expect(opened.y + opened.height).toBeLessThanOrEqual(bar.y + 1);
  // Clear of the map's own controls and of the edge panes.
  const overlaps = (one: { x: number; y: number; width: number; height: number }, other: typeof one) =>
    one.x < other.x + other.width && other.x < one.x + one.width && one.y < other.y + other.height && other.y < one.y + one.height;
  const own = await page.locator(".esri-ui .esri-component").evaluateAll((nodes) => nodes
    .map((node) => node.getBoundingClientRect()).filter((rect) => rect.width > 0 && rect.height > 0)
    .map(({ x, y, width, height }) => ({ x, y, width, height })));
  expect(own.length).toBeGreaterThan(0);
  for (const control of own) {
    expect(overlaps(bar, control), "the controller clear of the map's own controls").toBe(false);
  }
  for (const pane of [await box(left), await box(right)]) {
    expect(overlaps(bar, pane) || overlaps(opened, pane), "the controller clear of the docks").toBe(false);
  }

  // The app's chat closes: the right dock is then at the screen's edge; opened, the chat is back.
  await page.getByRole("button", { name: "Close the conversation" }).click();
  await expect(page.locator(".map-app-chat")).toBeHidden();
  await expect.poll(async () => { const now = await box(right); return Math.round(now.x + now.width); }).toBe(Math.round(body.x + body.width));
  await page.getByRole("button", { name: "Ask about this map" }).click();
  await expect(page.getByRole("textbox", { name: "Ask about this map" })).toBeVisible();
});

test("the builder arranges surfaces into a new pane and a controller, saved as the app's layout; the app's assistant places answers into the controller and the pane", async ({ page }) => {
  const key = "agentic-workspace/app/placing";
  const byType = (description: string) => ({ layer: LAYER_ID, description, outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }], groupByFieldsForStatistics: ["Primary_Ty"] });
  const ui = "row = Row([Text($Primary_Ty), Text($count)])\nroot = List(_template($/results/r1/rows, row))";
  const surfaces = ["types", "fewest", "top", "where"].map((each) => ({ key: each, title: `Cases ${each}`, purpose: "Which types are most common.", mode: "live", data: [{ id: "d1", query: byType(each) }], ui: ui.replace("/results/r1/", "/results/d1/") }));
  const stubs = await stub(page, {
    statistics: () => [{ Primary_Ty: "ROBBERY", count: 2 }, { Primary_Ty: "BATTERY", count: 4 }],
    model: [
      { call: "arrangeSurfaces", args: { moves: [
        { surface: "types", at: { side: "right", of: "map", share: 35, pane: true } }, { surface: "fewest", at: { tabWith: "types" } },
        { surface: "top", at: { tabWith: "types" } }, { surface: "where", at: { controller: "bottom-right" } },
      ] } },
      { say: "The three breakdowns share a pane; the last opens from the map's corner." },
      // The app's assistant, after saving: one answer into the controller, one into the pane.
      { call: "queryFeatures", args: byType("Recount") },
      { call: "send_ui", args: { ui, say: "Recounted.", place: { key: "recount", title: "Recount", at: { controller: "bottom-right" } } } },
      { call: "queryFeatures", args: byType("Again") },
      { call: "send_ui", args: { ui, say: "Again, by type.", place: { key: "again", title: "Again by type", at: { tabWith: "fewest" } } } },
    ],
  });
  await seedCredential(page);
  await page.addInitScript(({ key, map, surfaces }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({
      id: "placing", savedAt: new Date().toISOString(), version: 1,
      definition: { title: "Placing", intent: "Help residents follow cases.", starters: ["Which type of case is most common?"], map, surfaces,
        layout: { split: "row", parts: [{ map: true, share: 60 }, { split: "column", share: 40, parts: [{ tabs: ["types"], share: 50 }, { tabs: ["fewest"], share: 50 }] }] } },
    }));
  }, { key, map: { portal: PORTAL, itemId: ITEM_ID }, surfaces });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/build?app=placing");
  await expect(page.getByRole("button", { name: /^Map: / })).toHaveAccessibleName(/^Map: (?!Loading|Could not load|Choose a map)/);
  const builder = page.locator(".builder-conversation");
  const ask = builder.getByRole("textbox", { name: "Ask the builder" });
  await ask.fill("Put the breakdowns together and keep the map large."); await ask.press("Enter");
  await expect(builder.getByText("The three breakdowns share a pane")).toBeVisible();
  // The change's card says, a row per surface, where each went, in words.
  const change = builder.locator('[data-surface="builder-change-1"]');
  await expect(change.getByText("Put back · On the map, bottom right", { exact: true })).toBeAttached();
  await expect(change.getByText("Moved · Right of the map, full height, in a dock with “Cases types”, “Cases top”", { exact: true })).toBeAttached();

  // Design draws them as arranged: a pane of three, and the fourth, on demand before, in a controller.
  const rail = page.getByRole("navigation", { name: "Dock panels" }).filter({ visible: true });
  await expect(rail.getByRole("button")).toHaveCount(3);
  const controller = page.getByRole("toolbar", { name: "Launcher, bottom right" });
  await expect(controller.getByRole("button", { name: "Cases where" })).toBeVisible();
  // Collapsed by the author's hand, it is saved as it was arranged: a fold is never the app's.
  await rail.getByRole("button", { name: /^Collapse / }).click();
  await expect(page.locator(".workspace-pane-body").filter({ visible: true })).toHaveCount(0);
  await page.getByRole("button", { name: /^Save \(/ }).click();
  const stored = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!).definition, key);
  expect(stored.layout).toEqual({ split: "row", parts: [
    { map: true, share: 65, controllers: [{ corner: "bottom-right", keys: ["where"] }] },
    { tabs: ["types", "fewest", "top"], pane: { shown: "types" }, share: 35 },
  ] });

  // The app: its assistant places one answer in the controller, which opens it over the map, and one in the pane, shown.
  await page.getByRole("link", { name: "Open saved app" }).click(); await page.reload();
  await expect(controller.getByRole("button")).toHaveCount(1);
  await page.getByRole("button", { name: "Ask about this map" }).click();
  await page.getByRole("textbox", { name: "Ask about this map" }).fill("Count them again, out of the way.");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(controller.getByRole("button")).toHaveCount(2);
  const over = page.locator(".map-controller-panel");
  await expect(over).toHaveAccessibleName("Recount");
  await expect(over.locator('.workspace-panel[data-panel="recount"]')).toContainText("BATTERY");
  await page.getByRole("textbox", { name: "Ask about this map" }).fill("And again, with the others.");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(rail.getByRole("button")).toHaveCount(4);
  await expect(page.locator(".workspace-pane-body").filter({ visible: true })).toHaveAccessibleName("Again by type");
  // What the model was told: the containers, and how to place into them.
  const told = JSON.stringify(stubs.modelRequests.at(-1)!.body.input);
  expect(told).toContain('launcher bottom-right(\\"where\\", \\"recount\\")');
  expect(JSON.stringify(stubs.modelRequests.at(-1)!.body)).toContain("A launcher ({controller: a corner, or");
});

/** The keys a stored layout opens. */
function layoutKeysOf(layout: unknown): string[] {
  const node = layout as { tabs?: string[]; parts?: unknown[] } | null;
  return !node ? [] : node.tabs ? [...node.tabs] : (node.parts ?? []).flatMap(layoutKeysOf);
}

test("map ideas support both typed references and a choice the builder takes up, asking the author's decisions on the Host's card", async ({ page }) => {
  const ideas = "Explore app ideas";
  const directions = [
    { title: "Community meeting prep", description: "Help residents discuss recorded incidents in their neighborhood.", shows: ["Incidents per type", "Incidents by year", "Incidents by hour", "Busiest blocks", "Arrest share"] },
    { title: "Reporter case lookup", description: "Let reporters find a report by number and locate it on the map.", shows: ["Latest reports"] },
  ];
  const stubs = await stub(page, { privateMap: true, model: [
    { call: "offerAppIdeas", args: { ideas: directions, question: "Which direction would you like to explore?" } },
    { say: "What would community workers want to look up in an individual report?" },
    { call: "askAuthor", args: { say: "Two things are yours to decide.", questions: [
      { question: "Who will open it first?", recommended: { title: "Residents", means: "Starters ask about their own neighborhood." }, others: [{ title: "Organizers", means: "Starters compare areas ahead of a meeting." }] },
      { question: "What should it open with?", recommended: { title: "Incidents by type", means: "A breakdown beside the map." }, others: [{ title: "Latest incidents", means: "A list of the newest records." }] },
    ] } },
    { say: "Planning it for residents." },
  ] });
  await seedCredential(page);
  await page.goto("/build");
  const preview = page.getByRole("region", { name: "Live", exact: true });
  const opening = page.locator('[data-surface="builder-0"]');
  const builder = page.getByRole("region", { name: "Build the app" });
  await expect(preview).toHaveCount(0);
  const choose = async (id: string) => {
    await page.getByRole("button", { name: /^Map: / }).click();
    const picker = page.getByRole("dialog");
    await picker.getByLabel("Web map item id").fill(id);
    await picker.getByRole("button", { name: "Open" }).click();
  };
  const basemap = page.getByRole("region", { name: "Default map" });
  await expect(basemap.locator("canvas").first()).toBeVisible();
  await expect(basemap.getByText("Natural Earth", { exact: false }).first()).toBeVisible();
  await choose(ITEM_ID);
  await expect(opening.getByRole("button")).toHaveText([ideas]);
  await choose(OTHER_ITEM_ID);
  await expect(page.getByRole("button", { name: /^Map: ChicagoCr without arrests/ })).toBeVisible();
  await expect(opening.getByRole("button")).toHaveText([ideas]);
  expect(stubs.modelRequests).toHaveLength(0);
  await opening.getByRole("button", { name: ideas, exact: true }).click();
  const choices = builder.locator('[data-surface="builder-1"]');
  await expect(choices.getByRole("button")).toHaveCount(2);
  // Each idea says what the app would open with beside its map.
  for (const { title, description, shows } of directions) {
    await expect(choices.getByRole("button", { name: title, exact: true })).toHaveAccessibleDescription(`${description} Shows: ${shows.join(" · ")}`);
    await expect(builder.getByText(description)).toHaveCount(1);
  }
  await expect(builder.locator(".chat-user")).toHaveText(ideas);
  await expect(opening).toHaveCount(0);
  expect(stubs.modelRequests).toHaveLength(1);
  const brainstorm = stubs.modelRequests[0]!.body;
  expect(brainstorm.tools?.map(tool => tool.name)).toEqual(["offerAppIdeas"]);
  const metadata = JSON.stringify(brainstorm.input);
  for (const value of ["ChicagoCr without arrests", "Explore reported incidents by type and year.", "Primary_Ty", "point"]) expect(metadata).toContain(value);
  expect(metadata).not.toContain("Arrest"); // This field belongs to the previous map.
  expect(metadata).not.toContain("HY290547"); // Never a feature row.
  await expect(preview).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Save \(/ })).toBeDisabled();
  const input = builder.getByRole("textbox", { name: "Ask the builder" });
  await input.fill("The second idea, but for community workers."); await input.press("Enter");
  await expect(builder.getByText(/^What would community workers/)).toBeVisible();
  const followup = JSON.stringify(stubs.modelRequests[1]!.body.input);
  directions.forEach(({ title, description, shows }, i) => expect(followup).toContain(`${i + 1}. ${title}: ${description} Shows: ${shows.join(" · ")}`));
  expect(stubs.modelRequests[1]!.body.tools?.some(tool => tool.name === "writeApp")).toBe(true);

  const first = choices.getByRole("button", { name: directions[0]!.title, exact: true });
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: viewport.height });
  await choices.getByRole("button", { name: directions[1]!.title }).click({ trial: true }); // The last choice remains reachable without unfolding.
  await first.press("Enter");
  await expect(builder.getByText("Two things are yours to decide.")).toBeVisible();
  const asked = builder.locator('[data-surface="builder-3"]');
  await expect(asked.getByText("Who will open it first?")).toBeVisible();
  await expect(asked.getByRole("button", { name: "Residents (recommended)", exact: true })).toHaveAccessibleDescription("Starters ask about their own neighborhood.");
  await expect(builder.locator(".chat-user").last()).toHaveText(directions[0]!.title);
  const selection = stubs.modelRequests[2]!.body;
  expect(selection.tools?.some(tool => tool.name === "writeApp")).toBe(true); // A choice is the author's answer to the one builder.
  expect(JSON.stringify(selection.input)).toContain(`1. ${directions[0]!.title}: ${directions[0]!.description}`);
  await expect(preview).toHaveCount(0);
  await page.setViewportSize(viewport);
  // Other… is the author's own words: the composer, with no model.
  await asked.getByRole("button", { name: "Other…" }).click();
  await expect(input).toBeFocused();
  const send = asked.getByRole("button", { name: "Send answers" });
  await asked.getByRole("button", { name: "Organizers", exact: true }).click();
  await expect(asked.getByText("Your answer: Organizers")).toBeVisible();
  await expect(send).toBeDisabled();
  await asked.getByRole("button", { name: "Incidents by type (recommended)", exact: true }).click();
  expect(stubs.modelRequests).toHaveLength(3);
  await send.click();
  await expect(builder.locator(".chat-user").last()).toHaveText("Who will open it first? Organizers\nWhat should it open with? Incidents by type");
  await expect(builder.getByText("Planning it for residents.")).toBeVisible();
  expect(stubs.modelRequests).toHaveLength(4);
  await expect(asked.getByRole("button", { name: "Residents (recommended)", exact: true })).toBeDisabled();
  await choose(ITEM_ID);
  await expect(first).toBeDisabled();
  expect(stubs.modelRequests).toHaveLength(4);
});

test("an idea leads to a plan the Host draws; a typed change is a new plan, the old one no longer builds; the author edits it by hand with no model; Build this writes the plan's surfaces where it put them, Undo takes it back, Build this again, and Save keeps it", async ({ page }) => {
  const direction = { title: "Patrol overview", description: "Help officers see what is reported and where.", shows: ["Cases per type", "Cases by year"] };
  const basis = [{ layer: LAYER_ID, field: "Primary_Ty" }];
  const two = [{ name: "Types", shows: "Cases per type", basis }, { name: "Years", shows: "Cases by year", at: { side: "bottom", of: "Types" }, basis }];
  const three = [...two, { name: "Arrests", shows: "Cases with an arrest", at: { controller: "top-right" }, basis }];
  const planned = (surfaces: typeof three, say: string): Step => ({ call: "proposePlan", args: { intent: "Officers see what is reported and where.", starters: ["Which type of case is most common?"], surfaces, say } });
  const write: Step = { call: "writeApp", args: { title: "Patrol overview", intent: "Help officers see what is reported, when and where.", catalogs: [], starters: ["Which type of case is most common?"],
    surfaces: three.map(({ name, shows }) => ({ name, instructions: shows })), say: "Built from the plan." } };
  const made = (key: string, title: string): Step => ({ call: "send_ui", args: { data: [{ query: { layer: LAYER_ID, description: title, outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }], groupByFieldsForStatistics: ["Primary_Ty"] } }],
    ui: "row = Row([Text($Primary_Ty), Text($count)])\nroot = List(_template($/results/d1/rows, row))", key, title, purpose: title } });
  const surfaces = [made("types", "Cases per type"), made("years", "Cases by year"), made("arrests", "Cases with an arrest")];
  const stubs = await stub(page, { statistics: () => [{ Primary_Ty: "ROBBERY", count: 2 }, { Primary_Ty: "BATTERY", count: 4 }], model: [
    { call: "offerAppIdeas", args: { ideas: [direction], question: "Which direction?" } },
    { call: "getFieldValues", args: { fields: [{ layer: LAYER_ID, field: "Primary_Ty" }] } },
    planned(two, "Two views, one below the other."),
    planned(three, "Arrests added, in a corner of the map."),
    // Built, its one round on what the app's surfaces let its users do is done without; built again, it is not advised again.
    write, ...surfaces, { call: "declineInteractions", args: { declined: ["find", "narrow", "inspect", "orient"].map((kind) => ({ kind, why: "officers read the counts." })) } }, write, ...surfaces,
  ] });
  await seedCredential(page);
  await page.goto("/build");
  const builder = page.getByRole("region", { name: "Build the app" });
  await page.getByRole("button", { name: /^Map: / }).click();
  await page.getByRole("dialog").getByLabel("Web map item id").fill(ITEM_ID);
  await page.getByRole("dialog").getByRole("button", { name: "Open" }).click();
  await builder.getByRole("button", { name: "Explore app ideas", exact: true }).click();
  await builder.locator('[data-surface="builder-1"]').getByRole("button", { name: direction.title, exact: true }).click();

  // The idea leads to a plan: what it is for, each surface, what it shows and where it sits, the starters; nothing written.
  const first = builder.locator('[data-surface="builder-2"]');
  await expect(first.getByText("Two views, one below the other.")).toHaveCount(0);
  await expect(builder.getByText("Two views, one below the other.")).toBeVisible();
  await expect(first.getByText("Right of the map, above “Years”", { exact: true })).toBeVisible();
  await expect(first.getByText("Right of the map, below “Types”", { exact: true })).toBeVisible();
  await expect(first.getByText("50%", { exact: false }), "the layout is the builder's, not the author's").toHaveCount(0);
  // Under each surface, what it rests on, drawn by the Host from the read: how many values the field holds, the most
  // common with their counts.
  await expect(first.getByText("Data: Primary_Ty, 2 values: ROBBERY 2 · BATTERY 4", { exact: true })).toHaveCount(2);
  const save = page.getByRole("button", { name: /^Save \(/ });
  await expect(save).toBeDisabled();

  // A typed change is answered with a new plan, which keeps what was not asked to change; the first no longer builds.
  const input = builder.getByRole("textbox", { name: "Ask the builder" });
  await input.fill("Also show arrests, out of the way."); await input.press("Enter");
  const second = builder.locator('[data-surface="builder-3"]');
  await expect(second.getByText("On the map, top right", { exact: true })).toBeVisible();
  await expect(first.getByRole("button", { name: "Build this" })).toBeDisabled();
  expect(JSON.stringify(stubs.modelRequests[3]!.body.input), "the revision sees the plan it revises").toContain("Plan p2 (shown with a Build this button; not built)");

  // Edited by hand, with no model: a surface left out and put back, the starters rewritten on the card.
  const asked = stubs.modelRequests.length;
  await second.getByRole("button", { name: "Leave out", exact: true }).nth(2).click();
  await expect(second.getByText("On the map, top right", { exact: true })).toHaveCount(0);
  await expect(second.getByText("Left out", { exact: true })).toBeVisible();
  await second.getByRole("button", { name: "Put back", exact: true }).click();
  await expect(second.getByText("On the map, top right", { exact: true })).toBeVisible();
  await second.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(second.getByRole("textbox", { name: "Starter 1" })).toHaveValue("Which type of case is most common?");
  await second.getByRole("textbox", { name: "Starter 2" }).fill("Where were most arrests made?");
  await second.getByRole("button", { name: "Use these", exact: true }).click();
  await expect(second.getByText("Where were most arrests made?", { exact: true })).toBeVisible();
  expect(stubs.modelRequests).toHaveLength(asked);

  // Built: the plan as the author left it, its surfaces where it put them, as one change; the builder is told the edit.
  await second.getByRole("button", { name: "Build this" }).click();
  await expect(builder.getByText("Built from the plan.")).toBeVisible();
  expect(JSON.stringify(stubs.modelRequests[asked]!.body.input)).toContain("the author edited p3 into it by hand: rewrote the starters");
  await expect(second.getByRole("button", { name: "Leave out", exact: true }).first()).toBeDisabled();
  const design = page.getByRole("region", { name: "Design", exact: true });
  await expect(design.locator('.workspace-panel[data-panel="types"]')).toContainText("BATTERY");
  await expect(page.getByRole("toolbar", { name: "Launcher, top right" }).getByRole("button")).toHaveCount(1);
  await expect(second.getByRole("button", { name: "Build this" })).toBeDisabled();
  await expect(save).toBeEnabled();
  // A panel's overlay out of place, as for a moment while the panels are laid out, never makes the page scroll.
  expect(await page.evaluate(() => {
    const overlay = document.querySelector<HTMLElement>(".dv-render-overlay")!, was = overlay.style.cssText;
    Object.assign(overlay.style, { top: "2000px", left: "2000px" });
    const page = [document.scrollingElement!.scrollWidth - innerWidth, document.scrollingElement!.scrollHeight - innerHeight];
    overlay.style.cssText = was;
    return page;
  }), "the page has nothing to scroll").toEqual([0, 0]);

  // Undone, the plan builds again; saved, the app is the plan's.
  await builder.locator('[data-surface="builder-change-1"]').getByRole("button", { name: "Undo" }).click();
  await expect(save).toBeDisabled();
  await second.getByRole("button", { name: "Build this" }).click();
  await expect(design.locator('.workspace-panel[data-panel="years"]')).toContainText("BATTERY");
  await save.click();
  // Saved: the app's address is its own, Save has nothing to do and its dot is gone, and the saved app opens.
  await expect(page).toHaveURL(/\/build\?app=[^&]+$/);
  await expect(save).toHaveAccessibleName("Save (Saved)");
  await expect(save).toBeDisabled();
  await expect(save.locator(".save-dot")).toBeHidden();
  await expect(page.getByRole("link", { name: "Open saved app" })).toHaveAttribute("href", /\?app=/);
  const stored = await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("agentic-workspace/app/")).map((key) => JSON.parse(localStorage.getItem(key)!).definition));
  expect(stored).toHaveLength(1);
  expect(stored[0].surfaces.map((surface: { key: string }) => surface.key)).toEqual(["types", "years", "arrests"]);
  expect(stored[0].layout.controllers ?? stored[0].layout.parts?.[0]?.controllers).toEqual([{ corner: "top-right", keys: ["arrests"] }]);
});

test("a draft is planned, then written whole when the author builds the plan, and opens in Design at once, its surface made into it; its change folds with its Undo in sight; Live puts the builder's chat away, a builder write is shown in Design and the next Live run starts afresh, Undo removes the draft, and a different map must be kept or rewritten", async ({ page }) => {
  const longPurpose = "Help officers find cases by type and place. ".repeat(32).trim();
  const byType = { layer: LAYER_ID, description: "Cases per type", outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }], groupByFieldsForStatistics: ["Primary_Ty"] };
  // The surface agent, making the surface the app opens with; on the other map, from its layer.
  const typesMade = (layer = LAYER_ID): Step => ({ call: "send_ui", args: { data: [{ query: { ...byType, layer } }], ui: "row = Row([Text($Primary_Ty), Text($count)])\nroot = List(_template($/results/d1/rows, row))", key: "types", title: "Cases per type", purpose: "Which types of case are most common." } });
  const write = (intent: string, say: string): Step => ({ call: "writeApp", args: { title: "Case finder", intent, catalogs: [], starters: ["Which type of case is most common?"], surfaces: [{ name: "Types", instructions: "How many cases there are of each type." }], say } });
  const doneWithout: Step = { call: "declineInteractions", args: { declined: ["find", "narrow", "inspect", "orient"].map((kind) => ({ kind, why: "officers read the counts." })) } };
  const plan: Step = { call: "proposePlan", args: { intent: "Officers find cases by type and place.", starters: ["Which type of case is most common?"], surfaces: [{ name: "Types", shows: "Cases per type", basis: [{ layer: LAYER_ID, field: "Primary_Ty" }] }], say: "Here is a plan." } };
  const stubs = await stub(page, {
    statistics: () => [{ Primary_Ty: "ROBBERY", count: 2 }, { Primary_Ty: "BATTERY", count: 4 }],
    model: [
      { call: "getFieldValues", args: { fields: [{ layer: LAYER_ID, field: "Primary_Ty" }] } }, plan,
      // Each conversation's one round on what the app's surfaces let its users do, done without.
      write(longPurpose, "Here is a draft."), typesMade(), doneWithout,
      { call: "setLayerFilter", args: { layer: LAYER_ID, where: "Arrest = 'TRUE'" } },
      { say: "Only arrests are drawn now." },
      { call: "setGuidance", args: { guidance: "Give short answers." } }, { say: "Updated the answer preference." },
      { say: "Nothing is filtered." },
      write("Help officers find cases by type and place.", "Written again."), typesMade(),
      write("Help officers find cases by type and place.", "For this map."), typesMade("ChicagoCr_other"), doneWithout,
    ],
  });
  await seedCredential(page);
  await page.goto("/build");

  const opening = page.locator('[data-surface="builder-0"]');
  await expect(opening.getByRole("button")).toHaveText(["Choose a map"]);
  expect(stubs.modelRequests).toEqual([]);

  await opening.getByRole("button", { name: "Choose a map", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Choose a web map" });
  await picker.getByLabel("Web map item id").fill(ITEM_ID);
  await picker.getByRole("button", { name: "Open" }).click();
  await expect(opening.getByRole("button", { name: "Explore app ideas" })).toBeEnabled();
  const preview = page.getByRole("region", { name: "Live", exact: true });
  const design = page.getByRole("region", { name: "Design", exact: true });
  await expect(preview).toHaveCount(0);
  const browsing = page.getByRole("region", { name: "Selected map", exact: true });
  const mapSurface = browsing.locator(".esri-view-surface");
  await expect(mapSurface).toBeVisible();
  const sameView = await mapSurface.elementHandle();
  const itemReads = () => stubs.requests.filter((r) => r.url.includes(`/content/items/${ITEM_ID}/data`)).length;
  const beforeWrite = itemReads();
  await expect(browsing.getByRole("textbox")).toHaveCount(0);
  const save = page.getByRole("button", { name: /^Save \(/ });
  await expect(save).toBeDisabled();

  const edit = page.getByRole("textbox", { name: "Ask the builder" });
  const request = "Draft an app for officers to find cases by type and place.";
  await edit.fill(request); await edit.press("Enter");
  // Planned first: the Host's card says what will be built, and nothing is written until the author builds it.
  await expect(page.getByText("Here is a plan.")).toBeVisible();
  const planned = page.locator('[data-surface="builder-1"]');
  await expect(planned.getByText("Cases per type")).toBeVisible();
  await expect(save).toBeDisabled();
  // Started: the opening goes; the map is changed from the header.
  await expect(opening).toHaveCount(0);
  expect(JSON.stringify(stubs.modelRequests[0]!.body.input)).toContain(`The author says: ${request}`);
  await planned.getByRole("button", { name: "Build this" }).click();
  await expect(page.getByText("Here is a draft.")).toBeVisible();
  expect(stubs.modelRequests, "the read's, the plan's, the builder's, the app's assistant's making its surface, and the builder's round").toHaveLength(5);
  expect(JSON.stringify(stubs.modelRequests[2]!.body.input)).toContain("The author says: Build this");

  // Written, with nothing to apply: Design shows it with the surface, on the map already opened for browsing; Save is the confirmation.
  const tryApp = preview.getByRole("textbox", { name: "Ask about this map" });
  await expect(design.locator('.workspace-panel[data-panel="types"]')).toContainText("BATTERY");
  await expect(design.getByRole("textbox", { name: "Ask about this map" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Apply/ })).toHaveCount(0);
  expect(await sameView!.evaluate((element) => element.isConnected)).toBe(true);
  expect(itemReads(), "Design reuses the map already opened for browsing").toBe(beforeWrite);
  await expect(appCard(page)).toContainText(longPurpose);
  await expect(save).toBeEnabled();

  // The write's change is the card that drew its surface as it was made: the row the Host set once its making ended,
  // which shows the surface in Design, with no model: already in view, it is marked a moment, so the click answers.
  const change = page.locator('[data-surface="builder-change-1"]');
  const built = change.getByRole("button", { name: "Cases per type", exact: true });
  await expect(built).toContainText(/Made\s*Right of the map/);
  const types = design.locator('.workspace-panel[data-panel="types"]');
  await expect(types).toBeVisible();
  await built.click();
  await expect(types).toHaveClass(/workspace-panel-shown/);
  await expect(types).not.toHaveClass(/workspace-panel-shown/);
  expect(stubs.modelRequests).toHaveLength(5);

  // It is long: on a narrow screen it folds, its Undo still in sight.
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: 400, height: viewport.height });
  const fold = change.getByRole("button", { name: "Show details" });
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  await change.getByRole("button", { name: "Undo" }).click({ trial: true }); // Details never cover the action.
  await fold.click();
  await expect(change.getByText("What it is for", { exact: true })).toBeVisible();
  await change.getByRole("button", { name: "Hide details" }).click();
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  await page.setViewportSize(viewport);

  // The app, tried in Live: a filter on its map.
  const previewButton = page.getByRole("button", { name: "Live", exact: true });
  await previewButton.click();
  const starter = preview.getByRole("button", { name: "Which type of case is most common?" });
  await expect(starter).toBeVisible();
  await tryApp.fill("Only arrests.");
  await preview.getByRole("button", { name: "Send" }).click();
  await expect(starter).toHaveCount(0);
  await expect(preview.getByText("Only arrests are drawn now.")).toBeVisible();

  // Live puts the builder's chat away for the app's; turned off, it is back, and a builder write is shown in Design.
  await expect(page.locator(".builder-conversation")).toBeHidden();
  await expect(preview.locator(".map-app-chat")).toBeVisible();
  await previewButton.click();
  await expect(page.locator(".builder-conversation")).toBeVisible();
  await edit.fill("Use short answers."); await edit.press("Enter");
  await expect(page.getByText("Updated the answer preference.")).toBeVisible();
  await expect(design).toBeVisible();
  await expect(page.getByText("Only arrests are drawn now.")).toHaveCount(0);

  // Turned on again, Live starts afresh from the draft: on the map as it opened, with nothing of the run before.
  await previewButton.click();
  await expect(preview.locator('.chat-log > .chat-assistant [data-surface="turn-0"]')).toBeVisible();
  await expect(preview.locator(".chat-earlier")).toHaveCount(0);
  await expect(preview.getByText("Only arrests are drawn now.")).toHaveCount(0);
  await tryApp.fill("Anything filtered?");
  await preview.getByRole("button", { name: "Send" }).click();
  await expect(preview.getByText("Nothing is filtered.")).toBeVisible();
  const told = JSON.stringify(stubs.modelRequests[9]!.body.input);
  expect(told, "the filter the earlier conversation set is gone").toContain("no filter, every feature drawn.");
  expect(told, "the earlier conversation is not carried").not.toContain("Only arrests");

  // Undone, change by change, the app is gone: back to browsing the map, nothing to save.
  await previewButton.click();
  await page.locator('[data-surface="builder-change-2"]').getByRole("button", { name: "Undo" }).click();
  await change.getByRole("button", { name: "Undo" }).click();
  await expect(change.getByRole("button", { name: "Undone" })).toBeDisabled();
  await expect(appCard(page)).toHaveCount(0);
  await expect(preview).toHaveCount(0);
  await expect(browsing.locator(".esri-view-surface")).toBeVisible();
  await expect(save).toBeDisabled();
  expect(stubs.modelRequests, "Undo asks no model").toHaveLength(10);
  await edit.fill("Write it again."); await edit.press("Enter");
  await expect(page.getByText("Written again.")).toBeVisible();
  await expect(design.locator('.workspace-panel[data-panel="types"]')).toContainText("BATTERY");

  // Another map lacks a field: the Host asks whether to keep or rewrite.
  await page.getByRole("button", { name: /^Map: / }).click();
  await picker.getByLabel("Web map item id").fill(OTHER_ITEM_ID);
  await picker.getByRole("button", { name: "Open" }).click();
  const moved = page.locator('[data-surface="builder-map-1"]');
  await expect(moved.getByText("“ChicagoCr”: no Arrest.")).toBeVisible();
  await expect(cardLine(page)).toContainText("written for another map");
  await openAppCard(page);
  await expect(appCard(page).getByText("Written for another map: keep it for this one, or rewrite it, in the conversation.")).toBeVisible();
  await expect(save).toBeDisabled();
  await expect(preview).toHaveCount(0);
  await moved.getByRole("button", { name: "Keep it for this map" }).click();
  await expect(moved.getByRole("button", { name: "Kept" })).toBeDisabled();
  await expect(save).toBeEnabled();

  // A rewrite is a new conversation: the one before is folded above a divider and not carried; the app is the other map's until it is written again.
  await moved.getByRole("button", { name: "Rewrite for this map" }).click();
  const building = page.locator(".builder-conversation");
  await expect(building.getByText("For this map.", { exact: true })).toBeVisible();
  await expect(building.getByRole("separator")).toHaveText("The map changed. A new conversation starts here.");
  await expect(building.locator(".chat-earlier > details > summary")).toContainText("Before the map changed · 4 questions");
  const rewrite = JSON.stringify(stubs.modelRequests[12]!.body.input);
  expect(rewrite).toContain("The author says: Write this app again for this map.");
  expect(rewrite, "the conversation before is not carried").not.toContain(request);
  await expect(save).toBeEnabled();
});

test("an author changes an app from one selected answer, retries its question and keeps the preference after editing its purpose and reopening", async ({ page }) => {
  const title = "Record desk", intent = "Help a colleague look up records.", nextIntent = "Help the next shift check its records.";
  const question = "Which records should I look at?", guidance = "For review questions, offer a locate button for each record.";
  const key = "agentic-workspace/app/review";
  const listRecords: Step = { call: "queryFeatures", args: { layer: LAYER_ID, description: "Records to check", outFields: ["Case_Numbe"] } };
  const stubs = await stub(page, { model: [
    { say: "A previous, unrelated preview answer." },
    listRecords, saying(LIST, "These records can be located."),
    { call: "setGuidance", args: { guidance } }, { say: "Use this format for review questions." },
    listRecords, saying(LIST, "Review these records."),
    { call: "setIntent", args: { intent: nextIntent } }, { say: "Changed the purpose." },
    { say: "Opened again." },
  ] });
  await seedCredential(page);
  await page.addInitScript(({ key, title, intent, map }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({
      id: "review", savedAt: new Date().toISOString(), version: 1, definition: { title, intent, map, starters: ["Which type of case is most common?"] },
    }));
  }, { key, title, intent, map: { portal: PORTAL, itemId: ITEM_ID } });
  await page.goto("/build?app=review");
  const preview = page.locator(".builder-preview"), builder = page.locator(".builder-conversation");
  const previewAsk = preview.getByRole("textbox", { name: "Ask about this map" });
  const enterPreview = page.getByRole("button", { name: "Live", exact: true });
  await enterPreview.click();
  // Live: the app's chat open in place of the builder's.
  await expect(builder).toBeHidden();
  await expect(preview.locator(".map-app-chat")).toBeVisible();
  await previewAsk.fill("Unrelated question."); await previewAsk.press("Enter");
  await expect(preview.getByText("A previous, unrelated preview answer.")).toBeVisible();
  const quote = "Reference in Builder";
  const firstTurn = preview.getByRole("group", { name: "Q&A: Unrelated question.", exact: true });
  const bubble = firstTurn.locator(".chat-assistant");
  await expect(bubble.getByRole("button", { name: quote })).toHaveCount(0);
  await bubble.hover();
  await bubble.getByRole("button", { name: "Quote this answer" }).click();
  await expect(previewAsk).toBeFocused();
  const appReply = preview.getByRole("group", { name: "Replying to", exact: true });
  await expect(appReply).toContainText("A previous, unrelated preview answer.");
  // Referenced, the answer goes to the builder's composer, back in Design.
  await firstTurn.getByRole("button", { name: quote }).click();
  await expect(enterPreview).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("region", { name: "Design", exact: true })).toBeVisible();
  const reference = builder.getByRole("group", { name: "From preview" });
  await expect(reference).toContainText("A previous, unrelated preview answer.");
  const feedback = builder.getByRole("textbox", { name: "What should the app do differently?" });
  await expect(feedback).toBeFocused();
  await feedback.fill("Keep that presentation for future review questions.");
  await reference.getByRole("button", { name: "Remove reference" }).click();
  await expect(reference).toHaveCount(0);
  const draftInput = builder.getByRole("textbox", { name: "Ask the builder" });
  await expect(draftInput).toBeFocused();
  await expect(draftInput).toHaveValue("Keep that presentation for future review questions.");
  // Turned on again, a new run; an answer there is referenced in its place.
  await enterPreview.click();
  await expect(preview.getByText("A previous, unrelated preview answer.")).toHaveCount(0);
  await previewAsk.fill(question); await previewAsk.press("Enter");
  await expect(preview.getByText("These records can be located.")).toBeVisible();
  const turn = preview.getByRole("group", { name: "Q&A: " + question, exact: true });
  await expect(turn).toContainText("These records can be located.");
  const select = turn.getByRole("button", { name: quote });
  await expect(select).toHaveText(quote);
  await select.click();
  await expect(feedback).toBeFocused();
  expect(stubs.modelRequests).toHaveLength(3);
  await expect(reference).toContainText(question);
  await expect(reference).toContainText("These records can be located.");
  const editTitle = page.getByRole("textbox", { name: "App title" });
  await editTitle.fill("Different draft");
  await expect(builder.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
  await editTitle.fill(title);
  await feedback.press("Enter");
  // Written at once, as a change with an Undo, and shown in Design: the preview runs again under the new preference.
  const change = builder.locator('[data-surface="builder-change-1"]');
  await expect(change.getByText(guidance)).toBeVisible();
  await expect(builder.getByText("Use this format for review questions.")).toBeVisible();
  const selected = stubs.modelRequests[3]!;
  const input = JSON.stringify(selected.body.input);
  for (const included of [question, "These records can be located.", "queryFeatures: Result r1", "IconButton", "zoomTo"]) expect(input).toContain(included);
  // What a surface made from it would start from crossed with it: here its queries and ui, which hold nothing only that run had.
  expect(input).toContain("given that answer's queries and ui as a starting point");
  for (const omitted of ["Unrelated question.", "A previous, unrelated preview answer.", "HY288269"]) expect(input).not.toContain(omitted);
  expect(selected.body.tools?.map(tool => tool.name)).toContain("setGuidance");
  const save = page.getByRole("button", { name: /^Save \(/ });
  await expect(save).toBeEnabled();
  const undo = change.getByRole("button", { name: "Undo" });
  await editTitle.fill("Different draft");
  await expect(undo, "undone only while the app is as the change left it").toBeDisabled();
  await editTitle.fill(title);
  await expect(undo).toBeEnabled();
  await expect(appCard(page)).toContainText(intent);
  await expect(page.getByRole("region", { name: "Design", exact: true })).toBeVisible();
  await enterPreview.click();
  await expect(previewAsk).toHaveValue("");
  await expect(appReply).toHaveCount(0);
  await expect(preview.getByRole("button", { name: "Quote this answer" })).toHaveCount(0);
  await previewAsk.fill(question); await previewAsk.press("Enter");
  await expect(preview.getByText("Review these records.")).toBeVisible();
  expect(JSON.stringify(stubs.modelRequests[5]!.body.input)).toContain(guidance);
  expect(JSON.stringify(stubs.modelRequests[5]!.body.input)).not.toContain("These records can be located.");
  await enterPreview.click();
  const compose = builder.getByRole("textbox", { name: "Ask the builder" });
  await compose.fill("Only change who the app is for."); await compose.press("Enter");
  await expect(builder.getByText("Changed the purpose.")).toBeVisible();
  await save.click();
  await page.getByRole("link", { name: "Open saved app" }).click(); await page.reload();
  const stored = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!).definition, key);
  expect(stored).toEqual({ title, intent: nextIntent, guidance, map: { portal: PORTAL, itemId: ITEM_ID }, starters: ["Which type of case is most common?"] });
  await ask(page, "What is this app for?");
  await expect(page.getByText("Opened again.")).toBeVisible();
  const reopened = JSON.stringify(stubs.modelRequests[9]!.body.input);
  expect(reopened).toContain(nextIntent); expect(reopened).toContain(guidance);
  await expect(page.getByRole("button", { name: quote })).toHaveCount(0);
});

test("the builder's shell: Live puts the builder's chat away for the app's, which closes keeping its conversation; a referenced answer goes back to Design, in the builder's composer; a map is chosen in a modal of cards, a thumbnail drawn from an image fetched with the token in its header", async ({ page }) => {
  const key = "agentic-workspace/app/shell";
  const stubs = await stub(page, { model: [{ say: "Battery is the most common." }] });
  const refused: string[] = [], elsewhere: string[] = [];
  page.on("requestfailed", (request) => { refused.push(request.url()); });
  page.on("request", (request) => { if (request.url().startsWith(THUMBNAIL_ELSEWHERE)) elsewhere.push(request.url()); });
  await seedCredential(page);
  await page.addInitScript(({ key, map }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({
      id: "shell", savedAt: new Date().toISOString(), version: 1, definition: { title: "Case desk", intent: "Help residents follow cases.", map },
    }));
  }, { key, map: { portal: PORTAL, itemId: ITEM_ID } });
  await page.goto("/build?app=shell");
  const chip = page.getByRole("button", { name: /^Map: / });
  await expect(chip).toHaveAccessibleName("Map: ChicagoCr");

  // Saved and unchanged: Save is done, its state in its name and tooltip; the saved app opens.
  const save = page.getByRole("button", { name: /^Save \(/ });
  await expect(save).toHaveAccessibleName("Save (Saved)");
  await expect(save).toBeDisabled();
  await expect(page.getByRole("link", { name: "Open saved app" })).toHaveAttribute("href", /\?app=shell$/);
  const title = page.getByRole("textbox", { name: "App title" });
  await title.fill("Case desk, changed");
  await expect(save).toHaveAccessibleName("Save (Unsaved changes)");
  await expect(save).toHaveAttribute("title", "Unsaved changes");
  await expect(save.locator(".save-dot")).toBeVisible();
  const notYet = page.getByRole("link", { name: "Open saved app" });
  await expect(notYet).toHaveAttribute("aria-disabled", "true");
  await expect(notYet).toHaveAttribute("title", "Save first; the app opens as it was saved.");
  await title.fill("Case desk");
  await expect(save).toHaveAccessibleName("Save (Saved)");

  // Design, then Live: the builder's chat put away, the app's open in a new conversation.
  const live = page.getByRole("button", { name: "Live", exact: true });
  const builder = page.locator(".builder-conversation"), appChat = page.getByRole("complementary", { name: "Conversation" });
  await expect(live).toHaveAttribute("aria-pressed", "false");
  await expect(builder).toBeVisible();
  await expect(appChat).toBeHidden();
  await expect(page.getByRole("region", { name: "Build the app" }), "named apart from the app's own").toBeVisible();
  await live.click();
  await expect(live).toHaveAttribute("aria-pressed", "true");
  await expect(builder).toBeHidden();
  await expect(appChat).toBeVisible();
  const ask = appChat.getByRole("textbox", { name: "Ask about this map" });
  await ask.fill("Which type is most common?"); await ask.press("Enter");
  await expect(appChat.getByText("Battery is the most common.")).toBeVisible();
  // Closed, it keeps its conversation.
  await appChat.getByRole("button", { name: "Close the conversation" }).click();
  await expect(appChat).toBeHidden();
  await page.getByRole("button", { name: "Open the conversation" }).click();
  await expect(appChat.getByText("Battery is the most common.")).toBeVisible();

  // Referenced, the answer goes back to Design and the builder's composer.
  await appChat.getByRole("group", { name: "Q&A: Which type is most common?", exact: true }).getByRole("button", { name: "Reference in Builder" }).click();
  await expect(live).toHaveAttribute("aria-pressed", "false");
  await expect(builder).toBeVisible();
  await expect(builder.getByRole("group", { name: "From preview" })).toContainText("Battery is the most common.");
  await expect(builder.getByRole("textbox", { name: "What should the app do differently?" })).toBeFocused();
  await builder.getByRole("button", { name: "Remove reference" }).click();

  // The map modal: the author's maps as cards, newest first, the current one marked; focus held inside, then back on the chip.
  const picker = page.getByRole("dialog", { name: "Choose a web map" });
  await chip.click();
  await expect(picker).toBeVisible();
  await expect(picker.getByRole("searchbox", { name: "Search your web maps" })).toBeFocused();
  const cards = picker.locator(".map-card");
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0)).toContainText("ChicagoCr");
  await expect(cards.nth(0)).toHaveAttribute("aria-current", "true");
  await expect(cards.nth(0)).toContainText("Current map");
  await expect(cards.nth(1)).toContainText("ChicagoCr without arrests");
  await expect(cards.nth(1)).toContainText("Private");
  // The thumbnail is the image the header fetched, drawn from an object URL, asked as of when the item was modified, which the portal
  // does not redirect; the other card's is redirected, which is refused, the token followed nowhere: a placeholder.
  await expect(cards.nth(0).locator("img.map-card-thumbnail")).toHaveAttribute("src", /^blob:/);
  await expect(cards.nth(1).locator(".map-card-thumbnail.is-placeholder")).toHaveCount(1);
  const thumbnails = stubs.requests.filter((request) => request.url.startsWith(THUMBNAIL_URL));
  expect(thumbnails.length).toBeGreaterThan(0);
  for (const request of thumbnails) {
    expect(request.headers["x-esri-authorization"]).toBe(`Bearer ${STUB_TOKEN}`);
    expect(request.url).toBe(`${THUMBNAIL_URL}?v=${THUMBNAIL_MODIFIED}`);
  }
  await expect.poll(() => refused.filter((url) => url.includes("/info/thumbnail/other.png")).length, "asked, and its redirect refused").toBeGreaterThan(0);
  expect(elsewhere).toEqual([]);
  for (const request of stubs.requests) expect(request.url, "the token is never in a URL").not.toContain(STUB_TOKEN);
  await picker.getByRole("button", { name: "Close" }).focus();
  await page.keyboard.press("Shift+Tab");
  await expect(picker.getByRole("textbox", { name: "Web map item id" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(picker.getByRole("button", { name: "Close" })).toBeFocused();
  // Esc, a click outside and the close button each close it, giving focus back to the chip.
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await expect(chip).toBeFocused();
  await chip.click();
  await expect(picker).toBeVisible();
  await page.mouse.click(4, 4);
  await expect(picker).toHaveCount(0);
  await chip.click();
  await picker.getByRole("button", { name: "Close" }).click();
  await expect(picker).toHaveCount(0);
  await expect(chip).toBeFocused();
  // A card chooses its map.
  await chip.click();
  await picker.locator(".map-card", { hasText: "ChicagoCr without arrests" }).click();
  await expect(picker).toHaveCount(0);
  await expect(chip).toHaveAccessibleName("Map: ChicagoCr without arrests");
  expect(stubs.modelRequests, "only the app's answer asked a model").toHaveLength(1);
});
