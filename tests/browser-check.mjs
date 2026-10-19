// Run with Playwright MCP browser_run_code_unsafe's filename parameter.
// Requires the production preview at 127.0.0.1:4174. Uses synthetic local data only.
async (controlPage) => {
  // Isolate storage and native dialogs from the MCP-controlled tab.
  const context = await controlPage.context().browser().newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  const checks = [];
  const errors = [];
  const requests = [];
  const onError = (error) => errors.push(error.message);
  const onConsole = (message) => { if (["error", "warning"].includes(message.type())) errors.push(message.text()); };
  const onRequest = (request) => requests.push({ url: request.url(), type: request.resourceType() });
  page.on("pageerror", onError);
  page.on("console", onConsole);
  page.on("request", onRequest);
  const assert = (value, message) => { if (!value) throw new Error(message); };
  const assertRoute = async (path) => {
    await page.waitForURL((url) => url.pathname === path);
    await page.locator(path === "/builder" ? ".builder-page" : ".use-page").waitFor();
    assert(await page.locator(".builder-page, .use-page").count() === 1, "Both route pages mounted");
    const absent = path === "/builder" ? '.use-page, section[aria-label="对话填写记录"], .generated-form, .record-list' : '.builder-page, section[aria-label="对话生成定义"], .schema-inspector, .definition-editor';
    assert(await page.locator(absent).count() === 0, "Other route DOM was hidden instead of unmounted");
  };
  // Real navigation; each helper finishes on its named route.
  const goBuilder = async () => { await page.locator('nav[aria-label="工作区导航"]').getByRole("link", { name: "构建 Schema", exact: true }).click(); await assertRoute("/builder"); };
  const goApp = async () => { await page.locator('nav[aria-label="工作区导航"]').getByRole("link", { name: "使用 Schema", exact: true }).click(); await assertRoute("/app"); };
  // Read-only cross-page checks restore the caller's route; never inspect absent DOM.
  const onRoute = async (path, read) => {
    const previous = new URL(page.url()).pathname;
    if (previous !== path) await (path === "/builder" ? goBuilder() : goApp());
    else await assertRoute(path);
    try { return await read(); }
    finally { if (previous !== path) await (previous === "/builder" ? goBuilder() : goApp()); }
  };
  await context.route("**/*", (route) => new URL(route.request().url()).origin === "http://127.0.0.1:4174" ? route.continue() : route.abort());
  const inspector = page.locator("details.schema-inspector"), activeSchema = inspector.locator(".schema-active");
  const schemaProjection = ({ id, version, dataSchema, componentRefs, uiMessages }) => ({
    id, version, dataSchema, componentRefs,
    components: uiMessages.find((message) => "updateComponents" in message).updateComponents.components,
  });
  const readSchema = async () => onRoute("/builder", async () => ({
    id: await activeSchema.locator(".definition-key code").textContent(),
    version: (await activeSchema.locator(".definition-key span").first().textContent()).replace(/^版本\s*/, ""),
    dataSchema: JSON.parse(await activeSchema.locator(".schema-data-json").textContent()),
    componentRefs: await activeSchema.locator(".schema-components code").allTextContents(),
    components: JSON.parse(await activeSchema.locator(".schema-ui-json").textContent()),
  }));
  const inspectorOpen = () => onRoute("/builder", () => inspector.evaluate((node) => node.open));
  const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const count = () => onRoute("/app", () => page.getByLabel("已保存记录数").textContent());
  const save = () => page.getByRole("button", { name: "保存记录", exact: true }).click();
  const waitCount = (expected) => page.waitForFunction((expected) => document.querySelector('[aria-label="已保存记录数"]')?.textContent === String(expected), expected);
  // Fixture/manual switches finish on /app; cancellation must preserve its business state.
  const switchTo = async (name, accept) => {
    await goBuilder();
    page.once("dialog", (dialog) => accept ? dialog.accept() : dialog.dismiss());
    await page.getByRole("button", { name }).click();
    await assertRoute("/builder");
    await goApp();
  };
  try {
    await page.setViewportSize({ width: 1240, height: 900 });
    await page.goto("http://127.0.0.1:4174/builder");
    await assertRoute("/builder"); await goApp(); await waitCount(0); await goBuilder();
    checks.push("initial empty Host");

    assert(!(await inspectorOpen()), "Schema inspector did not start collapsed");
    const equipmentSchema = await readSchema();
    assert(equipmentSchema.id === "equipment-check" && equipmentSchema.version === "1", "Inspector does not show installed fixture");
    assert(await inspector.locator(".schema-pending .schema-data-json, .schema-pending .schema-ui-json").count() === 0, "Initial inspector manufactured a candidate");
    await page.waitForLoadState("networkidle");
    const beforeDisclosure = requests.length;
    const disclosure = inspector.locator(":scope > summary");
    assert((await disclosure.textContent()).includes("Schema 实时查看"), "Inspector title missing");
    await disclosure.focus(); await page.keyboard.press("Enter");
    assert(await inspectorOpen(), "Keyboard could not expand inspector");
    await page.keyboard.press("Enter");
    assert(!(await inspectorOpen()), "Keyboard could not collapse inspector");
    await page.keyboard.press("Enter");
    await activeSchema.locator("details.schema-ui > summary").click();
    assert(requests.length === beforeDisclosure && equal(await readSchema(), equipmentSchema), "Disclosure changed schema or made requests");
    checks.push("live schema inspector starts collapsed, toggles by keyboard and reads without requests");

    await goApp();
    await save();
    await page.getByRole("alert").waitFor();
    assert(await count() === "0", "Invalid empty submission wrote a record");
    checks.push("invalid submission rejected");

    await page.getByRole("textbox", { name: "设备名称", exact: true }).fill("压力泵 A-12");
    await page.getByRole("button", { name: "异常", exact: true }).click();
    await page.getByRole("textbox", { name: "异常说明（可选）", exact: true }).fill("接头需要复检");
    assert(await count() === "0", "Draft changes wrote a record");
    assert(await page.getByRole("button", { name: "异常", exact: true }).getAttribute("aria-pressed") === "true", "Choice was not selected");
    assert(equal(await readSchema(), equipmentSchema), "Manual form edits changed schema inspection");
    checks.push("real text and string-list choice bindings; draft isolation");

    await save();
    await waitCount(1);
    const equipmentRecord = await page.locator(".record-card").innerText();
    for (const text of ["压力泵 A-12", "异常", "接头需要复检"]) assert(equipmentRecord.includes(text), `Readback missing ${text}`);
    assert(await page.getByRole("textbox", { name: "设备名称", exact: true }).inputValue() === "", "Draft did not reset");
    assert((await page.locator(".generated-form").innerText()).includes("Host 已保存 1 条记录"), "Host projection was not refreshed");
    await page.locator(".receipt summary").click();
    assert((await page.locator(".receipt").innerText()).includes("equipment-check@1"), "Receipt lacks definition identity");
    assert(equal(await readSchema(), equipmentSchema), "Save changed schema inspection");
    checks.push("equipment create, receipt and authoritative readback");
    await page.screenshot({ path: ".playwright-mcp/stage1-desktop.png", fullPage: true });

    await page.getByRole("button", { name: "保存记录", exact: true }).dblclick();
    assert(await count() === "1", "Repeated empty clicks created records");
    checks.push("repeated clicks do not append an empty record");

    await page.getByRole("textbox", { name: "设备名称", exact: true }).fill("保留的未提交草稿");
    await switchTo(/^访谈记录 /, false);
    assert(await count() === "1", "Cancel switch lost records");
    assert(await page.getByRole("textbox", { name: "设备名称", exact: true }).inputValue() === "保留的未提交草稿", "Cancel switch lost draft");
    assert(equal(await readSchema(), equipmentSchema) && await inspectorOpen(), "Cancelled fixture switch changed inspector");
    checks.push("cancelled definition switch preserves state");

    await switchTo(/^访谈记录 /, true);
    await page.getByRole("textbox", { name: "受访者", exact: true }).waitFor();
    await waitCount(0);
    assert(await page.getByRole("textbox", { name: "设备名称", exact: true }).count() === 0, "Old form leaked into new instance");
    const interviewSchema = await readSchema();
    assert(!equal(interviewSchema, equipmentSchema) && await inspectorOpen(), "Accepted fixture switch did not update stable inspector");
    await save();
    assert(await count() === "0", "Interview required fields not enforced");
    await page.getByRole("textbox", { name: "受访者", exact: true }).fill("受访者甲");
    await page.getByRole("textbox", { name: "访谈主题", exact: true }).fill("现场记录流程");
    await page.getByRole("textbox", { name: "访谈摘要", exact: true }).fill("需要在保存后立即读回记录。");
    await save();
    await waitCount(1);
    assert((await page.locator(".record-card").innerText()).includes("需要在保存后立即读回记录。"), "Interview readback differs");
    checks.push("independent interview schema, required fields and readback");

    await goBuilder();
    await page.locator(".definition-editor summary").click();
    const editor = page.getByRole("textbox", { name: "定义 JSON", exact: true });
    const valid = JSON.parse(await editor.inputValue());
    assert(equal(await readSchema(), schemaProjection(valid)), "Installed schema/structure differs from loaded definition");
    await editor.fill("{");
    assert(equal(await readSchema(), interviewSchema), "Unsubmitted JSON editor buffer became installed schema");
    await page.getByRole("button", { name: "校验并载入定义", exact: true }).click();
    await page.locator(".load-error").waitFor();
    assert(equal(await readSchema(), interviewSchema) && await count() === "1", "Malformed JSON changed installed schema or records");
    const outOfScope = structuredClone(valid);
    outOfScope.componentRefs = outOfScope.componentRefs.filter((name) => name !== "Text");
    await editor.fill(JSON.stringify(outOfScope));
    await page.getByRole("button", { name: "校验并载入定义", exact: true }).click();
    await page.locator(".load-error").waitFor();
    assert(await count() === "1", "Invalid definition replaced Host state");
    assert((await onRoute("/app", () => page.locator(".record-card").innerText())).includes("受访者甲"), "Invalid definition lost record");
    assert(equal(await readSchema(), interviewSchema), "Rejected subset changed installed schema");
    checks.push("out-of-subset definition rejected atomically");

    const badBinding = structuredClone(valid);
    badBinding.uiMessages[1].updateComponents.components.find((component) => component.id === "participant").value.path = "/view/submissionId";
    await editor.fill(JSON.stringify(badBinding));
    await page.getByRole("button", { name: "校验并载入定义", exact: true }).click();
    assert(await count() === "1", "Illegal write binding replaced Host");
    assert((await page.locator(".load-error").innerText()).includes("/view"), "Missing projection boundary error");
    assert(equal(await readSchema(), interviewSchema), "Rejected binding changed installed schema");
    checks.push("input cannot bind to Host projection");

    const manualThird = JSON.parse(JSON.stringify(valid).replaceAll("participant", "contact").replaceAll("topic", "request").replaceAll("summary", "outcome"));
    manualThird.id = "followup-log";
    manualThird.version = "2";
    manualThird.uiMessages[0].createSurface.catalogId = "workspace/followup-log/2";
    for (const component of manualThird.uiMessages[1].updateComponents.components) {
      if (component.id === "heading") component.text = "工作跟进记录";
      if (component.id === "contact") component.label = "联系人";
      if (component.id === "request") component.label = "跟进主题";
      if (component.id === "outcome") component.label = "后续安排";
    }
    await editor.fill(JSON.stringify(manualThird));
    assert(equal(await readSchema(), interviewSchema), "Unsubmitted valid definition changed installed schema");
    await switchTo("校验并载入定义", false);
    assert(equal(await readSchema(), interviewSchema) && await count() === "1", "Cancelled manual load changed installed schema or records");
    await switchTo("校验并载入定义", true);
    await page.getByRole("textbox", { name: "联系人", exact: true }).waitFor();
    await waitCount(0);
    assert(equal(await readSchema(), schemaProjection(manualThird)) && await inspectorOpen(), "Accepted manual definition did not update stable inspector");
    await page.getByRole("textbox", { name: "联系人", exact: true }).fill("测试联系人");
    await page.getByRole("textbox", { name: "跟进主题", exact: true }).fill("定义之外的新字段组合");
    await page.getByRole("textbox", { name: "后续安排", exact: true }).fill("同一消费者处理");
    await save();
    await waitCount(1);
    assert((await page.locator(".record-card").innerText()).includes("同一消费者处理"), "Third manual definition failed");
    assert(equal(await readSchema(), schemaProjection(manualThird)), "Third-definition record changed schema");
    checks.push("third manually edited definition runs without fixture-name dispatch");

    await page.reload();
    await waitCount(0);
    await page.getByRole("textbox", { name: "设备名称", exact: true }).waitFor();
    assert(await page.evaluate(() => localStorage.length === 0 && sessionStorage.length === 0), "Unexpected persisted application state");
    assert(!(await inspectorOpen()) && equal(await readSchema(), equipmentSchema), "Reload persisted inspector state or replaced fixture schema");
    checks.push("reload clears memory; no browser storage");

    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await goBuilder();
    await disclosure.focus(); await page.keyboard.press("Enter");
    await activeSchema.locator("details.schema-ui > summary").click();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Builder overflows 390px");
    await goApp();
    await page.getByRole("textbox", { name: "设备名称", exact: true }).focus();
    await page.keyboard.type("keyboard draft");
    assert(await page.getByRole("textbox", { name: "设备名称", exact: true }).inputValue() === "keyboard draft", "Keyboard input failed");
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Horizontal overflow on mobile");
    assert(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches), "Reduced motion not active");
    await page.screenshot({ path: ".playwright-mcp/stage1-mobile.png", fullPage: true });
    checks.push("390px layout, keyboard input and reduced motion");

    assert(errors.length === 0, `Browser errors/warnings: ${errors.join("; ")}`);
    assert(requests.every((request) => new URL(request.url).origin === "http://127.0.0.1:4174"), "Unexpected external request");
    assert(!requests.some((request) => ["fetch", "xhr"].includes(request.type)), "Unexpected model/business request");
    checks.push("no page/console errors or external/model/business requests");
    await page.setViewportSize({ width: 1240, height: 900 });
    await page.emulateMedia({ reducedMotion: null });
    return { passed: checks.length, checks, requests: requests.length, errors };
  } finally {
    page.off("pageerror", onError);
    page.off("console", onConsole);
    page.off("request", onRequest);
    await context.close();
  }
}
