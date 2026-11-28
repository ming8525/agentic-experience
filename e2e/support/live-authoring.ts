import { expect, type Locator, type Page } from "@playwright/test";

/** Read just the query parameters that describe a ranking or a locate. No headers or URLs are recorded. */
function watchMapQueries(page: Page) {
  const ranks: { order: string; limit: string | null }[] = [], locates: string[] = [];
  page.on("request", request => {
    const url = new URL(request.url());
    if (!/\/(MapServer|FeatureServer)\/\d+\/query$/i.test(url.pathname)) return;
    const params = url.searchParams;
    if (request.method() === "POST") {
      for (const [k, v] of new URLSearchParams(request.postData() ?? "")) params.set(k, v);
    }
    const order = params.get("orderByFields");
    if (order && params.get("returnGeometry") === "false") ranks.push({ order, limit: params.get("resultRecordCount") });
    const ids = params.get("objectIds");
    if (ids && /^\d+$/.test(ids) && params.get("returnExtentOnly") === "true") locates.push(ids);
  });
  return { ranks, locates };
}

/** Starts signed in on /build. The population prompt is never included in the author's feedback. */
export async function tryAuthoring(page: Page) {
  const wait = { timeout: 120_000 };
  const population = "人口最多的是哪些城市？";
  const { ranks, locates } = watchMapQueries(page);
  const popRank = (from: number) => ranks.slice(from).find(rank => /\b\w*pop\w*\s+DESC\b/i.test(rank.order));
  const controls = (reply: Locator) => reply.locator("[data-surface] > div").getByRole("button");
  const question = "按名称排序，排在前面的城市有哪些？";
  const finishAnswer = async (region: Locator, from: number) => {
    const answers = region.locator(".chat-assistant:not(.chat-earlier *), .chat-error:not(.chat-earlier *)");
    await expect(answers.nth(from)).toBeVisible(wait);
    await expect(region.locator(".chat-error:not(.chat-earlier *)")).toHaveCount(0);
    return answers.nth(from);
  };
  const send = async (region: Locator, text: string) => {
    const box = region.getByRole("textbox");
    await box.fill(text);
    await box.press("Enter");
  };
  await page.getByRole("button", { name: "Choose a map", exact: true }).click();
  const picker = page.getByRole("dialog");
  await picker.getByLabel("Web map item id").fill("504e67e205ca4351989f3806a71a971f");
  await picker.getByRole("button", { name: "Open" }).click();
  const preview = page.getByRole("region", { name: "Preview", exact: true }), builder = page.locator(".builder-conversation");
  await expect(preview).toHaveCount(0);
  await expect(builder.getByRole("button", { name: "Explore app ideas" })).toBeEnabled(wait);
  await send(builder, "帮我起草一个给同事查阅和比较城市的应用。");
  // Written, the draft shows in Design; the preview is entered by hand, afresh each time.
  const enterPreview = page.getByRole("button", { name: "Preview", exact: true });
  await enterPreview.click(wait);
  await expect(preview.getByRole("textbox")).toBeEnabled(wait);
  await send(preview, population);
  const baseline = await finishAnswer(preview, 1);
  const locateName = /locate|zoom|定位/i;
  const locateButtons = (reply: Locator) => controls(reply).and(reply.getByRole("button", { name: locateName }));
  console.log("Population baseline:", popRank(0), "locate buttons:", await locateButtons(baseline).count());
  expect(popRank(0), "the baseline must actually rank by population").toBeDefined();
  console.log("Trying the name question in the written draft.");
  await send(preview, question);
  const byName = preview.getByRole("group", { name: "Q&A: " + question, exact: true });
  await byName.getByRole("button", { name: "Reference in Builder" }).click(wait);
  console.log("Selected the preview answer; asking for the lasting change.");
  await send(builder, "列表太长了。默认给三项，每项都能点到地图上；只问总数就给数字。");
  const preference = builder.locator(".builder-summary-guidance");
  await expect(preference).toBeVisible(wait);
  const accepted = await preference.innerText();
  console.log("Purpose:", await builder.locator(".builder-summary-intent").innerText(), "Preference:", accepted);
  console.log("Wrote the preference; retrying.");
  await enterPreview.click(wait);
  await send(preview, question);
  const answer = await finishAnswer(preview, 1);
  await expect(answer).toContainText(/Abbeville/i);
  await expect(answer).toContainText(/Aberdeen/i);
  await expect(answer.locator("[data-surface] > div").getByRole("button")).toHaveCount(3, wait);
  await answer.locator("[data-surface] > div").getByRole("button").first().click();
  await expect(preview.locator(".chat-note").filter({ hasText: /Zoomed to and highlighted 1 feature/ })).toBeVisible(wait);
  console.log("Retry located a feature; changing only the purpose.");
  const initialPurpose = await builder.locator(".builder-summary-intent").innerText();
  await send(builder, "只改用途：给交接班同事核对城市清单。");
  await expect(builder.locator(".builder-summary-intent")).not.toHaveText(initialPurpose, wait);
  await expect(preference).toHaveText(accepted);
  await page.getByRole("button", { name: "Save", exact: true }).click(wait);
  await page.getByRole("link", { name: "Open app" }).click();
  await page.reload();
  const app = page.locator(".map-app-chat");
  console.log("Saved and reopened; first ask the population question without a reminder.");
  const start = ranks.length;
  await send(app, population);
  const saved = await finishAnswer(app, 1);
  const transferred = popRank(start);
  console.log("Population after reopen:", transferred);
  expect(transferred, "population order, not the name order of the example").toBeDefined();
  expect(transferred!.limit, "the population query uses the new list size").toBe("3");
  const names = [/New York|纽约/i, /Los Angeles|洛杉矶/i, /Chicago|芝加哥/i];
  const text = await saved.innerText();
  const positions = names.map(name => text.search(name));
  expect(positions.every((p, i) => p >= 0 && (i === 0 || p > positions[i - 1]!)), "top three cities in population order").toBe(true);
  // A list can also offer follow-up buttons. Check each locate by its map action.
  const buttons = locateButtons(saved);
  await expect(buttons).toHaveCount(3);
  const clicked = [];
  for (let i = 0; i < 3; i++) {
    const mark = locates.length;
    await buttons.nth(i).click();
    await expect.poll(() => locates.length).toBeGreaterThan(mark);
    clicked.push(locates[mark]);
  }
  expect(new Set(clicked).size, "three different features were located").toBe(3);
  console.log("Located object IDs:", clicked.join(", "));
  await send(app, "这张图里总共有多少座城市？");
  const count = await finishAnswer(app, 2);
  await expect(count).toContainText(/3[,，\s]?557/, wait);
  await expect(controls(count)).toHaveCount(0);
  console.log("Count control:", await count.innerText());
}
