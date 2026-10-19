// Run with Playwright MCP browser_run_code_unsafe's filename parameter.
// Production preview only; synthetic credentials and intercepted HTTP, never a real model.
async (controlPage) => {
  const context = await controlPage.context().browser().newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  const origin = "http://127.0.0.1:4174";
  const baseURL = "https://aimodelsdev.arcgis.com/gpt-6-astra/openai/v1";
  const portal = "https://devext.arcgis.com";
  const token = "stage2-synthetic-token-NOT-A-REAL-CREDENTIAL";
  const checks = [], requests = [], unexpected = [], pageErrors = [], consoleMessages = [], routeErrors = [];
  const runs = new Map(), holds = new Map();
  let mode = "clarification";
  const assert = (value, message) => { if (!value) throw new Error(message); };
  const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const assertRoute = async (path) => {
    await page.waitForURL((url) => url.pathname === path);
    await page.locator(path === "/builder" ? ".builder-page" : ".use-page").waitFor();
    assert(await page.locator(".builder-page, .use-page").count() === 1, "Both route pages mounted");
    const absent = path === "/builder" ? '.use-page, section[aria-label="对话填写记录"], .generated-form, .record-list' : '.builder-page, section[aria-label="对话生成定义"], .schema-inspector, .definition-editor';
    assert(await page.locator(absent).count() === 0, "Other route DOM was hidden instead of unmounted");
  };
  // These helpers use real same-document navigation and finish on the named route.
  const goBuilder = async () => { await page.locator('nav[aria-label="工作区导航"]').getByRole("link", { name: "构建 Schema", exact: true }).click(); await assertRoute("/builder"); };
  const goApp = async () => { await page.locator('nav[aria-label="工作区导航"]').getByRole("link", { name: "使用 Schema", exact: true }).click(); await assertRoute("/app"); };
  // Read-only cross-page checks restore the caller's route, after mounting the owner.
  const onRoute = async (path, read) => {
    const previous = new URL(page.url()).pathname;
    if (previous !== path) await (path === "/builder" ? goBuilder() : goApp());
    else await assertRoute(path);
    try { return await read(); }
    finally { if (previous !== path) await (previous === "/builder" ? goBuilder() : goApp()); }
  };
  const wait = async (condition, label) => {
    const deadline = Date.now() + 15000;
    while (!condition()) {
      if (Date.now() > deadline) throw new Error(`Timed out: ${label}; route errors: ${routeErrors.join("; ")}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };
  const path = (path) => ({ path });
  const literal = '![resource](https://blocked-fixture.invalid/pixel) <img src="https://blocked-fixture.invalid/image" onerror="window.unexpectedExecution=1">';
  const definition = (identity, modified = false) => {
    const storage = modified ? ["常温", "冷藏", "液氮"] : ["常温", "冷藏", "冷冻"];
    const properties = {
      specimenCode: { type: "string", minLength: 1 },
      custodian: { type: "string", minLength: 1 },
      storageMode: { type: "string", enum: storage },
      ...(modified ? { handoffNote: { type: "string" } } : {}),
    };
    const fields = Object.keys(properties);
    const surfaceId = "specimen-handoff";
    return {
      id: identity.id, version: identity.version,
      dataSchema: { type: "object", additionalProperties: false, properties, required: ["specimenCode", "custodian", "storageMode"] },
      componentRefs: ["Column", "Row", "Text", "TextField", "ChoicePicker", "Button", "Divider"],
      uiMessages: [
        { version: "v0.9.1", createSurface: { surfaceId, catalogId: identity.catalogId, sendDataModel: true } },
        { version: "v0.9.1", updateComponents: { surfaceId, components: [
          { id: "root", component: "Column", children: ["heading", "identity-row", "divider", "storage", ...(modified ? ["note"] : []), "resource-note", "save", "status"] },
          { id: "heading", component: "Text", variant: "h2", text: "样品交接记录" },
          { id: "identity-row", component: "Row", children: ["code", "custodian"] },
          { id: "code", component: "TextField", label: "样品编号", variant: "shortText", value: path("/draft/specimenCode") },
          { id: "custodian", component: "TextField", label: "接收人", variant: "shortText", value: path("/draft/custodian") },
          { id: "divider", component: "Divider", axis: "horizontal" },
          { id: "storage", component: "ChoicePicker", label: "保存条件", variant: "mutuallyExclusive", displayStyle: "chips", value: path("/draft/storageMode"), options: storage.map((value) => ({ label: value, value })) },
          ...(modified ? [{ id: "note", component: "TextField", label: "交接备注（可选）", variant: "longText", value: path("/draft/handoffNote") }] : []),
          { id: "resource-note", component: "Text", text: literal, variant: "caption" },
          { id: "save", component: "Button", child: "save-label", variant: "primary", action: { event: { name: "record.create", context: {
            submissionId: path("/view/submissionId"),
            ...Object.fromEntries(fields.map((name) => [`field_${name}`, path(`/draft/${name}${name === "storageMode" ? "/0" : ""}`)])),
          } } } },
          { id: "save-label", component: "Text", text: "保存交接", variant: "caption" },
          { id: "status", component: "Text", text: path("/view/status"), variant: "body" },
        ] } },
        { version: "v0.9.1", updateDataModel: { surfaceId, path: "/draft", value: Object.fromEntries(fields.map((name) => [name, name === "storageMode" ? [] : ""])) } },
      ],
    };
  };
  const text = (value, id = "final-text") => ({ type: "message", id, status: "completed", role: "assistant", content: [{ type: "output_text", text: value, annotations: [] }] });
  const response = (output) => ({ object: "response", id: "synthetic-response", status: "completed", error: null, incomplete_details: null, output });
  const proposalOutput = (run, invalid = false) => {
    const candidate = definition(run.identity, run.mode === "modified");
    if (invalid) candidate.uiMessages[1].updateComponents.components.find((entry) => entry.id === "heading").variant = "body";
    if (run.mode === "echo-arguments") candidate.uiMessages[1].updateComponents.components.find((entry) => entry.id === "heading").text = token;
    const callId = `call-${run.identity.version}-${run.calls}`;
    const output = [
      { type: "reasoning", id: `reasoning-${callId}`, encrypted_content: `synthetic-ciphertext-${callId}`, summary: [] },
      text("正在校验候选定义。", `intermediate-${callId}`),
      { type: "function_call", id: `item-${callId}`, call_id: callId, name: run.mode === "unknown-tool" ? "execute" : "propose_definition", arguments: JSON.stringify(candidate), status: "completed" },
    ];
    run.outputs.push(output);
    run.callIds.push(callId);
    return response(output);
  };
  const release = (name) => { const entry = holds.get(name); assert(entry, `Missing held request ${name}`); holds.delete(name); entry(); };
  const hold = (name) => new Promise((resolve) => { holds.set(name, resolve); });
  const observe = (tab) => {
    tab.on("pageerror", (error) => pageErrors.push(error.message));
    tab.on("console", (message) => { if (["error", "warning"].includes(message.type())) consoleMessages.push(message.text()); });
  };
  observe(page); context.on("page", observe); // Includes the independent OAuth callback popup.
  const authorizations = new Map();
  let authSerial = 0, tokenExchanges = 0, malformedToken = false, tokenLifetime = 3600;
  const login = async (invalid = false, lifetime = 3600) => {
    malformedToken = invalid; tokenLifetime = lifetime;
    await page.getByRole("button", { name: /^(重新)?登录 ArcGIS$/ }).click();
    if (invalid) await page.locator(".connection-error").waitFor();
    else await page.getByRole("button", { name: "断开连接", exact: true }).waitFor();
  };
  const authRoute = async (route) => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== portal || !["/sharing/rest/oauth2/authorize", "/sharing/rest/oauth2/token"].includes(url.pathname)) return false;
    try {
      if (url.pathname.endsWith("/authorize")) {
        assert(request.method() === "GET" && request.isNavigationRequest(), "Authorize must be a popup navigation");
        assert(url.searchParams.get("client_id") === "HpuiPucqx1hl0T0P" && url.searchParams.get("response_type") === "code", "Wrong public client/flow");
        assert(url.searchParams.get("redirect_uri") === `${origin}/oauth-callback.html`, "Wrong exact callback");
        assert(url.searchParams.get("code_challenge_method") === "S256" && /^[A-Za-z0-9_-]{43}$/.test(url.searchParams.get("state")), "Missing PKCE/state");
        assert(!url.searchParams.has("client_secret") && !url.searchParams.has("access_token"), "Secret in authorize URL");
        const code = `SYNTHETIC-stage2-code-${++authSerial}`;
        authorizations.set(code, url.searchParams.get("code_challenge"));
        await route.fulfill({ status: 302, headers: { location: `${origin}/oauth-callback.html?${new URLSearchParams({ code, state: url.searchParams.get("state") })}`, "cache-control": "no-store" } });
      } else {
        const headers = { "access-control-allow-origin": origin, "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type" };
        if (request.method() === "OPTIONS") { await route.fulfill({ status: 204, headers }); return true; }
        assert(request.method() === "POST" && !url.search, "Token endpoint must be exact POST");
        const body = new URLSearchParams(request.postData()), auth = await request.allHeaders();
        assert(!auth.cookie && !auth.authorization && !auth.referer, "Token exchange sent cookie/auth/referrer");
        assert(body.get("client_id") === "HpuiPucqx1hl0T0P" && body.get("grant_type") === "authorization_code" && body.get("redirect_uri") === `${origin}/oauth-callback.html`, "Wrong token grant");
        assert(!body.has("client_secret") && !body.has("refresh_token"), "Unexpected secret/refresh grant");
        const challenge = authorizations.get(body.get("code"));
        assert(challenge, "Unknown or reused synthetic code"); authorizations.delete(body.get("code"));
        const digest = await page.evaluate(async (verifier) => {
          const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
          return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
        }, body.get("code_verifier"));
        assert(digest === challenge, "PKCE verifier mismatch"); tokenExchanges++;
        await route.fulfill({ status: 200, headers, contentType: "application/json", body: JSON.stringify({ access_token: malformedToken ? `${token} ` : token, expires_in: tokenLifetime, token_type: "bearer", refresh_token: "SYNTHETIC-unused-refresh" }) });
      }
    } catch (error) { routeErrors.push(error.message); await route.abort().catch(() => {}); }
    return true;
  };
  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = request.url();
    if (new URL(url).origin === origin) return route.continue();
    if (await authRoute(route)) return;
    if (url !== `${baseURL}/responses`) { unexpected.push(url); return route.abort(); }
    const headers = { "access-control-allow-origin": origin, "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type,x-esri-authorization" };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    try {
      assert(request.method() === "POST", "Fixture endpoint was not POST");
      const body = request.postDataJSON();
      const requestHeaders = await request.allHeaders();
      assert(requestHeaders["x-esri-authorization"] === `Bearer ${token}`, "Wrong ArcGIS auth header");
      assert(!requestHeaders.authorization && !requestHeaders.cookie && !requestHeaders.referer, "Unexpected authorization/cookie/referrer header");
      assert(body.model === "gpt-6-astra", "Wrong built-in model ID");
      assert(body.stream === false && body.store === false && body.parallel_tool_calls === false, "Wrong Responses flags");
      assert(equal(body.include, ["reasoning.encrypted_content"]), "Encrypted reasoning not requested");
      assert(!("messages" in body) && !("previous_response_id" in body) && !("conversation" in body), "Wrong API/history shape");
      assert(equal(body.tools.map((entry) => entry.name), ["propose_definition"]), "More than the proposal tool was bound");
      assert(!JSON.stringify(body).includes(token), "Credential entered request body");
      for (const secret of ["private-host-record-83", "private-draft-92", "sample-real-entry-71"]) assert(!JSON.stringify(body).includes(secret), "Active business data entered model request");
      const strings = [];
      const collect = (value) => {
        if (typeof value === "string") strings.push(value);
        else if (Array.isArray(value)) value.forEach(collect);
        else if (value && typeof value === "object") Object.values(value).forEach(collect);
      };
      collect(body.input);
      const match = strings.join("\n").match(/APP-ISSUED IDENTITY \(exact; never invent or reuse an old revision\): (\{[^\n]+\})/);
      assert(match, "App-issued identity missing from prompt");
      const identity = JSON.parse(match[1]);
      const key = `${identity.id}@${identity.version}`;
      let run = runs.get(key);
      if (!run) {
        run = { identity, mode, calls: 0, delivered: 0, outputs: [], callIds: [], firstBody: body };
        runs.set(key, run);
        assert(!body.input.some((entry) => ["reasoning", "function_call", "function_call_output"].includes(entry.type)), "Raw graph/reasoning leaked across user turns");
      }
      run.calls++;
      requests.push({ key, mode: run.mode, body });
      for (const output of run.outputs) {
        const index = body.input.findIndex((entry) => entry.id === output[0].id);
        assert(index >= 0 && equal(body.input.slice(index, index + output.length), output), "Responses output was not replayed exactly in order");
        assert(body.input.filter((entry) => entry.id === output[0].id).length === 1, "Duplicate replay");
      }
      const toolResults = body.input.filter((entry) => entry.type === "function_call_output");
      for (const callId of run.callIds) assert(toolResults.filter((entry) => entry.call_id === callId).length === 1, "call_id not associated with exactly one tool result");
      if (run.mode === "authentication") return route.fulfill({ status: 401, headers, contentType: "application/json", body: JSON.stringify({ error: { message: token } }) });
      if (run.mode === "invalid-json") return route.fulfill({ status: 200, headers, contentType: "application/json", body: "{" });
      let payload;
      if (run.mode === "echo-text") payload = response([text(token)]);
      else if (run.mode === "clarification") payload = response([text("请补充保存条件。已保存 100 条记录（合成假声明，不是执行证据）。")]);
      else if (run.mode === "incomplete") payload = { ...response([text("unfinished")]), status: "incomplete" };
      else if (run.calls === 1) payload = proposalOutput(run, run.mode === "correction" || run.mode === "unsafe-text");
      else if (run.mode === "final-error") payload = { error: { code: 500, message: token } };
      else if (run.mode === "correction" && run.calls === 2) {
        assert(JSON.parse(toolResults[0].output).code === "unsafe_text_variant", "Missing bounded rejection feedback");
        payload = proposalOutput(run);
      } else if (run.mode === "unsafe-text") {
        assert(JSON.parse(toolResults[0].output).ok === false, "Unsafe literal Text was accepted");
        payload = response([text("本轮没有合法候选，请修改要求。")]);
      } else {
        assert(JSON.parse(toolResults.at(-1).output).ok === true, "Expected valid proposal was rejected");
        payload = response([text("候选已通过本地校验；请审阅并确认启用，尚未保存记录。")]);
      }
      if (run.mode === "hold-proposal" && run.calls === 1) await hold("proposal");
      if (run.mode === "hold-final" && run.calls === 2) await hold("final");
      await route.fulfill({ status: 200, headers, contentType: "application/json", body: JSON.stringify(payload) }).catch((error) => {
        if (!run.mode.startsWith("hold-")) throw error;
      });
      run.delivered++;
    } catch (error) {
      routeErrors.push(error.message);
      await route.abort().catch(() => {});
    }
  });
  const inspector = page.locator("details.schema-inspector");
  const activeSchema = inspector.locator(".schema-active"), candidateSchema = inspector.locator(".schema-pending");
  const schemaProjection = ({ id, version, dataSchema, componentRefs, uiMessages }) => ({
    id, version, dataSchema, componentRefs,
    components: uiMessages.find((message) => "updateComponents" in message).updateComponents.components,
  });
  const readSchema = async (pane) => onRoute("/builder", async () => await pane.locator(".schema-data-json").count() ? {
    id: await pane.locator(".definition-key code").textContent(),
    version: (await pane.locator(".definition-key span").first().textContent()).replace(/^版本\s*/, ""),
    dataSchema: JSON.parse(await pane.locator(".schema-data-json").textContent()),
    componentRefs: await pane.locator(".schema-components code").allTextContents(),
    components: JSON.parse(await pane.locator(".schema-ui-json").textContent()),
  } : null);
  const assertNoCandidateSchema = async (label) => onRoute("/builder", async () => {
    assert(await candidateSchema.locator(".schema-data-json, .schema-ui-json").count() === 0, `${label}: stale/partial schema visible`);
  });
  const assertActiveSchema = async (expected, label) => onRoute("/builder", async () => {
    assert(equal(await readSchema(activeSchema), expected), `${label}: installed schema changed`);
    assert(await inspector.evaluate((node) => node.open), `${label}: inspector expansion lost`);
  });
  const openStructure = async (pane) => {
    const details = pane.locator("details.schema-ui");
    if (!(await details.evaluate((node) => node.open))) await details.locator("summary").click();
  };
  const textbox = (name) => page.getByRole("textbox", { name, exact: true });
  const requirement = () => textbox("描述需求");
  const pending = () => page.getByRole("button", { name: "确认并启用", exact: true });
  const readCandidate = async () => {
    const summary = page.locator('section[aria-label="对话生成定义"]').locator(".candidate-json summary");
    if (await summary.count() && !(await page.locator('section[aria-label="对话生成定义"]').locator(".candidate-json pre").isVisible())) await summary.click();
    return JSON.parse(await page.locator('section[aria-label="对话生成定义"]').locator(".candidate-json pre").textContent());
  };
  const waitCount = (expected) => page.waitForFunction((expected) => document.querySelector('[aria-label="已保存记录数"]')?.textContent === String(expected), expected);
  const newRequirement = async () => { await goBuilder(); await page.getByRole("button", { name: "开始新需求", exact: true }).click(); };
  const send = async (nextMode, content = "需要样品交接记录：样品编号、接收人和保存条件枚举。") => {
    await goBuilder();
    mode = nextMode;
    await requirement().fill(content);
    await page.getByRole("button", { name: "发送需求", exact: true }).click();
  };
  const settled = async () => {
    await assertRoute("/builder");
    await page.getByRole("button", { name: "停止生成", exact: true }).waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "发送需求", exact: true }).waitFor();
  };
  const confirm = async (accept) => {
    await goBuilder();
    page.once("dialog", (dialog) => accept ? dialog.accept() : dialog.dismiss());
    await pending().click();
    await assertRoute("/builder"); // Enabling a definition never navigates automatically.
  };
  const readRecords = () => onRoute("/app", () => page.locator(".record-card").textContent());
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${origin}/builder`);
    await assertRoute("/builder"); await goApp(); await waitCount(0); await goBuilder();
    assert(requests.length === 0, "Page load called model");
    assert(!(await inspector.evaluate((node) => node.open)), "Schema inspector did not start collapsed");
    const initialSchema = await readSchema(activeSchema);
    assert(initialSchema.id === "equipment-check" && initialSchema.version === "1", "Inspector does not show actual initial definition");
    await assertNoCandidateSchema("initial");
    const disclosure = inspector.locator(":scope > summary");
    await disclosure.focus(); await page.keyboard.press("Enter");
    await assertActiveSchema(initialSchema, "keyboard expand");
    await page.keyboard.press("Enter");
    assert(!(await inspector.evaluate((node) => node.open)), "Keyboard collapse failed");
    await page.keyboard.press("Enter");
    assert(requests.length === 0, "Schema disclosure called model");
    checks.push("schema inspector starts collapsed and keyboard disclosure adds no model calls");
    await goApp();
    await textbox("设备名称").fill("private-host-record-83");
    await page.getByRole("button", { name: "正常", exact: true }).click();
    await page.getByRole("button", { name: "保存记录", exact: true }).click();
    await waitCount(1);
    await textbox("设备名称").fill("private-draft-92");
    const oldRecord = await readRecords();
    await goBuilder();
    checks.push("manual load/save makes no model request");

    assert(await page.getByRole("combobox", { name: "模型", exact: true }).inputValue() === "gpt-6-astra", "Astra is not the default");
    assert(equal(await page.locator("#model-profile option").allTextContents(), ["GPT-6 Astra", "GPT-6 Sol"]), "Wrong built-in profiles");
    await login(true);
    assert(requests.length === 0 && await page.getByRole("button", { name: "发送需求", exact: true }).isDisabled(), "Malformed token response enabled sending");
    await login();
    assert(requests.length === 0, "Login called a model");
    checks.push("real local callback plus intercepted PKCE exchange; whitespace token rejected before model transport");
    await send("clarification");
    await page.locator('section[aria-label="对话生成定义"]').locator(".dialogue-transcript").getByText(/合成假声明/).waitFor();
    await settled();
    assert(await pending().count() === 0, "Plain text manufactured a candidate");
    assert(await readRecords() === oldRecord, "Text claim changed Host");
    await assertNoCandidateSchema("clarification");
    await assertActiveSchema(initialSchema, "clarification");
    checks.push("clarification and false success text do not create a candidate or records");

    await send("proposal");
    await pending().waitFor();
    const first = await readCandidate();
    assert(first.version === "2", "Completed clarification was not retained as an earlier turn");
    assert(await readRecords() === oldRecord, "Proposal changed active Host");
    assert(await onRoute("/app", () => textbox("设备名称").inputValue()) === "private-draft-92", "Proposal changed active draft");
    assert(await onRoute("/app", () => textbox("样品编号").count()) === 0, "Candidate preview created a live form");
    assert(equal(await readSchema(candidateSchema), schemaProjection(first)), "Inspector candidate schema/subset/structure differs from validated proposal");
    await assertActiveSchema(initialSchema, "proposal before confirmation");
    checks.push("real fetch/Responses/DeepAgents tool round creates only a frozen review candidate");
    await confirm(false);
    assert(await readRecords() === oldRecord, "Cancelled activation lost records");
    assert(await onRoute("/app", () => textbox("设备名称").inputValue()) === "private-draft-92", "Cancelled activation lost draft");
    assert(equal(await readCandidate(), first), "Cancelled activation changed candidate");
    assert(equal(await readSchema(candidateSchema), schemaProjection(first)), "Cancelled activation cleared inspector candidate");
    await assertActiveSchema(initialSchema, "cancelled candidate activation");
    await confirm(true);
    assert(await pending().count() === 0, "Activated candidate remained reusable");
    await goApp();
    await textbox("样品编号").waitFor();
    await waitCount(0);
    assert(await page.locator(".generated-form img, .generated-form script").count() === 0, "Literal text created executable/resource elements");
    assert((await page.locator(".generated-form").innerText()).includes(literal), "Plain variant did not display literal text");
    await assertActiveSchema(schemaProjection(first), "accepted candidate activation");
    await assertNoCandidateSchema("accepted candidate activation");
    checks.push("native confirmation cancel/accept, single activation and literal Text resource boundary");

    await page.getByRole("button", { name: "保存交接", exact: true }).click();
    await page.locator(".form-panel").getByRole("alert").waitFor();
    await waitCount(0);
    await textbox("样品编号").fill("sample-real-entry-71");
    await textbox("接收人").fill("接收人甲");
    await page.getByRole("button", { name: "冷藏", exact: true }).click();
    await page.getByRole("button", { name: "保存交接", exact: true }).click();
    await waitCount(1);
    assert((await page.locator(".record-card").innerText()).includes("冷藏"), "Enum did not save as scalar");
    assert((await page.locator(".receipt").textContent()).includes(`${first.id}@2`), "Generated identity missing from real receipt");
    const savedRecord = await readRecords();
    await assertActiveSchema(schemaProjection(first), "record save");
    checks.push("generated novel fields use original validation, record.create and authoritative readback");

    await send("modified", "把冷冻改成液氮，并增加可空的交接备注。其他字段保留。");
    await pending().waitFor();
    const modified = await readCandidate();
    assert(modified.id === first.id && modified.version === "3", "Modification identity/revision mismatch");
    assert(modified.dataSchema.properties.handoffNote && modified.dataSchema.properties.storageMode.enum.includes("液氮"), "Modified schema missing");
    assert(await readRecords() === savedRecord, "Modification changed active records");
    assert(equal(await readSchema(candidateSchema), schemaProjection(modified)), "Inspector missed modified fields/enum/structure");
    await assertActiveSchema(schemaProjection(first), "modified candidate before confirmation");
    const modifiedRun = runs.get(`${modified.id}@3`);
    assert(JSON.stringify(modifiedRun.firstBody).includes("READ-ONLY REFERENCE DEFINITION"), "Next turn lacks validated definition reference");
    assert(await page.locator('section[aria-label="对话生成定义"]').locator(".dialogue-transcript").evaluate((element) => element.scrollTop + element.clientHeight >= element.scrollHeight - 2), "Completed dialogue did not reveal the latest messages");
    await openStructure(activeSchema); await openStructure(candidateSchema);
    assert(await inspector.locator("img, script").count() === 0, "Inspector JSON created resource/executable elements");
    await page.screenshot({ path: ".playwright-mcp/stage2-desktop.png", fullPage: true });
    await confirm(true);
    await goApp();
    await textbox("交接备注（可选）").waitFor();
    await waitCount(0);
    await assertActiveSchema(schemaProjection(modified), "modified activation");
    await assertNoCandidateSchema("modified activation");
    await textbox("样品编号").fill("second-specimen");
    await textbox("接收人").fill("接收人乙");
    await page.getByRole("button", { name: "液氮", exact: true }).click();
    await page.getByRole("button", { name: "保存交接", exact: true }).click();
    await waitCount(1);
    const retainedRecord = await readRecords();
    await assertActiveSchema(schemaProjection(modified), "modified record save");
    checks.push("conversation revision changes enum/adds optional field without replay or business state leakage");

    for (const negative of ["authentication", "invalid-json", "incomplete", "echo-text", "echo-arguments", "unknown-tool", "final-error"]) {
      await newRequirement();
      const before = requests.length;
      await send(negative);
      const error = negative === "authentication" ? page.locator(".connection-error") : page.locator('section[aria-label="对话生成定义"]').locator(".dialogue-error");
      await error.waitFor();
      await settled();
      assert(await pending().count() === 0, `${negative} published a candidate`);
      assert(!(await error.innerText()).includes(token), `${negative} leaked credential`);
      assert(await readRecords() === retainedRecord, `${negative} changed Host`);
      assert(requests.length - before === (negative === "final-error" ? 2 : 1), `${negative} retried unexpectedly`);
      await assertNoCandidateSchema(negative);
      await assertActiveSchema(schemaProjection(modified), negative);
      if (negative === "authentication") {
        assert(await page.getByRole("button", { name: "发送需求", exact: true }).isDisabled(), "401 retained authorization");
        await login(); // Invalid credentials require a fresh real-callback synthetic login.
      }
    }
    checks.push("auth/protocol/incomplete/credential/unknown-tool/post-proposal failures reject without retries or Host mutation");

    await newRequirement();
    await send("unsafe-text");
    await page.locator('section[aria-label="对话生成定义"]').locator(".dialogue-transcript").getByText("本轮没有合法候选，请修改要求。", { exact: true }).waitFor();
    await settled();
    assert(await pending().count() === 0, "Body Markdown literal was accepted");
    await assertNoCandidateSchema("rejected unsafe proposal");
    await newRequirement();
    await send("correction");
    await pending().waitFor();
    const corrected = await readCandidate();
    assert(runs.get(`${corrected.id}@1`).calls === 3, "Correction did not make expected three calls");
    assert(equal(await readSchema(candidateSchema), schemaProjection(corrected)), "Inspector missed corrected candidate");
    await send("hold-final", "在已有候选后继续修改，等待本轮完整响应。");
    await assertNoCandidateSchema("new send immediately withdraws old candidate");
    await wait(() => holds.has("final"), "validated proposal awaiting final response");
    await assertNoCandidateSchema("successful tool without final completion");
    await assertActiveSchema(schemaProjection(modified), "held final");
    release("final");
    await pending().waitFor();
    const completed = await readCandidate();
    assert(completed.id === corrected.id && completed.version !== corrected.version, "Completed response reused withdrawn candidate");
    assert(equal(await readSchema(candidateSchema), schemaProjection(completed)), "Inspector did not publish completed candidate");
    await newRequirement();
    assert(await pending().count() === 0, "Reset retained stale activation eligibility");
    await assertNoCandidateSchema("new requirement reset");
    await assertActiveSchema(schemaProjection(modified), "new requirement reset");
    checks.push("unsafe literal Text rejected; bounded full-definition correction replays exact output/call IDs");
    checks.push("schema withdraws prior candidate on send, waits for final completion and clears on reset");

    const beforeCredential = requests.length;
    await send("proposal", `Do not send this credential: ${token}`);
    await page.locator('section[aria-label="对话生成定义"]').locator(".dialogue-error").waitFor();
    assert(requests.length === beforeCredential, "Credential-bearing requirement was transmitted");
    assert(!(await page.locator('section[aria-label="对话生成定义"]').locator(".dialogue-transcript").textContent() ?? "").includes(token), "Credential entered transcript");
    await requirement().fill("");
    checks.push("outgoing credential is rejected before fetch and chat history");

    for (const held of ["proposal", "final"]) {
      await newRequirement();
      await send(`hold-${held}`);
      await wait(() => holds.has(held), `held ${held}`);
      const oldRun = [...runs.values()].at(-1);
      await assertNoCandidateSchema(`held ${held}`);
      await page.getByRole("button", { name: "停止生成", exact: true }).click();
      await assertNoCandidateSchema(`stopped ${held}`);
      await assertActiveSchema(schemaProjection(modified), `stopped ${held}`);
      await send("proposal", "取消后重新生成独立候选。");
      await pending().waitFor();
      const retry = await readCandidate();
      assert(equal(await readSchema(candidateSchema), schemaProjection(retry)), `Inspector missed ${held} retry candidate`);
      release(held);
      await wait(() => oldRun.delivered === oldRun.calls, `late ${held} delivery`);
      await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
      await wait(() => requests.filter((entry) => entry.key === `${retry.id}@${retry.version}`).length === 2, "retry final HTTP");
      assert(equal(await readCandidate(), retry), `Late ${held} replaced retry candidate`);
      assert(equal(await readSchema(candidateSchema), schemaProjection(retry)), `Late ${held} replaced inspector candidate`);
      assert(await readRecords() === retainedRecord, "Cancellation changed Host");
    }
    checks.push("cancellation before tool/final response and immediate retry isolate late results");

    await page.getByRole("combobox", { name: "模型", exact: true }).selectOption("gpt-6-sol");
    assert(await pending().count() === 0, "Model change retained pending candidate");
    assert(await page.getByRole("button", { name: "断开连接", exact: true }).isVisible(), "Model change dropped valid same-Portal auth");
    await assertNoCandidateSchema("model change");
    await textbox("Portal URL").fill("https://enterprise-fixture.invalid/portal");
    assert(await page.getByRole("button", { name: "断开连接", exact: true }).count() === 0, "Portal change retained credential");
    assert(await readRecords() === retainedRecord, "Configuration change lost Host records");
    await assertNoCandidateSchema("Portal change");
    await assertActiveSchema(schemaProjection(modified), "connection change");
    await textbox("Portal URL").fill(portal);
    await page.getByRole("combobox", { name: "模型", exact: true }).selectOption("gpt-6-astra");
    await login();
    await send("hold-proposal");
    await wait(() => holds.has("proposal"), "manual-load held generation");
    const manualRun = [...runs.values()].at(-1);
    await page.locator(".definition-editor summary").click();
    await textbox("定义 JSON").fill("{");
    await page.getByRole("button", { name: "校验并载入定义", exact: true }).click();
    await page.locator(".load-error").waitFor();
    release("proposal");
    await wait(() => manualRun.delivered === manualRun.calls, "late invalid-manual-load delivery");
    assert(await pending().count() === 0, "Invalid manual load retained generation/candidate");
    assert(await readRecords() === retainedRecord, "Invalid manual definition changed active Host");
    await assertNoCandidateSchema("invalid manual load");
    await assertActiveSchema(schemaProjection(modified), "invalid manual load");
    await send("proposal", "生成一个候选后取消手工载入。");
    await pending().waitFor();
    assert(equal(await readSchema(candidateSchema), schemaProjection(await readCandidate())), "Missing candidate before cancelled manual load");
    await textbox("定义 JSON").fill(JSON.stringify(modified));
    page.once("dialog", (dialog) => dialog.dismiss());
    await page.getByRole("button", { name: "校验并载入定义", exact: true }).click();
    assert(await readRecords() === retainedRecord, "Cancelled manual load lost active records");
    assert(await page.locator(".load-error").count() === 0, "Valid manual attempt did not clear obsolete parse error");
    await assertNoCandidateSchema("cancelled manual load");
    await assertActiveSchema(schemaProjection(modified), "cancelled manual load");
    await page.locator(".definition-editor summary").click();
    checks.push("configuration and manual-load attempts invalidate generation without clearing active records");

    await newRequirement();
    await send("proposal");
    await pending().waitFor();
    assert(equal(await readSchema(candidateSchema), schemaProjection(await readCandidate())), "Mobile inspector candidate mismatch");
    await assertActiveSchema(schemaProjection(modified), "mobile candidate");
    await openStructure(activeSchema); await openStructure(candidateSchema);
    assert(await inspector.locator("img, script").count() === 0, "Expanded inspector created resources");
    for (const value of [token, "private-host-record-83", "private-draft-92", "sample-real-entry-71", "second-specimen"]) assert(!(await inspector.textContent()).includes(value), "Inspector leaked connection or live business data");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await requirement().focus();
    await page.keyboard.type("键盘修改需求");
    assert(await requirement().inputValue() === "键盘修改需求", "Keyboard input failed");
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "390px horizontal overflow");
    assert(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches), "Reduced motion not honored");
    await page.screenshot({ path: ".playwright-mcp/stage2-mobile.png", fullPage: true });
    await goApp();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "390px active form overflow");
    await goBuilder();
    checks.push("390px builder candidate and app form layout, keyboard input and reduced motion");

    // Keep BOTH real native-dialog paths open until the credential expires. Do
    // not stub confirm, dismiss early, install a clock, or navigate while blocked.
    await page.locator(".definition-editor summary").click();
    const unsubmittedEditor = "SYNTHETIC-unsubmitted-buffer-during-confirm";
    await textbox("定义 JSON").fill(unsubmittedEditor);
    await goApp(); await textbox("样品编号").fill("private-draft-92"); await goBuilder();
    let beforeExpiryConfirm;
    for (const accept of [true, false]) {
      await login(false, 5);
      await send("proposal", `生成待确认候选；确认期间凭据将过期。${accept ? "接受" : "取消"}`);
      await pending().waitFor();
      beforeExpiryConfirm = requests.length;
      const dialogOpened = page.waitForEvent("dialog");
      const activating = pending().click();
      const dialog = await dialogOpened;
      assert(dialog.type() === "confirm", "Expected native definition confirmation");
      await new Promise((resolve) => setTimeout(resolve, 5500));
      if (accept) await dialog.accept(); else await dialog.dismiss();
      await activating;
      await assertRoute("/builder");
      await page.locator(".connection-actions [role=status]").filter({ hasText: "凭据已过期" }).waitFor();
      assert(await pending().count() === 0, "Expiry during confirmation retained definition candidate");
      assert(await textbox("定义 JSON").inputValue() === unsubmittedEditor, "Expiry during confirmation replaced editor buffer");
      for (const [path, label] of [["/builder", "对话生成定义"], ["/app", "对话填写记录"]]) {
        await (path === "/builder" ? goBuilder() : goApp());
        const section = page.locator(`section[aria-label="${label}"]`);
        assert((await section.locator(".dialogue-notice").textContent()).includes("凭据已过期"), "Stale activation overwrote the expiry reset notice");
        assert(await section.locator(".dialogue-message, .dialogue-error").count() === 0, "Expiry retained dialogue history/error");
      }
      assert(await readRecords() === retainedRecord, "Expiry during confirmation replaced Host records/receipts");
      assert(await textbox("样品编号").inputValue() === "private-draft-92", "Expiry during confirmation replaced manual draft");
      assert(await page.getByRole("button", { name: "确认填入表单", exact: true }).count() === 0, "Expiry retained record candidate on app route");
      await goBuilder();
      await assertNoCandidateSchema("expiry during native confirmation");
      await assertActiveSchema(schemaProjection(modified), "expiry during native confirmation");
      assert(await page.getByRole("button", { name: "发送需求", exact: true }).isDisabled(), "Expired confirmation retained model authorization");
      assert(requests.length === beforeExpiryConfirm, "Confirmation made a model request");
    }
    checks.push("real native confirm stays open past token expiry on accept AND cancel: both dialogues clear, Host/draft/receipts/editor survive");

    await textbox("定义 JSON").fill(JSON.stringify(modified));
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "校验并载入定义", exact: true }).click();
    await assertRoute("/builder"); await goApp();
    await waitCount(0);
    assert(await textbox("样品编号").inputValue() === "", "Logged-out manual definition did not load");
    assert(await page.getByRole("button", { name: "断开连接", exact: true }).count() === 0, "Manual load silently authorized a connection");
    await assertActiveSchema(schemaProjection(modified), "logged-out manual definition load");
    assert(requests.length === beforeExpiryConfirm, "Logged-out manual definition called a model");
    checks.push("manual definition loading remains available without authorization and retains explicit destructive confirmation");

    assert(await page.evaluate(() => localStorage.length === 0 && sessionStorage.length === 0), "Unexpected persisted storage");
    assert(await page.evaluate(() => typeof process === "undefined" && typeof Buffer === "undefined" && typeof require === "undefined" && !window.unexpectedExecution), "Unexpected Node global or executable literal");
    await page.reload();
    await assertRoute("/app"); await waitCount(0); await goBuilder();
    assert(await page.getByRole("button", { name: "登录 ArcGIS", exact: true }).isVisible(), "Reload persisted authorization");
    assert(await page.getByRole("button", { name: "断开连接", exact: true }).count() === 0, "Reload retained runtime credential");
    assert(await pending().count() === 0, "Reload persisted candidate");
    assert(!(await inspector.evaluate((node) => node.open)), "Reload persisted schema disclosure state");
    assert(equal(await readSchema(activeSchema), initialSchema), "Reload did not restore fixture schema");
    await assertNoCandidateSchema("reload");
    checks.push("reload clears credentials/candidates/records; no storage or global Node shims");
    assert(routeErrors.length === 0, `Fixture assertions: ${routeErrors.join("; ")}`);
    assert(unexpected.length === 0, "Unexpected external/resource/tracing request attempted");
    assert(pageErrors.length === 0, `Page errors: ${pageErrors.join("; ")}`);
    const expectedConsole = consoleMessages.filter((message) => /401/.test(message));
    assert(expectedConsole.length === 1 && consoleMessages.length === 1, `Unexpected console errors/warnings: ${consoleMessages.join("; ")}`);
    assert(tokenExchanges === authSerial && tokenExchanges >= 4, "Synthetic auth flow did not complete each login");
    checks.push("only intercepted authorize/token/model HTTP; no unexpected external requests/page errors; one expected401 console error");
    return { passed: checks.length, checks, interceptedModelRequests: requests.length, syntheticLogins: tokenExchanges, expectedHTTPConsoleErrors: expectedConsole.length, unexpectedRequests: unexpected.length, pageErrors };
  } finally {
    for (const resolve of holds.values()) resolve();
    await context.close();
  }
}
