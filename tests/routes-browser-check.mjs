// Playwright MCP browser_run_code_unsafe({ filename: ... }). Preview on 4174.
// Self-contained VM function: no imports, real credentials, or live external services.
// Native-confirm expiry accept/cancel and protocol negatives stay in stage2; full
// PKCE revocation/late 401/403/main-frame clock coverage stays in connection.
async (controlPage) => {
  const context = await controlPage.context().browser().newContext({ serviceWorkers: "block" });
  const origin = "http://127.0.0.1:4174", portal = "https://devext.arcgis.com";
  const checks = [], unexpected = [], routeErrors = [], pageErrors = [], consoleMessages = [], requests = [];
  const grants = new Map(), callbackCodes = new Set(), tokens = new Set(), planned = new Map(), runs = new Map(), holds = new Map();
  let serial = 0, authSerial = 0, exchanges = 0, callbackLoads = 0, mainDocuments = 0;
  let template, currentToken, authLifetime = 3600;
  const assert = (value, message) => { if (!value) throw new Error(message); };
  const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const strings = (value) => typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(strings) : [];
  const wait = async (predicate, label) => {
    const deadline = Date.now() + 15000;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error(`Timed out: ${label}; ${routeErrors.join("; ")}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };
  const hold = (key) => new Promise((resolve) => { assert(!holds.has(key), `Duplicate hold ${key}`); holds.set(key, resolve); });
  const release = (key) => { assert(holds.has(key), `Missing hold ${key}`); holds.get(key)(); holds.delete(key); };
  context.on("page", (tab) => {
    tab.on("pageerror", (error) => pageErrors.push(error.message));
    tab.on("console", (message) => { if (["error", "warning"].includes(message.type())) consoleMessages.push(message.text()); });
  });
  const page = await context.newPage();
  page.on("request", (request) => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) mainDocuments++; });
  context.on("request", (request) => {
    const url = new URL(request.url());
    if (request.isNavigationRequest() && url.origin === origin && url.pathname === "/oauth-callback.html") {
      callbackLoads++;
      const code = url.searchParams.get("code");
      if (/^SYNTHETIC-routes-code-[1-9]\d*$/.test(code ?? "")) callbackCodes.add(code);
    }
  });
  // A test-only initial history snapshot observes replace vs push during cold
  // normalization; it contains no application state, stamp, token or controller.
  await context.addInitScript(() => { globalThis.__routesInitialHistoryLength = history.length; });
  const cors = (headers = "content-type") => ({ "access-control-allow-origin": origin, "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": headers });
  const json = (route, body) => route.fulfill({ status: 200, headers: cors("content-type,x-esri-authorization"), contentType: "application/json", body: JSON.stringify(body) });
  const response = (output) => ({ id: "SYNTHETIC-routes-response", object: "response", status: "completed", error: null, incomplete_details: null, output });
  const text = (value) => ({ type: "message", id: "SYNTHETIC-routes-text", role: "assistant", status: "completed", content: [{ type: "output_text", text: value, annotations: [] }] });
  await context.route("**/*", async (route) => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin === origin) return route.continue();
    try {
      if (url.origin + url.pathname === `${portal}/sharing/rest/oauth2/authorize`) {
        assert(request.method() === "GET" && request.isNavigationRequest(), "Authorize must be popup GET");
        assert(url.searchParams.get("client_id") === "HpuiPucqx1hl0T0P" && url.searchParams.get("response_type") === "code", "Wrong OAuth client/flow");
        assert(url.searchParams.get("redirect_uri") === `${origin}/oauth-callback.html` && url.searchParams.get("code_challenge_method") === "S256", "Wrong callback/PKCE");
        assert(/^[A-Za-z0-9_-]{43}$/.test(url.searchParams.get("state")) && /^[A-Za-z0-9_-]{43}$/.test(url.searchParams.get("code_challenge")), "Missing random state/challenge");
        assert(!url.searchParams.has("client_secret") && !url.searchParams.has("access_token"), "Secret in authorize URL");
        const code = `SYNTHETIC-routes-code-${++authSerial}`;
        const grant = { code, state: url.searchParams.get("state"), challenge: url.searchParams.get("code_challenge"), lifetime: authLifetime };
        grants.set(code, grant);
        await hold("authorize");
        await route.fulfill({ status: 302, headers: { location: `${origin}/oauth-callback.html?${new URLSearchParams({ code, state: grant.state })}`, "cache-control": "no-store" } });
        return;
      }
      if (request.url() === `${portal}/sharing/rest/oauth2/token`) {
        if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors() });
        assert(request.method() === "POST", "Token exchange must be POST");
        const body = new URLSearchParams(request.postData()), headers = await request.allHeaders();
        const grant = grants.get(body.get("code"));
        assert(grant && callbackCodes.has(grant.code), "Token exchange bypassed real local callback or reused code");
        grants.delete(grant.code);
        assert(!headers.authorization && !headers.cookie && !headers.referer, "Token exchange leaked auth/cookie/referrer");
        assert(equal([...body.keys()].sort(), ["f", "client_id", "grant_type", "redirect_uri", "code", "code_verifier"].sort()), "Unexpected token grant field");
        assert(body.get("client_id") === "HpuiPucqx1hl0T0P" && body.get("grant_type") === "authorization_code" && body.get("redirect_uri") === `${origin}/oauth-callback.html`, "Wrong token grant");
        const digest = await page.evaluate(async (verifier) => {
          const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
          return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
        }, body.get("code_verifier"));
        assert(digest === grant.challenge, "PKCE verifier mismatch");
        currentToken = `SYNTHETIC-routes-token-${++exchanges}-NOT-REAL`; tokens.add(currentToken);
        return json(route, { access_token: currentToken, expires_in: grant.lifetime, token_type: "bearer", refresh_token: "SYNTHETIC-unused-routes-refresh" });
      }
      const model = ["gpt-6-astra", "gpt-6-sol"].find((model) => request.url() === `https://aimodelsdev.arcgis.com/${model}/openai/v1/responses`);
      if (!model) { unexpected.push(request.url()); await route.abort(); return; }
      if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors("content-type,x-esri-authorization") });
      const body = request.postDataJSON(), headers = await request.allHeaders();
      assert(request.method() === "POST" && body.model === model && headers["x-esri-authorization"] === `Bearer ${currentToken}`, "Wrong Responses method/model/credential");
      assert(!headers.authorization && !headers.cookie && !headers.referer, "Unexpected model auth/cookie/referrer");
      assert(body.stream === false && body.store === false && body.parallel_tool_calls === false && equal(body.include, ["reasoning.encrypted_content"]), "Wrong Responses flags");
      assert(!body.messages && !body.previous_response_id && !body.conversation, "Stateful/protocol fallback");
      assert(body.tools.length === 1 && ["propose_definition", "propose_record_draft"].includes(body.tools[0].name), "Unexpected model capability");
      for (const token of tokens) assert(!JSON.stringify(body).includes(token), "Credential in model input");
      assert(!JSON.stringify(body).includes("PRIVATE-route-"), "Live draft/Host/editor data leaked to model");
      const user = strings(body.input.filter((item) => item.role === "user").at(-1)?.content).join("\n");
      assert(planned.has(user), "Unplanned automatic model request");
      let run = runs.get(user);
      if (!run) {
        run = { ...planned.get(user), content: user, calls: 0, delivered: 0, output: null };
        runs.set(user, run);
        assert(!body.input.some((item) => ["reasoning", "function_call", "function_call_output"].includes(item.type)), "Cross-turn raw replay");
      }
      const tool = run.domain === "definition" ? "propose_definition" : "propose_record_draft";
      assert(body.tools[0].name === tool, "Wrong dialogue capability");
      run.calls++; requests.push({ domain: run.domain, mode: run.mode, content: user });
      let payload;
      if (run.calls === 1) {
        let args;
        if (run.domain === "definition") {
          const match = strings(body.input).join("\n").match(/APP-ISSUED IDENTITY \(exact; never invent or reuse an old revision\): (\{[^\n]+\})/);
          assert(match && template, "Missing app-issued definition identity/template");
          const identity = JSON.parse(match[1]);
          args = structuredClone(template); args.id = identity.id; args.version = identity.version;
          args.uiMessages[0].createSurface.catalogId = identity.catalogId;
          // Do not weaken generated proposal validation to accommodate manual fixtures.
          for (const message of args.uiMessages) if ("updateComponents" in message) for (const component of message.updateComponents.components) {
            if (component.component === "Text" && typeof component.text === "string") component.variant = component.id === "heading" ? "h2" : "caption";
          }
        } else {
          const match = strings(body.input).join("\n").match(/ALLOWLISTED RECORD CONTRACT:\n([^\n]+)/);
          assert(match, "Missing record contract");
          const contract = JSON.parse(match[1]);
          assert(equal(Object.keys(contract).sort(), ["componentRefs", "dataSchema", "definition", "fields"]), "Unexpected record context projection");
          assert(!/"(?:uiMessages|initialDraft|instanceId|submissionId|recordId|baseline|candidateId)"\s*:/.test(JSON.stringify(body)), "Private record control structure leaked");
          args = { values: Object.fromEntries(Object.entries(contract.fields).map(([key, field]) => [key, field.options?.[0]?.value ?? contract.dataSchema.properties[key].enum?.[0] ?? `SYNTHETIC-route-${run.index}-${key}`])) };
        }
        run.proposal = args;
        run.callId = `SYNTHETIC-route-call-${run.index}`;
        run.output = [
          { type: "reasoning", id: `SYNTHETIC-reasoning-${run.index}`, encrypted_content: `SYNTHETIC-cipher-${run.index}`, summary: [] },
          { type: "function_call", id: `SYNTHETIC-item-${run.index}`, call_id: run.callId, name: tool, arguments: JSON.stringify(args), status: "completed" },
        ];
        payload = response(run.output);
      } else {
        assert(run.calls === 2, "Unexpected retry/tool round");
        const index = body.input.findIndex((item) => item.id === run.output[0].id);
        assert(index >= 0 && equal(body.input.slice(index, index + run.output.length), run.output), "Responses replay changed order/content");
        assert(body.input.filter((item) => item.id === run.output[0].id).length === 1, "Duplicate replay");
        const outputs = body.input.filter((item) => item.type === "function_call_output");
        assert(outputs.length === 1 && outputs[0].call_id === run.callId && JSON.parse(outputs[0].output).ok === true, "Valid synthetic proposal rejected or result association changed");
        payload = response([text(`SYNTHETIC-${run.domain}-completed-${run.index}，仅候选，尚未采用或保存。`)]);
      }
      if ((run.mode === "hold-proposal" && run.calls === 1) || (run.mode === "hold-final" && run.calls === 2)) await hold(run.content);
      await json(route, payload).catch((error) => { if (!run.mode.startsWith("hold-")) throw error; });
      run.delivered++;
    } catch (error) { routeErrors.push(error.message); await route.abort().catch(() => {}); }
  });

  const navigation = (tab = page) => tab.locator('nav[aria-label="工作区导航"]');
  const link = (path, tab = page) => navigation(tab).getByRole("link", { name: path === "/builder" ? "构建 Schema" : "使用 Schema", exact: true });
  const assertRoute = async (path, tab = page, focused = false) => {
    await tab.waitForURL((url) => url.pathname === path);
    await tab.locator(path === "/builder" ? ".builder-page" : ".use-page").waitFor();
    assert(await tab.locator(".builder-page, .use-page").count() === 1, "Pages co-mounted instead of conditionally mounted");
    const absent = path === "/builder" ? '.use-page, section[aria-label="对话填写记录"], .generated-form, .record-list, .receipt' : '.builder-page, section[aria-label="对话生成定义"], .schema-inspector, .definition-editor';
    assert(await tab.locator(absent).count() === 0, "Other route DOM merely hidden");
    assert(await tab.locator("h1#main-heading").count() === 1, "Missing unique main heading");
    for (const route of ["/builder", "/app"]) {
      const item = link(route, tab);
      assert(new URL(await item.getAttribute("href"), origin).pathname === route, "Navigation is not a real route link");
      assert(await item.getAttribute("aria-current") === (route === path ? "page" : null), "Wrong current-page semantics");
    }
    assert((await tab.title()).includes(path === "/builder" ? "构建" : "使用"), "Page title does not distinguish route");
    if (focused) await tab.waitForFunction(() => document.activeElement === document.querySelector("h1#main-heading"));
  };
  // Named helpers always finish on their named route. All in-session navigation
  // is a real link click; only cold/deep links and intentional refresh load HTML.
  const go = async (path, tab = page) => {
    const changed = new URL(tab.url()).pathname !== path;
    await link(path, tab).click(); await assertRoute(path, tab, changed);
  };
  const goBuilder = (tab = page) => go("/builder", tab);
  const goApp = (tab = page) => go("/app", tab);
  const box = (name) => page.getByRole("textbox", { name, exact: true });
  const panel = (domain) => page.locator(`section[aria-label="${domain === "definition" ? "对话生成定义" : "对话填写记录"}"]`);
  const composer = (domain) => box(domain === "definition" ? "描述需求" : "描述本条记录");
  const pending = (domain) => panel(domain).getByRole("button", { name: domain === "definition" ? "确认并启用" : "确认填入表单", exact: true });
  const owner = (domain) => domain === "definition" ? goBuilder() : goApp();
  const settle = async (domain) => {
    await owner(domain); // A missing unmounted stop button is NOT evidence of completion.
    await panel(domain).getByRole("button", { name: domain === "definition" ? "停止生成" : "停止填写", exact: true }).waitFor({ state: "hidden" });
  };
  const reset = async (domain) => { await owner(domain); await panel(domain).getByRole("button", { name: domain === "definition" ? "开始新需求" : "开始新记录", exact: true }).click(); };
  const assertBusyComposer = async (domain, content) => {
    assert(await composer(domain).getAttribute("readonly") !== null && !(await composer(domain).isEditable()), `${domain} busy composer must remain read-only`);
    assert(await composer(domain).inputValue() === content, `${domain} busy composer lost the submitted text`);
  };
  const stop = async (domain) => {
    await owner(domain);
    await panel(domain).getByRole("button", { name: domain === "definition" ? "停止生成" : "停止填写", exact: true }).click();
    await settle(domain);
    assert(await composer(domain).isEditable(), `${domain} composer did not become editable after user stop`);
  }; // finishes on the domain's route; never edits a busy/read-only composer
  const send = async (domain, mode = "proposal") => {
    await owner(domain);
    const content = `SYNTHETIC-routes-${domain}-${++serial}`;
    planned.set(content, { domain, mode, index: serial });
    await composer(domain).fill(content);
    await panel(domain).getByRole("button", { name: domain === "definition" ? "发送需求" : "发送记录描述", exact: true }).click();
    await wait(() => runs.has(content), "explicit model request");
    const run = runs.get(content);
    if (mode.startsWith("hold-")) await wait(() => holds.has(content), `${domain} held response`);
    else await pending(domain).waitFor();
    return run; // finishes on the domain's route
  };
  const finish = async (run) => { release(run.content); await wait(() => run.delivered === run.calls, "held response delivered"); };
  const candidateJSON = (domain) => panel(domain).locator(domain === "definition" ? ".candidate-json" : ".record-candidate-json");
  const readCandidate = (domain) => candidateJSON(domain).locator("pre").textContent();
  const inspector = page.locator("details.schema-inspector");
  const activeKey = () => inspector.locator(".schema-active .definition-key").textContent();
  const ensureOpen = async (details) => { if (!(await details.evaluate((node) => node.open))) await details.locator(":scope > summary").click(); };
  const waitCount = (count) => page.waitForFunction((count) => document.querySelector('[aria-label="已保存记录数"]')?.textContent === String(count), count);
  const receipts = () => page.locator(".receipt dd code").allTextContents();
  const loginAcross = async (from, lifetime = 3600) => {
    await (from === "/builder" ? goBuilder() : goApp());
    authLifetime = lifetime;
    const [popup] = await Promise.all([page.waitForEvent("popup"), page.getByRole("button", { name: /^(重新)?登录 ArcGIS$/ }).click()]);
    await wait(() => holds.has("authorize"), "held authorization popup");
    assert(!popup.isClosed(), "Authorization popup already closed");
    await (from === "/builder" ? goApp() : goBuilder());
    assert(await page.getByRole("button", { name: "取消登录", exact: true }).isVisible(), "Route unmount cancelled authorization");
    release("authorize");
    await page.getByRole("button", { name: "断开连接", exact: true }).waitFor();
    await wait(() => popup.isClosed(), "real callback closes popup");
    await assertRoute(from === "/builder" ? "/app" : "/builder");
    // finishes on the route opposite 'from'; callback cannot navigate the main tab
  };
  const assertBothCleared = async () => {
    for (const domain of ["definition", "record"]) {
      await owner(domain);
      assert(await pending(domain).count() === 0, `${domain} retained candidate`);
      assert(await panel(domain).locator(".dialogue-message, .dialogue-error").count() === 0, `${domain} retained history/error`);
    }
  }; // finishes on /app
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    for (const [input, canonical] of [["/builder", "/builder"], ["/app", "/app"], ["/", "/builder"], ["/unknown/application", "/builder"], ["/builder/", "/builder"], ["/app/", "/app"]]) {
      const tab = await context.newPage();
      await tab.goto(`${origin}${input}`); await assertRoute(canonical, tab);
      assert(await tab.evaluate(() => history.length === globalThis.__routesInitialHistoryLength), "Cold normalization pushed a history item");
      if (canonical === "/app") assert(await tab.getByRole("textbox", { name: "设备名称", exact: true }).isVisible(), "App deep link requires a prior builder visit");
      await tab.close();
    }
    assert(requests.length === 0 && authSerial === 0, "Cold routes called external services");
    await page.goto(`${origin}/builder`); await assertRoute("/builder");
    const documentOrigin = await page.evaluate(() => performance.timeOrigin), documentLoads = mainDocuments;
    const connectionNode = await page.locator("#model-profile").elementHandle();
    const sameDocument = async () => {
      assert(mainDocuments === documentLoads && await page.evaluate(() => performance.timeOrigin) === documentOrigin, "Navigation reloaded the main document");
      assert(await connectionNode.evaluate((node) => node.isConnected && node === document.querySelector("#model-profile")), "Shared ModelConnection remounted");
    };
    const firstHistory = await page.evaluate(() => history.length);
    await goBuilder(); await goBuilder();
    assert(await page.evaluate(() => history.length) === firstHistory, "Repeated current-route clicks added history");
    await goApp();
    assert(await page.evaluate(() => history.length) === firstHistory + 1, "Route change did not add exactly one history item");
    await goApp();
    assert(await page.evaluate(() => history.length) === firstHistory + 1, "Repeated app click added history");
    await page.goBack(); await assertRoute("/builder", page, true);
    await page.goForward(); await assertRoute("/app", page, true);
    await sameDocument();
    checks.push("deep links, root/unknown/trailing-slash replace, real links/current-page, back/forward, same-route history and no document/shared-connection reload");

    await loginAcross("/builder");
    await goBuilder();
    await ensureOpen(page.locator(".definition-editor"));
    template = JSON.parse(await box("定义 JSON").inputValue());
    const equipmentField = template.uiMessages.find((message) => "updateComponents" in message).updateComponents.components.find((component) => component.label === "设备名称").value.path.split("/").at(-1);
    await ensureOpen(inspector); await ensureOpen(inspector.locator(".schema-active details.schema-ui"));
    const installedKey = await activeKey();
    const editorBuffer = "PRIVATE-route-unsubmitted-editor";
    await box("定义 JSON").fill(editorBuffer); await composer("definition").fill("UNSENT-builder-before-navigation");
    await goApp(); await waitCount(0);
    await composer("record").fill("UNSENT-record-before-navigation");
    await box("设备名称").fill("PRIVATE-route-saved");
    await page.getByRole("button", { name: "正常", exact: true }).click();
    await page.getByRole("button", { name: "保存记录", exact: true }).click(); await waitCount(1);
    await composer("record").fill("UNSENT-record-before-navigation");
    await box("设备名称").fill("PRIVATE-route-draft");
    const oldRecords = await page.locator(".record-list").textContent(), oldReceipts = await receipts();
    assert(oldReceipts.length >= 3, "Missing real Host receipt identity");
    const callsBeforeNavigation = requests.length;
    await goBuilder();
    assert(await composer("definition").inputValue() === "UNSENT-builder-before-navigation" && await box("定义 JSON").inputValue() === editorBuffer, "Builder unsent/editor buffer lost");
    for (const details of [page.locator(".definition-editor"), inspector, inspector.locator(".schema-active details.schema-ui")]) assert(await details.evaluate((node) => node.open), "Builder disclosure lost across unmount");
    await goApp();
    assert(await composer("record").inputValue() === "UNSENT-record-before-navigation" && await box("设备名称").inputValue() === "PRIVATE-route-draft", "App unsent/manual draft lost");
    assert(await page.locator(".record-list").textContent() === oldRecords && equal(await receipts(), oldReceipts), "Navigation changed records/receipt identity");
    assert(await page.getByRole("button", { name: "断开连接", exact: true }).isVisible() && requests.length === callsBeforeNavigation, "Navigation changed authorization or called model");

    await send("definition"); await ensureOpen(candidateJSON("definition"));
    await ensureOpen(inspector.locator(".schema-pending details.schema-ui"));
    const definitionCandidate = await readCandidate("definition"), definitionHistory = await panel("definition").locator(".dialogue-transcript").textContent();
    await composer("definition").fill("UNSENT-builder-with-candidate");
    await send("record"); await ensureOpen(candidateJSON("record"));
    const recordCandidate = await readCandidate("record"), recordHistory = await panel("record").locator(".dialogue-transcript").textContent();
    await composer("record").fill("UNSENT-record-with-candidate");
    const callsWithCandidates = requests.length;
    await goBuilder();
    assert(await readCandidate("definition") === definitionCandidate && await panel("definition").locator(".dialogue-transcript").textContent() === definitionHistory, "Definition candidate/history lost");
    assert(await composer("definition").inputValue() === "UNSENT-builder-with-candidate" && await activeKey() === installedKey, "Navigation adopted definition or cleared composer");
    for (const details of [candidateJSON("definition"), inspector.locator(".schema-pending details.schema-ui")]) assert(await details.evaluate((node) => node.open), "Same definition candidate disclosure lost");
    await goApp();
    assert(await readCandidate("record") === recordCandidate && await panel("record").locator(".dialogue-transcript").textContent() === recordHistory, "Record candidate/history lost");
    assert(await candidateJSON("record").evaluate((node) => node.open) && await composer("record").inputValue() === "UNSENT-record-with-candidate", "Same record candidate disclosure/composer lost");
    assert(await box("设备名称").inputValue() === "PRIVATE-route-draft" && requests.length === callsWithCandidates, "Navigation adopted record or called model");
    checks.push("both unsent composers, editor/open Schema, authorization, conversations/candidates, manual draft and Host receipts survive real page unmounts with zero navigation model calls");

    const replacementRecord = await send("record");
    assert(!(await candidateJSON("record").evaluate((node) => node.open)), "New record candidate inherited old disclosure");
    await send("definition");
    assert(!(await candidateJSON("definition").evaluate((node) => node.open)) && !(await inspector.locator(".schema-pending details.schema-ui").evaluate((node) => node.open)), "New definition candidate inherited disclosure");
    await goApp(); await pending("record").click();
    assert(await box("设备名称").inputValue() === replacementRecord.proposal.values[equipmentField], "Renderer remount revoked valid candidate/fill");
    await waitCount(1); assert(equal(await receipts(), oldReceipts), "Candidate fill saved a record");
    await goBuilder(); await goApp();
    assert(await box("设备名称").inputValue() === replacementRecord.proposal.values[equipmentField], "Filled draft lost on renderer remount");
    await page.getByRole("button", { name: "保存记录", exact: true }).click(); await waitCount(2);
    const savedRecords = await page.locator(".record-list").textContent(), savedReceipts = await receipts();
    for (const code of oldReceipts) assert(savedReceipts.includes(code), "Original receipt identity changed after original save");
    await goBuilder(); await goApp();
    assert(await page.locator(".record-list").textContent() === savedRecords && equal(await receipts(), savedReceipts), "Remount duplicated save or changed Host instance/receipt");
    await page.getByRole("button", { name: "保存记录", exact: true }).dblclick(); await waitCount(2);
    await send("record"); await goBuilder(); await goApp();
    const baseline = await box("设备名称").inputValue();
    await box("设备名称").fill("PRIVATE-route-real-edit"); await box("设备名称").fill(baseline);
    assert(await pending("record").count() === 0, "Actual form ABA retained candidate after remount");
    checks.push("candidate-scoped disclosures reset only for new candidates; remounted renderer can adopt, original save runs once with stable receipt identity, real form ABA still revokes");

    for (const domain of ["definition", "record"]) {
      const run = await send(domain, "hold-final");
      assert(await pending(domain).count() === 0, "Tool success published before final completion");
      await assertBusyComposer(domain, run.content);
      // Both composers intentionally become read-only while sending. Navigation
      // must retain that submitted text, not manufacture an impossible busy edit.
      await (domain === "definition" ? goApp() : goBuilder());
      await owner(domain); await assertBusyComposer(domain, run.content);
      await (domain === "definition" ? goApp() : goBuilder());
      const otherComposer = composer(domain === "definition" ? "record" : "definition");
      await otherComposer.focus();
      await finish(run);
      assert(await otherComposer.evaluate((node) => document.activeElement === node), "Background completion stole other page focus");
      await owner(domain); await pending(domain).waitFor(); await settle(domain);
      assert(await composer(domain).inputValue() === "" && await composer(domain).isEditable(), "Unchanged submitted text did not safely clear after background completion");
      await goBuilder(); assert(await activeKey() === installedKey, "Off-page completion activated a definition");
      await goApp(); await waitCount(2);
      assert(await box("设备名称").inputValue() === baseline && equal(await receipts(), savedReceipts), "Off-page completion filled/saved a record");
    }
    checks.push("both busy composers remain read-only across navigation; off-page final completion publishes candidates only, safely clears unchanged sent text and does not steal focus");

    for (const domain of ["definition", "record"]) {
      const aba = await send(domain, "hold-proposal");
      await assertBusyComposer(domain, aba.content);
      await (domain === "definition" ? goApp() : goBuilder());
      await stop(domain); // Actual user cancellation unlocks the composer.
      await composer(domain).fill("UNSENT-intermediate-ABA"); await composer(domain).fill(aba.content);
      await (domain === "definition" ? goApp() : goBuilder()); await finish(aba); await settle(domain);
      assert(await pending(domain).count() === 0 && await composer(domain).inputValue() === aba.content, "Cancelled send resurrected candidate or cleared editable composer ABA text");

      const old = await send(domain, "hold-final");
      await assertBusyComposer(domain, old.content);
      await (domain === "definition" ? goApp() : goBuilder());
      await stop(domain); await reset(domain);
      assert(await composer(domain).isEditable(), "Reset composer is not editable");
      await composer(domain).fill(`UNSENT-${domain}-after-reset`);
      await (domain === "definition" ? goApp() : goBuilder()); await finish(old); await settle(domain);
      assert(await pending(domain).count() === 0 && await composer(domain).inputValue() === `UNSENT-${domain}-after-reset`, "Cross-page reset resurrected candidate or cleared new text");

      // Also release a cancelled response while a *new* send is still busy.
      // The old completion must not clear that retry's text or publish a candidate.
      const cancelled = await send(domain, "hold-proposal");
      await (domain === "definition" ? goApp() : goBuilder()); await stop(domain);
      const retry = await send(domain, "hold-final");
      await (domain === "definition" ? goApp() : goBuilder()); await finish(cancelled);
      await owner(domain); await assertBusyComposer(domain, retry.content);
      assert(await pending(domain).count() === 0, "Late cancelled response published over an in-flight retry");
      await (domain === "definition" ? goApp() : goBuilder()); await finish(retry);
      await owner(domain); await pending(domain).waitFor(); await settle(domain);
      assert(equal(JSON.parse(await readCandidate(domain)), domain === "definition" ? retry.proposal : retry.proposal.values), "Late cancelled response changed the retry candidate");
      assert(await composer(domain).inputValue() === "", "Successful unchanged retry did not safely clear its own text");
    }
    const oldSession = await send("record", "hold-final");
    await assertBusyComposer("record", oldSession.content);
    await goBuilder(); await box("定义 JSON").fill(JSON.stringify(template));
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "校验并载入定义", exact: true }).click(); await assertRoute("/builder");
    await goApp(); await waitCount(0);
    assert(await composer("record").inputValue() === "" && await composer("record").isEditable(), "Session replacement did not synchronously clear and unlock old record composer");
    await composer("record").fill(oldSession.content); // same text, new session/revision owner
    await box("设备名称").fill("PRIVATE-route-new-session");
    await goBuilder(); await finish(oldSession); await settle("record");
    assert(await composer("record").inputValue() === oldSession.content && await pending("record").count() === 0, "Old session completion cleared new owner text or revived candidate");
    assert(await box("设备名称").inputValue() === "PRIVATE-route-new-session", "Old session completion mutated new draft");
    const fresh = await send("record");
    assert(!(await candidateJSON("record").evaluate((node) => node.open)), "New record session inherited disclosure");
    await goBuilder(); await goApp(); await pending("record").click();
    assert(await box("设备名称").inputValue() === fresh.proposal.values[equipmentField], "Latest record controller cannot adopt after replacement/remount");
    await page.getByRole("button", { name: "保存记录", exact: true }).click(); await waitCount(1);
    const newSessionReceipts = await receipts();
    checks.push("both composer ABA/reset late completions preserve new text; cross-page same-definition replacement isolates session identity and latest record controller");

    for (const [domain, reason] of [["definition", "model"], ["record", "disconnect"], ["record", "expiry"]]) {
      if (reason === "expiry") await loginAcross("/app", 5);
      const run = await send(domain, "hold-final");
      await (domain === "definition" ? goApp() : goBuilder());
      if (reason === "model") await page.getByRole("combobox", { name: "模型", exact: true }).selectOption("gpt-6-sol");
      else if (reason === "disconnect") await page.getByRole("button", { name: "断开连接", exact: true }).click();
      else await page.locator(".connection-actions [role=status]").filter({ hasText: "凭据已过期" }).waitFor();
      await finish(run); await assertBothCleared();
      await waitCount(1); assert(equal(await receipts(), newSessionReceipts), `${reason} changed saved business state`);
      if (reason === "model") assert(await page.getByRole("button", { name: "断开连接", exact: true }).isVisible(), "Model switch revoked same-Portal authorization");
      else assert(await page.getByRole("button", { name: "断开连接", exact: true }).count() === 0, `${reason} retained authorization`);
    }
    await loginAcross("/app");
    await sameDocument();
    checks.push("off-page model change/disconnect/expiry invalidate held eligibility without reviving candidates or altering receipts; OAuth can start on either page and finish after switching");

    await page.setViewportSize({ width: 390, height: 844 }); await page.emulateMedia({ reducedMotion: "reduce" });
    await goBuilder();
    await link("/app").focus(); await page.keyboard.press("Enter"); await assertRoute("/app", page, true);
    await composer("record").focus(); await page.keyboard.type("键盘未发送记录");
    assert(await composer("record").evaluate((node) => document.activeElement === node), "Composer rerender stole focus");
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && matchMedia("(prefers-reduced-motion: reduce)").matches), "App 390px/reduced motion failure");
    await page.screenshot({ path: ".playwright-mcp/routes-app-mobile.png", fullPage: true });
    await link("/builder").focus(); await page.keyboard.press("Enter"); await assertRoute("/builder", page, true);
    const summary = inspector.locator(":scope > summary"), wasOpen = await inspector.evaluate((node) => node.open);
    await summary.focus(); await page.keyboard.press("Enter");
    assert(await inspector.evaluate((node) => node.open) !== wasOpen, "Native summary keyboard toggle failed");
    await page.keyboard.press("Enter");
    assert(await inspector.evaluate((node) => node.open) === wasOpen, "Native summary keyboard toggle did not restore");
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && matchMedia("(prefers-reduced-motion: reduce)").matches), "Builder 390px/reduced motion failure");
    await page.screenshot({ path: ".playwright-mcp/routes-builder-mobile.png", fullPage: true });
    await sameDocument();
    for (const path of ["/builder", "/app"]) {
      await (path === "/builder" ? goBuilder() : goApp());
      const rendered = await page.locator("body").innerText();
      const history = await page.evaluate(() => ({ url: location.href, state: JSON.stringify(window.history.state) }));
      for (const value of [...tokens, "SYNTHETIC-unused-routes-refresh", "SYNTHETIC-routes-code-"]) assert(!rendered.includes(value), "Authorization secret rendered");
      for (const value of [...tokens, "PRIVATE-route-", "UNSENT-", "SYNTHETIC-route-"]) assert(!JSON.stringify(history).includes(value), "Private application state serialized to URL/history");
      assert(await page.evaluate(() => localStorage.length === 0 && sessionStorage.length === 0), "Workspace wrote browser storage");
    }
    checks.push("390px both routes, reduced motion, keyboard links/summary, route-heading focus without reactive focus theft, no secrets or business state in URL/history/storage");

    const beforeFresh = { calls: requests.length, auth: authSerial };
    // A modified real link must retain native new-tab behavior, not route the opener.
    const [newTab] = await Promise.all([context.waitForEvent("page"), link("/builder").click({ modifiers: ["ControlOrMeta"] })]);
    await assertRoute("/builder", newTab); await assertRoute("/app");
    assert(await newTab.getByRole("button", { name: "登录 ArcGIS", exact: true }).isVisible(), "New tab inherited authorization");
    assert(await newTab.getByRole("textbox", { name: "描述需求", exact: true }).inputValue() === "", "New tab inherited builder composer");
    await goApp(newTab);
    assert(await newTab.getByLabel("已保存记录数").textContent() === "0" && await newTab.getByRole("textbox", { name: "设备名称", exact: true }).inputValue() === "", "New tab inherited business state");
    assert(await newTab.evaluate(() => localStorage.length === 0 && sessionStorage.length === 0), "New tab found persisted storage");
    await newTab.close();
    for (const path of ["/app", "/builder"]) {
      await (path === "/builder" ? goBuilder() : goApp());
      await page.reload(); await assertRoute(path);
      assert(await page.getByRole("button", { name: "登录 ArcGIS", exact: true }).isVisible(), "Refresh retained authorization");
      await goBuilder();
      assert(await composer("definition").inputValue() === "" && await pending("definition").count() === 0, "Refresh retained definition dialogue/composer");
      assert(!(await inspector.evaluate((node) => node.open)) && !(await page.locator(".definition-editor").evaluate((node) => node.open)), "Refresh retained disclosure state");
      assert(await activeKey() === installedKey, "Refresh retained generated definition");
      await ensureOpen(page.locator(".definition-editor"));
      assert(equal(JSON.parse(await box("定义 JSON").inputValue()), template), "Refresh retained editor buffer");
      await goApp(); await waitCount(0);
      assert(await composer("record").inputValue() === "" && await pending("record").count() === 0 && await box("设备名称").inputValue() === "", "Refresh retained record composer/candidate/draft");
      assert(await page.evaluate(() => localStorage.length === 0 && sessionStorage.length === 0), "Refresh found persisted memory");
    }
    assert(equal(beforeFresh, { calls: requests.length, auth: authSerial }), "Fresh tab/refresh silently called model or OAuth");
    assert(callbackLoads === exchanges && exchanges === authSerial && exchanges >= 3, "OAuth did not traverse every real callback");
    assert(routeErrors.length === 0 && unexpected.length === 0 && pageErrors.length === 0 && consoleMessages.length === 0, `Fixture/network/browser failures: ${[...routeErrors, ...unexpected, ...pageErrors, ...consoleMessages].join("; ")}`);
    checks.push("native modified-link new tab and both-route refresh start empty in-memory sessions; exact synthetic OAuth/Responses only, no unexpected network/page/console errors");
    return { passed: checks.length, checks, interceptedModelRequests: requests.length, syntheticLogins: exchanges, callbackLoads, unexpectedRequests: unexpected.length, pageErrors, consoleMessages };
  } catch (error) {
    throw new Error(`${error.message}; checks: ${checks.join("; ")}; route: ${page.url()}; fixture errors: ${routeErrors.join("; ")}; UI errors: ${(await page.locator(".dialogue-error, .connection-error").allTextContents().catch(() => [])).join("; ")}`);
  } finally { for (const resolve of holds.values()) resolve(); await context.close(); }
}
