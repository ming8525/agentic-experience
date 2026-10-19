// Playwright MCP browser_run_code_unsafe(filename). Requires loopback Vite dev on 5174.
// Exercises the public renderer/runtime, with no app debug hook or model request.
async (controlPage) => {
  const context = await controlPage.context().browser().newContext();
  const page = await context.newPage();
  const checks = [];
  const errors = [];
  const external = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await context.route("**/*", async (route) => {
    if (new URL(route.request().url()).origin !== "http://127.0.0.1:5174") {
      external.push(route.request().url());
      await route.abort();
    } else await route.continue();
  });
  const assert = (value, message) => { if (!value) throw new Error(message); };
  const code = () => page.getByRole("textbox", { name: "Specimen code", exact: true });
  try {
    await page.goto("http://127.0.0.1:5174/tests/runtime-gate.html");
    await code().waitFor();
    await page.evaluate(() => window.runtimeGate.capture());
    await code().fill("A");
    await code().fill("");
    assert(!await page.evaluate(() => window.runtimeGate.current()), "Real input ABA retained an old stamp");
    checks.push("real TextField ABA invalidates baseline");

    const nonce = await page.evaluate(() => window.runtimeGate.session.host.getSnapshot().submissionId);
    await page.evaluate(() => window.runtimeGate.capture());
    assert((await page.evaluate(() => window.runtimeGate.apply())).status === "accepted", "Atomic fill rejected");
    assert(await code().inputValue() === "S-042", "Renderer did not display applied text");
    assert(await page.getByRole("textbox", { name: "Custodian (optional)", exact: true }).inputValue() === "林工", "Renderer lost second text binding");
    assert(await page.getByRole("button", { name: "Chilled", exact: true }).getAttribute("aria-pressed") === "true", "Renderer did not display choice array");
    assert(await page.getByLabel("Saved records").textContent() === "0", "Fill saved a record");
    assert(await page.evaluate(() => window.runtimeGate.session.host.getSnapshot().submissionId) === nonce, "Fill rotated nonce");
    assert((await page.evaluate(() => window.runtimeGate.apply())).status === "stale", "Stamp was reusable after fill");
    checks.push("atomic fill updates real text and choice, no Host write or nonce rotation");

    await page.evaluate(() => window.runtimeGate.capture());
    await code().fill("S-043");
    await code().fill("S-042");
    assert(!await page.evaluate(() => window.runtimeGate.current()), "Post-transaction subscription missed input ABA");
    checks.push("replacement dataModel rebind observes subsequent real edits");

    const rejection = await page.evaluate(() => {
      const gate = window.runtimeGate;
      gate.capture();
      const before = gate.session.runtime.getClientDataModel();
      const original = gate.session.runtime.ingestTransaction;
      gate.session.runtime.ingestTransaction = () => false;
      try {
        return { outcome: gate.apply(), unchanged: JSON.stringify(before) === JSON.stringify(gate.session.runtime.getClientDataModel()), current: gate.current() };
      } finally { gate.session.runtime.ingestTransaction = original; }
    });
    assert(rejection.outcome.status === "failed" && rejection.unchanged && rejection.current, "Rejected transaction altered draft or consumed a current stamp");
    assert(await code().inputValue() === "S-042", "Rejected transaction changed rendered text");
    checks.push("explicit rejection preserves entire draft and current stamp");

    await page.getByRole("button", { name: "Save specimen", exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[aria-label="Saved records"]')?.textContent === "1");
    assert(!await page.evaluate(() => window.runtimeGate.current()), "Save retained a previous stamp");
    const record = await page.evaluate(() => window.runtimeGate.session.host.getSnapshot().records[0].data);
    assert(JSON.stringify(record) === JSON.stringify({ specimenCode: "S-042", custodian: "林工", storageMode: "chilled" }), "Original action bindings saved different values");
    assert(await code().inputValue() === "", "Original save did not reset draft");
    checks.push("original renderer save alone appends exact scalar values and resets draft");

    await page.evaluate(() => { window.runtimeGate.capture(); window.runtimeGate.session.refresh(); });
    assert(!await page.evaluate(() => window.runtimeGate.current()), "Equal-value refresh did not invalidate stamp");
    await page.evaluate(() => window.runtimeGate.capture());
    await code().fill("after-refresh");
    assert(!await page.evaluate(() => window.runtimeGate.current()), "Refresh replacement lost subscription");
    await page.evaluate(() => { window.runtimeGate.capture(); window.runtimeGate.session.dispose(); });
    assert(!await page.evaluate(() => window.runtimeGate.current()), "Disposed session kept active stamp");
    checks.push("refresh, replacement edit and disposal invalidate local eligibility");
    assert(errors.length === 0, `Page errors: ${errors.join("; ")}`);
    assert(external.length === 0, "Unexpected external request");
    return { passed: checks.length, checks, errors, externalRequests: external.length };
  } finally { await context.close(); }
}
