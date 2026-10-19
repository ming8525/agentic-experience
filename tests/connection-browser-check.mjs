// Playwright MCP browser_run_code_unsafe(filename). Self-contained, preview on 4174.
// Only isolated synthetic authorization/code/token/model responses; no real SSO or model call.
async (controlPage) => {
  const context = await controlPage.context().browser().newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  const origin = "http://127.0.0.1:4174", portal = "https://devext.arcgis.com", enterprise = "https://portal-fixture.invalid/enterprise";
  const checks = [], unexpected = [], routeErrors = [], pageErrors = [], consoleMessages = [], modelRequests = [];
  const grants = new Map(), holds = new Map(), tokens = new Set(), observedCallbackCodes = new Set();
  let authMode = "auto", modelMode = "proposal", authCount = 0, exchanges = 0, serial = 0, callbackLoads = 0;
  let template, currentToken;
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
  const strings = (value) => typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(strings) : [];
  const wait = async (predicate, label) => {
    const deadline = Date.now() + 15000;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error(`Timed out: ${label}; ${routeErrors.join("; ")}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };
  const hold = (key) => new Promise((resolve) => { assert(!holds.has(key), "Duplicate hold"); holds.set(key, resolve); });
  const release = (key) => { assert(holds.has(key), "Missing held request"); holds.get(key)(); holds.delete(key); };
  const advanceAppClock = async (milliseconds) => {
    // page.clock.fastForward is CONTEXT-wide in Playwright: it installs a log in
    // every page and awaits all frames, including the held-navigation popup that
    // the application's timeout closes. Drive only the surviving main frame.
    // __pwClock is Playwright's TEST-INJECTED clock, not an application/debug API.
    // Keep this explicit dependency shape-checked and fail within a Node deadline;
    // neither clock failures nor the following business assertions are swallowed.
    let deadline;
    try {
      const elapsed = await Promise.race([
        page.evaluate(async (milliseconds) => {
          const controller = globalThis.__pwClock?.controller;
          if (!controller || typeof controller.fastForward !== "function") throw new Error("Expected Playwright test-injected main-frame clock controller");
          const before = Date.now();
          await controller.fastForward(milliseconds);
          return Date.now() - before;
        }, milliseconds),
        new Promise((_, reject) => { deadline = setTimeout(() => reject(new Error("Timed out advancing the main-frame test clock (15s Node deadline)")), 15000); }),
      ]);
      assert(elapsed >= milliseconds, "Main-frame test clock did not advance by the requested duration");
    } finally { clearTimeout(deadline); }
  };
  const releaseAuthorize = async () => {
    const grant = [...grants.values()].at(-1);
    assert(grant?.mode === "hold-authorize" && !grant.settled, "Missing pending synthetic authorization");
    release("authorize");
    await wait(() => grant.settled, "late authorization route finishes after popup closure");
  };
  const observe = (tab) => {
    tab.on("pageerror", (error) => pageErrors.push(error.message));
    tab.on("console", (message) => { if (["error", "warning"].includes(message.type())) consoleMessages.push(message.text()); });
  };
  observe(page); context.on("page", observe);
  // Routes only handle the first URL of a redirect chain; request events also
  // observe the real local callback navigation after the intercepted OAuth 302.
  context.on("request", (request) => {
    const url = new URL(request.url());
    if (!request.isNavigationRequest() || url.origin !== origin || url.pathname !== "/oauth-callback.html") return;
    callbackLoads++;
    const code = url.searchParams.get("code");
    if (code && /^SYNTHETIC-lifecycle-code-[1-9]\d*$/.test(code)) observedCallbackCodes.add(code);
  });
  const json = (route, body, status = 200) => route.fulfill({ status, headers: { "access-control-allow-origin": origin }, contentType: "application/json", body: JSON.stringify(body) });
  const completed = (output) => ({ id: "SYNTHETIC-response", object: "response", status: "completed", error: null, incomplete_details: null, output });
  const text = () => ({ type: "message", id: "SYNTHETIC-text", role: "assistant", status: "completed", content: [{ type: "output_text", text: "合成候选已校验，尚未填入或保存。", annotations: [] }] });
  await context.route("**/*", async (route) => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin === origin) return route.continue();
    const root = [portal, enterprise].find((root) => request.url().startsWith(`${root}/sharing/rest/oauth2/`));
    try {
      if (root && url.origin + url.pathname === `${root}/sharing/rest/oauth2/authorize`) {
        assert(request.method() === "GET" && request.isNavigationRequest(), "Authorize is not popup GET");
        assert(url.searchParams.get("client_id") === "HpuiPucqx1hl0T0P" && url.searchParams.get("response_type") === "code", "Wrong public OAuth client/flow");
        assert(url.searchParams.get("redirect_uri") === `${origin}/oauth-callback.html` && url.searchParams.get("code_challenge_method") === "S256", "Wrong callback/PKCE method");
        assert(/^[A-Za-z0-9_-]{43}$/.test(url.searchParams.get("state")), "Missing random state");
        assert(!url.searchParams.has("client_secret"), "Client secret in browser");
        const code = `SYNTHETIC-lifecycle-code-${++authCount}`;
        const grant = { root, state: url.searchParams.get("state"), challenge: url.searchParams.get("code_challenge"), mode: authMode, code, settled: false };
        grants.set(code, grant);
        try {
          if (grant.mode === "hold-authorize") await hold("authorize");
          const query = new URLSearchParams({ code, state: grant.state });
          await route.fulfill({ status: 302, headers: { location: `${origin}/oauth-callback.html?${query}`, "cache-control": "no-store" } }).catch((error) => { if (grant.mode !== "hold-authorize") throw error; });
        } finally { grant.settled = true; }
        return;
      }
      if (root && url.origin + url.pathname === `${root}/sharing/rest/oauth2/token` && !url.search) {
        if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": origin, "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type" } });
        assert(request.method() === "POST", "Token exchange is not POST");
        const body = new URLSearchParams(request.postData()), headers = await request.allHeaders();
        const grant = grants.get(body.get("code"));
        assert(grant && grant.root === root, "Reused/foreign synthetic code");
        assert(observedCallbackCodes.has(body.get("code")), "Token exchange bypassed the corresponding real local callback navigation");
        grants.delete(body.get("code"));
        assert(!headers.cookie && !headers.authorization && !headers.referer, "Token exchange leaked cookie/auth/referrer");
        assert(body.get("client_id") === "HpuiPucqx1hl0T0P" && body.get("grant_type") === "authorization_code" && body.get("redirect_uri") === `${origin}/oauth-callback.html`, "Wrong token grant");
        assert(equal([...body.keys()].sort(), ["f", "client_id", "grant_type", "redirect_uri", "code", "code_verifier"].sort()), "Unexpected token request field");
        const digest = await page.evaluate(async (verifier) => {
          const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
          return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
        }, body.get("code_verifier"));
        assert(digest === grant.challenge, "PKCE verification failed");
        const token = `SYNTHETIC-lifecycle-token-${++exchanges}-NOT-REAL`;
        tokens.add(token);
        currentToken = token; // A late held response must not overwrite the fixture's newer expectation.
        if (grant.mode === "hold-token") await hold("token");
        await json(route, { access_token: token, expires_in: 3600, token_type: "bearer", refresh_token: "SYNTHETIC-never-used-refresh" }).catch((error) => { if (grant.mode !== "hold-token") throw error; });
        return;
      }
      const model = ["gpt-6-astra", "gpt-6-sol"].find((model) => request.url() === `https://aimodelsdev.arcgis.com/${model}/openai/v1/responses`);
      if (!model) { unexpected.push(request.url()); await route.abort(); return; }
      if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": origin, "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type,x-esri-authorization" } });
      const body = request.postDataJSON(), headers = await request.allHeaders(), mode = modelMode;
      assert(request.method() === "POST" && body.model === model, "Wrong model profile target");
      assert(headers["x-esri-authorization"] === `Bearer ${currentToken}`, "Request did not use current runtime credential");
      assert(!headers.authorization && !headers.cookie && !headers.referer, "Unexpected model credential/referrer header");
      assert(body.stream === false && body.store === false && body.parallel_tool_calls === false && equal(body.include, ["reasoning.encrypted_content"]), "Transport flags changed");
      assert(body.tools.length === 1 && ["propose_definition", "propose_record_draft"].includes(body.tools[0].name), "Unexpected capability");
      for (const token of tokens) assert(!JSON.stringify(body).includes(token), "Token entered model input");
      modelRequests.push({ model, mode });
      if (mode === "hold401") { await hold("model401"); await json(route, { error: { code: 401, message: "SYNTHETIC-private-error" } }, 401).catch(() => {}); return; }
      if (mode === "permission") return json(route, { error: { code: 403, message: "SYNTHETIC-private-error" } }, 403);
      if (mode === "authentication") return json(route, { error: { code: 498, message: "SYNTHETIC-private-error" } }, 401);
      const feedback = body.input.filter((item) => item.type === "function_call_output");
      if (feedback.length) {
        for (const item of feedback) {
          const result = JSON.parse(item.output);
          assert(result.ok === true, `Synthetic ${body.tools[0].name} rejected: ${JSON.stringify(result)}`);
        }
        return json(route, completed([text()]));
      }
      let args;
      if (body.tools[0].name === "propose_definition") {
        const identity = JSON.parse(strings(body.input).join("\n").match(/APP-ISSUED IDENTITY \(exact; never invent or reuse an old revision\): (\{[^\n]+\})/)[1]);
        args = structuredClone(template); args.id = identity.id; args.version = identity.version;
        args.uiMessages[0].createSurface.catalogId = identity.catalogId;
        // Manual fixtures allow omitted Text variants; generated proposals do not.
        for (const message of args.uiMessages) if ("updateComponents" in message) {
          for (const component of message.updateComponents.components) {
            if (component.component === "Text" && typeof component.text === "string") component.variant = component.id === "heading" ? "h2" : "caption";
          }
        }
      } else {
        const contract = JSON.parse(strings(body.input).join("\n").match(/ALLOWLISTED RECORD CONTRACT:\n([^\n]+)/)[1]);
        args = { values: Object.fromEntries(Object.entries(contract.fields).map(([key, field]) => [key, field.options?.[0]?.value ?? contract.dataSchema.properties[key].enum?.[0] ?? `SYNTHETIC-${key}`])) };
      }
      return json(route, completed([{ type: "function_call", id: `SYNTHETIC-item-${serial}`, call_id: `SYNTHETIC-call-${serial}`, name: body.tools[0].name, arguments: JSON.stringify(args), status: "completed" }]));
    } catch (error) { routeErrors.push(error.message); await route.abort().catch(() => {}); }
  });
  const builder = page.locator('section[aria-label="对话生成定义"]'), record = page.locator('section[aria-label="对话填写记录"]');
  const definitionCandidate = () => builder.getByRole("button", { name: "确认并启用", exact: true });
  const recordCandidate = () => record.getByRole("button", { name: "确认填入表单", exact: true });
  const modelSelect = page.getByRole("combobox", { name: "模型", exact: true });
  const portalInput = page.getByRole("textbox", { name: "Portal URL", exact: true });
  const editor = page.getByRole("textbox", { name: "定义 JSON", exact: true });
  const login = async (mode = "auto", finish = true) => {
    authMode = mode;
    const [popup] = await Promise.all([
      page.waitForEvent("popup", { timeout: 15000 }),
      page.getByRole("button", { name: /^(重新)?登录 ArcGIS$/ }).click(),
    ]);
    if (finish) {
      await page.getByRole("button", { name: "断开连接", exact: true }).waitFor();
      await wait(() => popup.isClosed(), "successful login closes its exact popup");
    }
    return popup;
  };
  const send = async (domain, mode = "proposal") => {
    await (domain === "definition" ? goBuilder() : goApp());
    modelMode = mode;
    await page.getByRole("textbox", { name: domain === "definition" ? "描述需求" : "描述本条记录", exact: true }).fill(`SYNTHETIC-${domain}-${++serial}`);
    await (domain === "definition" ? builder : record).getByRole("button", { name: domain === "definition" ? "发送需求" : "发送记录描述", exact: true }).click();
  };
  // both/cleared/preserved finish on /app, after checking each mounted domain.
  const both = async () => { await send("definition"); await definitionCandidate().waitFor(); await send("record"); await recordCandidate().waitFor(); };
  const cleared = async () => {
    await goBuilder();
    assert(await definitionCandidate().count() === 0, "Connection transition retained definition candidate");
    assert(!(await builder.locator(".dialogue-transcript").textContent()).includes("SYNTHETIC-definition"), "Retained definition conversation");
    await goApp();
    assert(await recordCandidate().count() === 0, "Connection transition retained record candidate");
    assert(!(await record.locator(".dialogue-transcript").textContent()).includes("SYNTHETIC-record"), "Retained record conversation");
  };
  const saveCount = (count) => page.waitForFunction((count) => document.querySelector('[aria-label="已保存记录数"]')?.textContent === String(count), count);
  let saved, draftLabel = "设备名称", draftValue = "SYNTHETIC-manual-draft", editorValue;
  const preserved = async () => {
    await goBuilder();
    assert(await editor.inputValue() === editorValue, "Connection changed editor buffer");
    await goApp();
    assert(await page.locator(".record-list").textContent() === saved, "Connection changed Host records/receipts");
    assert(await page.getByRole("textbox", { name: draftLabel, exact: true }).inputValue() === draftValue, "Connection changed manual draft");
  };
  try {
    await page.clock.install();
    await page.goto(`${origin}/builder`); await assertRoute("/builder");
    await goApp(); await saveCount(0); await goBuilder();
    assert(await modelSelect.inputValue() === "gpt-6-astra" && equal(await page.locator("#model-profile option").allTextContents(), ["GPT-6 Astra", "GPT-6 Sol"]), "Wrong built-in defaults");
    assert(await portalInput.inputValue() === portal, "Wrong Portal default");
    assert(authCount === 0 && exchanges === 0 && modelRequests.length === 0, "Initial load made outbound call");
    await page.locator(".definition-editor summary").click();
    template = JSON.parse(await editor.inputValue());
    editorValue = "SYNTHETIC-unsubmitted-editor-buffer"; await editor.fill(editorValue);
    await goApp();
    await page.getByRole("textbox", { name: draftLabel, exact: true }).fill("SYNTHETIC-saved-record");
    await page.getByRole("button", { name: "正常", exact: true }).click();
    await page.getByRole("button", { name: "保存记录", exact: true }).click(); await saveCount(1);
    await page.getByRole("textbox", { name: draftLabel, exact: true }).fill(draftValue);
    saved = await page.locator(".record-list").textContent();
    await login(); await preserved();
    assert(modelRequests.length === 0, "Login called model");
    await both(); await preserved();
    const beforeSwitch = { authCount, exchanges, calls: modelRequests.length };
    await modelSelect.selectOption("gpt-6-sol"); await cleared(); await preserved();
    assert(await page.getByRole("button", { name: "断开连接", exact: true }).isVisible(), "Model change dropped same-Portal credential");
    assert(equal(beforeSwitch, { authCount, exchanges, calls: modelRequests.length }), "Model selection called network");
    await both(); assert(modelRequests.at(-1).model === "gpt-6-sol", "Sol did not use its explicit profile");
    checks.push("Astra default, both model profiles, full PKCE login, no automatic model calls, both candidate resets preserve business/editor state");

    await portalInput.fill(`${enterprise}/sharing/rest`); await cleared(); await preserved();
    assert(await page.getByRole("button", { name: "断开连接", exact: true }).count() === 0, "Portal edit retained credential");
    await login(); await both();
    assert(modelRequests.at(-1).model === "gpt-6-sol", "Enterprise Portal changed model endpoint");
    await page.getByRole("button", { name: "断开连接", exact: true }).click(); await cleared(); await preserved();
    await portalInput.fill(portal); await login(); await both();
    await advanceAppClock(3600_001);
    await page.locator(".connection-actions [role=status]").filter({ hasText: "凭据已过期" }).waitFor();
    await cleared(); await preserved();
    assert(await page.getByRole("button", { name: "断开连接", exact: true }).count() === 0, "Expiry retained credential");
    checks.push("Enterprise path normalization, fixed model endpoint, disconnect and clock-driven expiry clear both candidates but preserve business state");

    const exchangesBeforeRevocation = exchanges;
    const assertRevokedPopup = async (popup, reason) => {
      await wait(() => popup.isClosed(), `${reason} closes its exact popup`);
      await releaseAuthorize(); // Finish the old intercepted route before another login starts.
      assert(!page.isClosed(), `${reason} closed the main application page`);
      assert(exchanges === exchangesBeforeRevocation, `${reason} allowed a late token exchange`);
      assert(await page.getByRole("button", { name: "取消登录", exact: true }).count() === 0, `${reason} retained pending auth`);
      assert(await page.getByRole("button", { name: "断开连接", exact: true }).count() === 0, `${reason} installed late authorization`);
      await cleared(); await preserved();
    };
    const cancelledPopup = await login("hold-authorize", false); await wait(() => holds.has("authorize"), "pending authorize");
    await page.getByRole("button", { name: "取消登录", exact: true }).click();
    await assertRevokedPopup(cancelledPopup, "cancel");
    const switchedPopup = await login("hold-authorize", false); await wait(() => holds.has("authorize"), "pending authorize before model switch");
    await modelSelect.selectOption("gpt-6-astra");
    await assertRevokedPopup(switchedPopup, "model switch");
    const closedPopup = await login("hold-authorize", false); await wait(() => holds.has("authorize"), "pending authorize before close");
    await closedPopup.close();
    await page.locator(".connection-error").filter({ hasText: "登录窗口已关闭" }).waitFor();
    await assertRevokedPopup(closedPopup, "popup closure");
    const timedOutPopup = await login("hold-authorize", false); await wait(() => holds.has("authorize"), "pending authorize before timeout");
    assert(!timedOutPopup.isClosed(), "Timeout must begin with the actual authorization popup open");
    await advanceAppClock(120_001);
    await page.locator(".connection-error").filter({ hasText: "超时" }).waitFor();
    await assertRevokedPopup(timedOutPopup, "timeout");
    checks.push("cancel, popup closure, model change during login and timeout cannot install late authorization");

    await login("hold-token", false); await wait(() => holds.has("token"), "pending exchange before definition replacement");
    await goBuilder();
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: /^访谈记录 / }).click();
    await assertRoute("/builder");
    template = JSON.parse(await editor.inputValue());
    await goApp();
    await page.getByRole("textbox", { name: "受访者", exact: true }).waitFor();
    await page.getByRole("textbox", { name: "受访者", exact: true }).fill("SYNTHETIC-new-session-saved");
    await page.getByRole("textbox", { name: "访谈主题", exact: true }).fill("SYNTHETIC-topic");
    await page.getByRole("textbox", { name: "访谈摘要", exact: true }).fill("SYNTHETIC-summary");
    await page.getByRole("button", { name: "保存记录", exact: true }).click(); await saveCount(1);
    draftLabel = "受访者"; draftValue = "SYNTHETIC-new-session-draft";
    await page.getByRole("textbox", { name: draftLabel, exact: true }).fill(draftValue);
    saved = await page.locator(".record-list").textContent();
    await goBuilder();
    editorValue = "SYNTHETIC-new-editor-buffer"; await editor.fill(editorValue);
    await goApp();
    release("token"); await page.getByRole("button", { name: "断开连接", exact: true }).waitFor();
    assert((await record.locator(".dialogue-notice").textContent()).includes("本应用已取得短期授权"), "Async login reset a disposed controller instead of the new active record controller");
    await preserved(); await both();
    checks.push("pending auth completes after definition replacement and resets the latest active record controller without losing its draft/records/editor");

    await send("record", "permission"); await record.locator(".dialogue-error").waitFor();
    assert(await page.getByRole("button", { name: "断开连接", exact: true }).isVisible(), "403 incorrectly revoked auth");
    await goBuilder();
    assert(await definitionCandidate().count() === 1, "403 revoked independent definition candidate");
    await goApp();
    await send("record"); await recordCandidate().waitFor();
    await send("record", "hold401"); await wait(() => holds.has("model401"), "old 401");
    await login(); const newAuth = exchanges;
    release("model401");
    await send("record"); await recordCandidate().waitFor();
    assert(exchanges === newAuth && await page.getByRole("button", { name: "断开连接", exact: true }).isVisible(), "Old 401 revoked a new login");
    await send("definition"); await definitionCandidate().waitFor();
    await send("record", "authentication"); await page.locator(".connection-error").waitFor(); await cleared(); await preserved();
    assert(await page.getByRole("button", { name: "断开连接", exact: true }).count() === 0, "Current 401 did not revoke credential");
    await login();
    checks.push("403 is permission-only; late cancelled 401 cannot revoke newer login; current invalid credential clears both dialogues and requires login");

    await login("hold-token", false); await wait(() => holds.has("token"), "cancelled exchange");
    await page.getByRole("button", { name: "取消登录", exact: true }).click();
    await login(); const activeToken = currentToken;
    release("token"); await page.waitForTimeout(50);
    assert(currentToken === activeToken, "Late fixture response changed expected current credential");
    await send("record"); await recordCandidate().waitFor(); await preserved();
    checks.push("late cancelled token exchange cannot replace or clear a newer login");

    await page.setViewportSize({ width: 390, height: 844 });
    assert(await modelSelect.inputValue() === "gpt-6-astra", "Keyboard test must start on Astra");
    await modelSelect.focus();
    assert(await modelSelect.evaluate((node) => document.activeElement === node), "Model dropdown did not receive keyboard focus");
    // Native typeahead avoids macOS select-menu CDP arrow keys that deliver events without changing selection.
    await page.keyboard.type("GPT-6 Sol", { delay: 50 }); await page.keyboard.press("Tab");
    assert(await modelSelect.inputValue() === "gpt-6-sol", "Keyboard model dropdown failed");
    await cleared(); await preserved();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Connection UI overflows 390px");
    let rendered = await page.locator("body").innerText();
    await goBuilder();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Builder connection UI overflows 390px");
    rendered += await page.locator("body").innerText();
    await goApp();
    for (const value of [...tokens, "SYNTHETIC-never-used-refresh", "SYNTHETIC-lifecycle-code"]) assert(!rendered.includes(value), "Credential/code leaked to UI");
    assert(await page.evaluate(() => localStorage.length === 0 && sessionStorage.length === 0), "App persisted authorization/settings");
    const callsBeforeReload = modelRequests.length, authBeforeReload = authCount;
    await page.reload(); await saveCount(0);
    assert(await page.getByRole("button", { name: "登录 ArcGIS", exact: true }).isVisible(), "Reload restored authorization");
    assert(await modelSelect.inputValue() === "gpt-6-astra" && await portalInput.inputValue() === portal, "Reload retained connection selection");
    assert(modelRequests.length === callsBeforeReload && authCount === authBeforeReload, "Reload silently called network");
    checks.push("390px keyboard dropdown, no credential UI/storage, refresh loses auth and selection without network");

    const standalone = await context.newPage();
    await standalone.goto(`${origin}/oauth-callback.html?state=${"s".repeat(43)}&error=SYNTHETIC-RAW-ERROR&error_description=SYNTHETIC-PRIVATE`);
    await standalone.getByRole("status").filter({ hasText: "授权返回已处理" }).waitFor();
    assert(standalone.url() === `${origin}/oauth-callback.html`, "Callback did not clear auth query");
    assert(await standalone.locator("#root, input, textarea, .app-shell").count() === 0, "Callback mounted Host/application");
    assert(!(await standalone.locator("body").textContent()).includes("SYNTHETIC"), "Callback echoed remote error");
    assert(await standalone.locator('meta[name="referrer"]').getAttribute("content") === "no-referrer", "Callback lacks no-referrer");
    assert(await standalone.evaluate(() => localStorage.length === 0 && sessionStorage.length === 0), "Callback persisted data");
    await standalone.close();
    assert(callbackLoads >= exchanges + 1, "Tests bypassed real callback HTML");
    assert(routeErrors.length === 0 && unexpected.length === 0 && pageErrors.length === 0, `Unexpected fixture/network/page failures: ${routeErrors.join("; ")}; ${unexpected.join("; ")}; ${pageErrors.join("; ")}`);
    assert(consoleMessages.length === 2 && consoleMessages.some((message) => /403/.test(message)) && consoleMessages.some((message) => /401/.test(message)), `Unexpected main/popup console: ${consoleMessages.join("; ")}`);
    checks.push("independent built callback clears query, suppresses remote errors, mounts no Host; exact intercepted network and popup console monitoring");
    return { passed: checks.length, checks, syntheticAuthorizeRequests: authCount, syntheticExchanges: exchanges, callbackLoads, interceptedModelRequests: modelRequests.length, unexpectedRequests: unexpected.length, pageErrors };
  } catch (error) {
    const errors = await page.locator(".dialogue-error, .connection-error").allTextContents().catch(() => []);
    throw new Error(`${error.message}; completed checks: ${checks.join("; ")}; fixture errors: ${routeErrors.join("; ")}; UI errors: ${errors.join("; ")}; auth/callback counts: ${JSON.stringify({ authCount, exchanges, callbackLoads, observedCallbackCodes: observedCallbackCodes.size })}; model requests: ${JSON.stringify(modelRequests)}`);
  } finally { for (const resolve of holds.values()) resolve(); await context.close(); }
}
