// Playwright MCP browser_run_code_unsafe(filename). Production preview on 4174.
// All model HTTP is intercepted; only synthetic credentials and data are used.
async (controlPage) => {
  const context = await controlPage.context().browser().newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  const origin = "http://127.0.0.1:4174", baseURL = "https://aimodelsdev.arcgis.com/gpt-6-astra/openai/v1";
  const portal = "https://devext.arcgis.com";
  const token = "record-browser-synthetic-token-NOT-REAL";
  const checks = [], requests = [], unexpected = [], routeErrors = [], pageErrors = [], consoleMessages = [];
  const runs = new Map(), holds = new Map();
  const privateStrings = ["PRIVATE_INITIAL_42", "PRIVATE_SEED_OWNER", "PRIVATE_STATIC_19", "PRIVATE_SAVED_83", "PRIVATE_MANUAL_92", "PRIVATE_NOTE_17"];
  const builderMarker = "BUILDER_ONLY_CONTEXT_82";
  const literal = '<img src="https://blocked-fixture.invalid/image" onerror="window.unexpectedExecution=1"> ![resource](https://blocked-fixture.invalid/pixel)';
  let mode = "clarification", serial = 0;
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
  const wait = async (predicate, label) => {
    const deadline = Date.now() + 15000;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error(`Timed out: ${label}; ${routeErrors.join("; ")}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };
  const path = (path) => ({ path });
  const definition = (identity = { id: "browser-handoff", version: "r1" }, seeded = true) => ({
    id: identity.id, version: identity.version,
    dataSchema: { type: "object", additionalProperties: false, properties: {
      specimenCode: { type: "string", minLength: 1 }, custodian: { type: "string", minLength: 1 },
      storageMode: { type: "string", enum: ["ambient", "chilled", "deep-frozen"] }, handoffNote: { type: "string" },
    }, required: ["specimenCode", "custodian", "storageMode"] },
    componentRefs: ["Column", "Row", "Text", "TextField", "ChoicePicker", "Button"],
    uiMessages: [
      { version: "v0.9.1", createSurface: { surfaceId: "handoff-canvas", catalogId: `workspace/${identity.id}/${identity.version}`, sendDataModel: true } },
      { version: "v0.9.1", updateComponents: { surfaceId: "handoff-canvas", components: [
        { id: "root", component: "Column", children: ["heading", "identity-row", "storage", "note", "static", "persist-handoff", "status"] },
        { id: "heading", component: "Text", variant: "h2", text: "样品交接记录" },
        { id: "identity-row", component: "Row", children: ["code", "custodian"] },
        { id: "code", component: "TextField", label: "样品编号", variant: "shortText", value: path("/draft/specimenCode") },
        { id: "custodian", component: "TextField", label: "接收人", variant: "shortText", value: path("/draft/custodian") },
        { id: "storage", component: "ChoicePicker", label: "保存条件", variant: "mutuallyExclusive", displayStyle: "chips", value: path("/draft/storageMode"), options: [
          { label: "常温", value: "ambient" }, { label: "冷藏", value: "chilled" }, { label: "冷冻", value: "deep-frozen" },
        ] },
        { id: "note", component: "TextField", label: "交接备注（可选）", variant: "longText", value: path("/draft/handoffNote") },
        { id: "static", component: "Text", variant: "caption", text: seeded ? "PRIVATE_STATIC_19" : "仅用于样品交接" },
        { id: "persist-handoff", component: "Button", child: "save-label", variant: "primary", action: { event: { name: "record.create", context: {
          submissionId: path("/view/submissionId"), field_specimenCode: path("/draft/specimenCode"), field_custodian: path("/draft/custodian"), field_storageMode: path("/draft/storageMode/0"), field_handoffNote: path("/draft/handoffNote"),
        } } } },
        { id: "save-label", component: "Text", variant: "caption", text: "保存交接" },
        { id: "status", component: "Text", variant: "body", text: path("/view/status") },
      ] } },
      { version: "v0.9.1", updateDataModel: { surfaceId: "handoff-canvas", path: "/draft", value: {
        specimenCode: seeded ? "PRIVATE_INITIAL_42" : "", custodian: seeded ? "PRIVATE_SEED_OWNER" : "", storageMode: seeded ? ["chilled"] : [], handoffNote: "",
      } } },
    ],
  });
  const values = (kind) => ({ specimenCode: "S-042", custodian: "林工", storageMode: kind === "revised" ? "ambient" : "chilled", handoffNote: kind === "literal" ? literal : "" });
  const text = (value) => ({ type: "message", id: "final-text", role: "assistant", status: "completed", content: [{ type: "output_text", text: value, annotations: [] }] });
  const response = (output) => ({ object: "response", id: "synthetic-response", status: "completed", error: null, incomplete_details: null, output });
  const strings = (value) => typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(strings) : [];
  function proposal(run, body) {
    let args = { values: values(run.mode) }, name = "propose_record_draft";
    if (run.domain === "definition") {
      const identity = JSON.parse(strings(body.input).join("\n").match(/APP-ISSUED IDENTITY \(exact; never invent or reuse an old revision\): (\{[^\n]+\})/)[1]);
      args = definition(identity, false); name = "propose_definition";
    } else if (run.mode === "missing") args = { values: { specimenCode: "S-042" } };
    else if (run.mode === "correction" && run.calls === 1) args.values.storageMode = "illegal";
    else if (run.mode === "echo-args") args.values.custodian = token;
    else if (run.mode === "unknown-tool") name = "record.create";
    let argumentJSON = JSON.stringify(args);
    if (run.mode === "prototype") argumentJSON = `{"__proto__":"blocked","values":${JSON.stringify(values("proposal"))}}`;
    const callId = `call-${run.index}-${run.calls}`;
    const output = [
      { type: "reasoning", id: `reasoning-${callId}`, encrypted_content: `synthetic-cipher-${callId}`, summary: [] },
      { type: "function_call", id: `item-${callId}`, call_id: callId, name, arguments: argumentJSON, status: "completed" },
    ];
    run.outputs.push(output); run.callIds.push(callId);
    return response(output);
  }
  const observe = (tab) => {
    tab.on("pageerror", (error) => pageErrors.push(error.message));
    tab.on("console", (message) => { if (["error", "warning"].includes(message.type())) consoleMessages.push(message.text()); });
  };
  observe(page); context.on("page", observe); // Includes the independent OAuth callback popup.
  const authorizations = new Map();
  let authSerial = 0, tokenExchanges = 0, malformedToken = false;
  const login = async (invalid = false) => {
    malformedToken = invalid;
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
        const code = `SYNTHETIC-record-code-${++authSerial}`;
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
        await route.fulfill({ status: 200, headers, contentType: "application/json", body: JSON.stringify({ access_token: malformedToken ? `${token} ` : token, expires_in: 3600, token_type: "bearer", refresh_token: "SYNTHETIC-unused-refresh" }) });
      }
    } catch (error) { routeErrors.push(error.message); await route.abort().catch(() => {}); }
    return true;
  };
  await context.route("**/*", async (route) => {
    const request = route.request(), url = request.url();
    if (new URL(url).origin === origin) return route.continue();
    if (await authRoute(route)) return;
    if (url !== `${baseURL}/responses`) { unexpected.push(url); return route.abort(); }
    const headers = { "access-control-allow-origin": origin, "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type,x-esri-authorization" };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    try {
      const body = request.postDataJSON(), auth = await request.allHeaders();
      assert(request.method() === "POST" && auth["x-esri-authorization"] === `Bearer ${token}`, "Wrong method/auth");
      assert(!auth.authorization && !auth.cookie && !auth.referer, "Unexpected credential/referrer header");
      assert(body.model === "gpt-6-astra", "Wrong built-in model ID");
      assert(body.stream === false && body.store === false && body.parallel_tool_calls === false, "Wrong Responses flags");
      assert(equal(body.include, ["reasoning.encrypted_content"]), "Missing reasoning request");
      assert(!body.messages && !body.previous_response_id && !body.conversation, "Wrong API/stateful fallback");
      const user = strings(body.input.filter((entry) => entry.role === "user").at(-1)?.content).join("\n");
      const key = user;
      let run = runs.get(key);
      if (!run) {
        run = { mode, domain: mode.startsWith("builder-") ? "definition" : "record", index: runs.size, calls: 0, delivered: 0, outputs: [], callIds: [], firstBody: body };
        runs.set(key, run);
        assert(!body.input.some((entry) => ["reasoning", "function_call", "function_call_output"].includes(entry.type)), "Raw graph replay crossed user turns");
      }
      const tool = run.domain === "definition" ? "propose_definition" : "propose_record_draft";
      assert(equal(body.tools.map((entry) => entry.name), [tool]), `Domain ${run.domain} bound another capability`);
      const encoded = JSON.stringify(body);
      assert(!encoded.includes(token), "Token in model body");
      for (const secret of privateStrings) assert(!encoded.includes(secret), `Private live value sent: ${secret}`);
      if (run.domain === "record") {
        assert(!encoded.includes(builderMarker), "Builder history leaked into record input");
        assert(!/"(?:uiMessages|initialDraft|instanceId|submissionId|recordId|baseline|candidateId)"\s*:/.test(encoded), "Private control structure entered input");
        const prompt = strings(body.input).join("\n");
        const contract = JSON.parse(prompt.match(/ALLOWLISTED RECORD CONTRACT:\n([^\n]+)/)[1]);
        assert(equal(Object.keys(contract).sort(), ["componentRefs", "dataSchema", "definition", "fields"]), "Unexpected context projection");
        assert(equal(Object.keys(contract.fields), ["specimenCode", "custodian", "storageMode", "handoffNote"]), "Wrong field subset");
        assert(contract.fields.storageMode.choice === true && contract.fields.custodian.choice === false, "Wrong control semantics");
        assert(equal(contract.fields.storageMode.options, definition().uiMessages[1].updateComponents.components.find((entry) => entry.id === "storage").options), "Option labels/values lost");
        assert(equal(contract.componentRefs, definition().componentRefs), "Component subset changed");
      }
      run.calls++; requests.push({ key, mode: run.mode, body });
      for (const output of run.outputs) {
        const index = body.input.findIndex((entry) => entry.id === output[0].id);
        assert(index >= 0 && equal(body.input.slice(index, index + output.length), output), "Replay changed order/content");
        assert(body.input.filter((entry) => entry.id === output[0].id).length === 1, "Repeated replay");
      }
      const results = body.input.filter((entry) => entry.type === "function_call_output");
      for (const callId of run.callIds) assert(results.filter((entry) => entry.call_id === callId).length === 1, "Incorrect call_id association");
      if (run.mode === "authentication") return route.fulfill({ status: 401, headers, contentType: "application/json", body: JSON.stringify({ error: { message: token } }) });
      let payload;
      if (run.mode === "builder-clarification") payload = response([text(builderMarker)]);
      else if (run.mode === "clarification") payload = response([text("请补充保存条件。已保存100条（合成假声明，不是执行证据）。")]);
      else if (run.mode === "echo-text") payload = response([text(token)]);
      else if (run.calls === 1) payload = proposal(run, body);
      else if (run.mode === "final-error") payload = { error: { code: 500, message: token } };
      else if (run.mode === "correction" && run.calls === 2) {
        assert(JSON.parse(results.at(-1).output).code === "invalid_record", "Missing invalid-enum rejection");
        payload = proposal(run, body);
      } else if (["missing", "prototype"].includes(run.mode)) {
        const feedback = JSON.parse(results.at(-1).output);
        assert(feedback.ok === false && feedback.code === (run.mode === "missing" ? "missing_fields" : "invalid_envelope"), "Raw/incomplete arguments were repaired silently");
        payload = response([text("请补充完整字段，本轮没有候选。")]);
      } else {
        assert(JSON.parse(results.at(-1).output).ok === true, "Expected valid proposal rejected");
        payload = response([text(run.mode === "literal" ? literal : "候选已校验，请审阅；尚未填入或保存。")]);
      }
      if ((run.mode === "hold-proposal" && run.calls === 1) || (run.mode === "hold-final" && run.calls === 2)) await new Promise((resolve) => holds.set(run.mode, resolve));
      await route.fulfill({ status: 200, headers, contentType: "application/json", body: JSON.stringify(payload) }).catch((error) => { if (!run.mode.startsWith("hold-")) throw error; });
      run.delivered++;
    } catch (error) { routeErrors.push(error.message); await route.abort().catch(() => {}); }
  });
  const record = page.locator('section[aria-label="对话填写记录"]'), builder = page.locator('section[aria-label="对话生成定义"]');
  const inspector = page.locator("details.schema-inspector"), activeSchema = inspector.locator(".schema-active");
  const readSchema = async () => ({
    id: await activeSchema.locator(".definition-key code").textContent(),
    version: (await activeSchema.locator(".definition-key span").first().textContent()).replace(/^版本\s*/, ""),
    dataSchema: JSON.parse(await activeSchema.locator(".schema-data-json").textContent()),
    componentRefs: await activeSchema.locator(".schema-components code").allTextContents(),
    components: JSON.parse(await activeSchema.locator(".schema-ui-json").textContent()),
  });
  let installedSchema;
  // Schema checks round-trip through /builder and finish on /app. If a record
  // candidate existed before the renderer unmounted, the same values must survive.
  const assertSchemaUnchanged = async (label) => {
    await goApp();
    const candidate = await pending().count() ? await readCandidate() : null;
    await goBuilder();
    assert(equal(await readSchema(), installedSchema), `${label}: business operation changed installed schema`);
    assert(await inspector.evaluate((node) => node.open), `${label}: inspector expansion lost`);
    const serialized = await inspector.textContent();
    for (const privateValue of privateStrings.filter((value) => value !== "PRIVATE_STATIC_19")) assert(!serialized.includes(privateValue), `${label}: live/initial value in schema inspector`);
    assert(!serialized.includes(token), `${label}: credential in schema inspector`);
    await goApp();
    assert((await pending().count() > 0) === (candidate !== null), `${label}: route round-trip changed candidate eligibility`);
    if (candidate) assert(equal(await readCandidate(), candidate), `${label}: route round-trip changed record candidate`);
  };
  const textbox = (name) => page.getByRole("textbox", { name, exact: true });
  const pending = () => record.getByRole("button", { name: "确认填入表单", exact: true });
  const reset = () => record.getByRole("button", { name: "开始新记录", exact: true }).click();
  const count = async () => Number(await page.getByLabel("已保存记录数").textContent());
  const waitCount = (number) => page.waitForFunction((number) => document.querySelector('[aria-label="已保存记录数"]')?.textContent === String(number), number);
  const readCandidate = async () => JSON.parse(await record.locator(".record-candidate-json pre").textContent());
  const send = async (nextMode, content = "样品 S-042，接收人林工，备注为空") => {
    await goApp();
    mode = nextMode;
    await textbox("描述本条记录").fill(`${content} [fixture-${++serial}]`);
    await record.getByRole("button", { name: "发送记录描述", exact: true }).click();
  };
  const settle = async () => { await goApp(); await record.getByRole("button", { name: "停止填写", exact: true }).waitFor({ state: "hidden" }); };
  // sendBuilder/load finish on /builder; send/settle/schema checks finish on /app.
  const sendBuilder = async (nextMode) => {
    await goBuilder();
    mode = nextMode;
    await textbox("描述需求").fill(`${builderMarker} [fixture-${++serial}]`);
    await builder.getByRole("button", { name: "发送需求", exact: true }).click();
    await builder.getByRole("button", { name: "停止生成", exact: true }).waitFor({ state: "hidden" });
  };
  const release = (key) => { assert(holds.has(key), "No held request"); holds.get(key)(); holds.delete(key); };
  const load = async (accept) => {
    await goBuilder();
    page.once("dialog", (dialog) => accept ? dialog.accept() : dialog.dismiss());
    await page.getByRole("button", { name: "校验并载入定义", exact: true }).click();
    await assertRoute("/builder");
  };
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${origin}/builder`); await assertRoute("/builder");
    await goApp(); await waitCount(0); await goBuilder();
    await page.locator(".definition-editor summary").click();
    await textbox("定义 JSON").fill(JSON.stringify(definition())); await load(true);
    assert(!(await inspector.evaluate((node) => node.open)), "Schema inspector did not start collapsed");
    await inspector.locator(":scope > summary").click();
    installedSchema = await readSchema();
    assert(equal(installedSchema, {
      id: definition().id, version: definition().version,
      dataSchema: definition().dataSchema, componentRefs: definition().componentRefs,
      components: definition().uiMessages.find((message) => "updateComponents" in message).updateComponents.components,
    }), "Inspector does not match installed manual definition");
    await assertSchemaUnchanged("seeded definition");
    assert(JSON.stringify(installedSchema).includes("PRIVATE_STATIC_19"), "Inspector lost legitimate static UI declaration");
    await textbox("样品编号").waitFor();
    assert(await textbox("样品编号").inputValue() === "PRIVATE_INITIAL_42", "Manual seed missing");
    await textbox("样品编号").fill("PRIVATE_SAVED_83");
    await page.getByRole("button", { name: "保存交接", exact: true }).click(); await waitCount(1);
    const receiptCodes = await page.locator(".receipt dd code").allTextContents();
    privateStrings.push(receiptCodes[0], receiptCodes[2]);
    await textbox("样品编号").fill("PRIVATE_MANUAL_92");
    await textbox("交接备注（可选）").fill("PRIVATE_NOTE_17");
    const preservedRecords = await page.locator(".record-list").textContent();
    await assertSchemaUnchanged("manual edit and save");
    await goBuilder(); await page.locator(".definition-editor summary").click(); await goApp();
    assert(requests.length === 0, "Manual load/save called a model");
    await login();
    assert(requests.length === 0, "PKCE login called model");
    await sendBuilder("builder-clarification");
    assert((await builder.locator(".dialogue-transcript").textContent()).includes(builderMarker), "Builder isolation setup missing");
    await assertSchemaUnchanged("builder clarification");
    checks.push("manual seeded definition/save stay local; shared connection and independent builder history");

    await send("clarification"); await settle();
    assert(await pending().count() === 0 && await count() === 1, "False success text changed state");
    await assertSchemaUnchanged("record clarification");
    await send("proposal", "保存条件冷藏，其他值如前"); await pending().waitFor();
    assert(equal(await readCandidate(), values("proposal")), "Wrong review values");
    assert((await record.getByLabel("候选字段值").textContent()).includes("空字符串"), "Empty string review not explicit");
    assert(await textbox("样品编号").inputValue() === "PRIVATE_MANUAL_92", "Proposal changed draft");
    assert(await page.locator(".record-list").textContent() === preservedRecords, "Proposal changed records");
    await assertSchemaUnchanged("record proposal");
    await send("revised", "把冷藏改成常温"); await pending().waitFor();
    const revisionRun = [...runs.values()].at(-1);
    assert(JSON.stringify(revisionRun.firstBody).includes("READ-ONLY REFERENCE VALUES"), "Unapplied reference missing");
    assert(equal(await readCandidate(), values("revised")), "Pending revision wrong");
    await assertSchemaUnchanged("record revision");
    const callsBeforeFill = requests.length;
    await pending().click();
    assert(await count() === 1 && requests.length === callsBeforeFill, "Fill saved or called model");
    assert(await page.locator(".record-list").textContent() === preservedRecords, "Fill changed saved records/receipts");
    assert(await textbox("样品编号").inputValue() === "S-042" && await textbox("交接备注（可选）").inputValue() === "", "Fill did not replace whole draft");
    assert(await page.getByRole("button", { name: "常温", exact: true }).getAttribute("aria-pressed") === "true", "Scalar did not materialize choice array");
    assert((await record.locator(".dialogue-notice").textContent()).includes("尚未保存"), "Fill falsely claimed save");
    await assertSchemaUnchanged("confirmed record fill");
    await page.getByRole("button", { name: "保存交接", exact: true }).click(); await waitCount(2);
    assert(requests.length === callsBeforeFill && await pending().count() === 0, "Save called model or retained candidate");
    const saved = await page.locator(".record-card").first().innerText();
    for (const value of ["S-042", "林工", "ambient", "空字符串"]) assert(saved.includes(value), `Missing authoritative scalar ${value}`);
    assert((await record.locator(".dialogue-transcript").textContent()).includes("告诉模型"), "Save retained old business conversation");
    await assertSchemaUnchanged("original save");
    checks.push("clarify and revise pending values, explicit whole-draft fill, original save and exact Host readback");
    checks.push("schema stays authoritative across record dialogue/fill/edit/save and excludes initial/live/receipt/credential values");

    for (const incomplete of ["missing", "prototype"]) {
      await reset(); const before = requests.length;
      await send(incomplete); await settle();
      assert(await pending().count() === 0 && requests.length === before + 2, `${incomplete} did not return bounded reject then clarification`);
    }
    await reset(); const correctionStart = requests.length;
    await send("correction"); await pending().waitFor();
    assert(requests.length === correctionStart + 3, "Correction call count differs");
    checks.push("missing values/raw prototype args cannot be repaired silently; invalid enum permits full correction");

    await textbox("样品编号").fill("changed"); await textbox("样品编号").fill("PRIVATE_INITIAL_42");
    assert(await pending().count() === 0, "Real input ABA retained candidate");
    await send("hold-final"); await wait(() => holds.has("hold-final"), "held final before edit");
    const editedRun = [...runs.values()].at(-1);
    await textbox("样品编号").fill("manual while generating");
    release("hold-final"); await wait(() => editedRun.delivered === editedRun.calls, "late final after edit");
    await settle(); assert(await pending().count() === 0, "Late final survived edit");
    await textbox("样品编号").fill("concurrent-save");
    await send("hold-proposal"); await wait(() => holds.has("hold-proposal"), "held proposal before save");
    const savedRun = [...runs.values()].at(-1);
    await page.getByRole("button", { name: "保存交接", exact: true }).click(); await waitCount(3);
    release("hold-proposal"); await wait(() => savedRun.delivered === savedRun.calls, "late proposal after save");
    assert(await pending().count() === 0, "Late proposal survived save");
    await assertSchemaUnchanged("manual ABA, concurrent edit and save");
    checks.push("real manual ABA, edit during final response and save during proposal invalidate old context");

    for (const held of ["hold-proposal", "hold-final"]) {
      await reset(); await send(held); await wait(() => holds.has(held), held);
      const old = [...runs.values()].at(-1);
      await record.getByRole("button", { name: "停止填写", exact: true }).click();
      await send("proposal", "取消后独立重试"); await pending().waitFor();
      const retry = await readCandidate();
      release(held); await wait(() => old.delivered === old.calls, "late cancelled delivery");
      assert(equal(await readCandidate(), retry), "Late cancelled result replaced retry");
    }
    checks.push("cancel before tool/final, immediate retry and late result isolation");

    for (const negative of ["authentication", "echo-text", "echo-args", "unknown-tool", "final-error"]) {
      await reset(); const before = requests.length;
      await send(negative);
      const error = negative === "authentication" ? page.locator(".connection-error") : record.locator(".dialogue-error");
      await error.waitFor(); await settle();
      assert(await pending().count() === 0 && await count() === 3, `${negative} changed business state`);
      assert(!(await error.textContent()).includes(token), "Error leaked token");
      assert(requests.length === before + (negative === "final-error" ? 2 : 1), "Unexpected failure retry");
      if (negative === "authentication") {
        assert(await record.getByRole("button", { name: "发送记录描述", exact: true }).isDisabled(), "401 retained authorization");
        await login();
      }
    }
    await reset(); let before = requests.length;
    await send("proposal", token); await record.locator(".dialogue-error").waitFor();
    assert(requests.length === before, "Outgoing token transmitted");
    await login(true);
    assert(requests.length === before && await record.getByRole("button", { name: "发送记录描述", exact: true }).isDisabled(), "Whitespace token response enabled transport");
    await login();
    checks.push("safe auth/credential/capability/final errors and preflight token rejection without retries");

    await sendBuilder("builder-proposal"); await builder.getByRole("button", { name: "确认并启用", exact: true }).waitFor();
    await send("proposal"); await pending().waitFor();
    await page.getByRole("combobox", { name: "模型", exact: true }).selectOption("gpt-6-sol");
    await assertRoute("/app");
    assert(await pending().count() === 0, "Connection retained record candidate");
    assert(!(await record.locator(".dialogue-transcript").textContent()).includes("fixture-"), "Connection retained business history");
    await goBuilder();
    assert(await builder.getByRole("button", { name: "确认并启用", exact: true }).count() === 0, "Connection retained definition candidate");
    assert(!(await builder.locator(".dialogue-transcript").textContent()).includes(builderMarker), "Connection retained builder history");
    await goApp();
    assert(await page.getByRole("button", { name: "断开连接", exact: true }).isVisible(), "Model change dropped same-Portal auth");
    await textbox("Portal URL").fill("https://enterprise-fixture.invalid/portal");
    assert(await page.getByRole("button", { name: "断开连接", exact: true }).count() === 0, "Changed Portal retained token");
    await textbox("Portal URL").fill(portal);
    await page.getByRole("combobox", { name: "模型", exact: true }).selectOption("gpt-6-astra");
    await login();
    assert(await count() === 3, "Connection changed Host records");
    await assertSchemaUnchanged("shared connection reset");
    await goBuilder();
    assert(await inspector.locator(".schema-pending .schema-data-json, .schema-pending .schema-ui-json").count() === 0, "Connection retained definition schema candidate");
    await goApp();
    checks.push("one shared connection resets both isolated dialogues/candidates, URL change clears token only");

    await send("hold-proposal"); await wait(() => holds.has("hold-proposal"), "held invalid manual attempt");
    const old = [...runs.values()].at(-1);
    await goBuilder();
    await page.locator(".definition-editor summary").click();
    await textbox("定义 JSON").fill("{"); await page.getByRole("button", { name: "校验并载入定义", exact: true }).click();
    await page.locator(".load-error").waitFor();
    release("hold-proposal"); await wait(() => old.delivered === old.calls, "late manual-invalid result");
    await goApp();
    assert(await pending().count() === 0 && await count() === 3, "Invalid manual attempt changed Host or retained candidate");
    await assertSchemaUnchanged("invalid manual load");
    await send("proposal"); await pending().waitFor();
    await goBuilder(); await textbox("定义 JSON").fill(JSON.stringify(definition())); await load(false); await goApp();
    assert(await pending().count() === 0 && await count() === 3, "Cancelled manual attempt failed isolation");
    await assertSchemaUnchanged("cancelled manual load");
    await send("proposal"); await pending().waitFor(); await load(true); await goApp(); await waitCount(0);
    assert(await pending().count() === 0, "Same-definition new instance retained old candidate");
    await assertSchemaUnchanged("same-definition new instance");
    await goBuilder(); await page.locator(".definition-editor summary").click(); await goApp();
    checks.push("invalid/cancelled manual attempts and same-definition replacement revoke business eligibility");

    await send("literal"); await pending().waitFor();
    assert((await record.locator(".dialogue-transcript").textContent()).includes(literal), "Model text was transformed");
    assert(await record.locator("img, script").count() === 0, "Chat/candidate created resources");
    await pending().click(); await page.getByRole("button", { name: "保存交接", exact: true }).click(); await waitCount(1);
    assert((await page.locator(".record-card").innerText()).includes(literal), "Host literal readback transformed");
    assert(await page.locator(".record-card img, .record-card script").count() === 0, "Saved data created resources");
    await assertSchemaUnchanged("literal record save");
    await goBuilder();
    assert(!(await inspector.textContent()).includes(literal), "Saved field value entered schema inspector");
    await goApp();
    await send("proposal"); await pending().waitFor();
    await assertSchemaUnchanged("next record candidate");
    await goBuilder();
    await activeSchema.locator("details.schema-ui > summary").click();
    assert(await inspector.locator("img, script").count() === 0, "Inspector created executable/resource elements");
    await goApp();
    await page.screenshot({ path: ".playwright-mcp/record-desktop.png", fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 }); await page.emulateMedia({ reducedMotion: "reduce" });
    await textbox("描述本条记录").focus(); await page.keyboard.type("键盘继续修改");
    assert(await textbox("描述本条记录").inputValue() === "键盘继续修改", "Keyboard composer failed");
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && matchMedia("(prefers-reduced-motion: reduce)").matches), "Mobile overflow/motion preference failure");
    assert(await record.locator(".dialogue-transcript").evaluate((node) => node.scrollTop + node.clientHeight >= node.scrollHeight - 2), "Latest reply not visible");
    await page.screenshot({ path: ".playwright-mcp/record-mobile.png", fullPage: true });
    checks.push("plain text resource boundary, desktop/390px, keyboard and reduced motion");
    before = requests.length;
    assert(await page.evaluate(() => localStorage.length === 0 && sessionStorage.length === 0 && !window.unexpectedExecution), "Persisted/executable state");
    await page.reload(); await waitCount(0);
    assert(await page.getByRole("button", { name: "登录 ArcGIS", exact: true }).isVisible() && await page.getByRole("button", { name: "断开连接", exact: true }).count() === 0 && requests.length === before, "Reload persisted authorization or called model");
    await goBuilder();
    assert(!(await inspector.evaluate((node) => node.open)), "Reload persisted schema disclosure state");
    const reloadedSchema = await readSchema();
    assert(reloadedSchema.id === "equipment-check" && reloadedSchema.version === "1", "Reload retained manual schema instance");
    assert(await inspector.locator(".schema-pending .schema-data-json, .schema-pending .schema-ui-json").count() === 0, "Reload retained schema candidate");
    assert(routeErrors.length === 0, `Fixture assertions: ${routeErrors.join("; ")}`);
    assert(unexpected.length === 0 && pageErrors.length === 0, `Unexpected requests/errors: ${unexpected.join("; ")}; ${pageErrors.join("; ")}`);
    assert(consoleMessages.length === 1 && /401/.test(consoleMessages[0]), `Unexpected console: ${consoleMessages.join("; ")}`);
    assert(tokenExchanges === authSerial && tokenExchanges >= 5, "Synthetic auth flow did not complete each login");
    checks.push("reload clears state; exact allowlisted authorize/token/model requests, zero unexpected network/page errors, one expected401");
    return { passed: checks.length, checks, interceptedModelRequests: requests.length, syntheticLogins: tokenExchanges, expectedHTTPConsoleErrors: consoleMessages.length, unexpectedRequests: unexpected.length, pageErrors };
  } finally { for (const resolve of holds.values()) resolve(); await context.close(); }
}
