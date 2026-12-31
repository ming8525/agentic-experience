/**
 * Playwright's `test`, each run also held to one rule: "workspace" is the code's word, and neither a user nor a model reads it.
 *
 * What the pages show as they go is watched, their text, tooltips, labels and questions, and what the model is sent. Never class names
 * or other code, nor what a user's own content says: no fixture says it, so any found is ours.
 */

import { expect, test as base } from "@playwright/test";
import { MODEL_URL } from "./stubs.js";

export { expect };
export const test = base.extend<{ codeWords: void }>({
  codeWords: [async ({ context }, use) => {
    const said = new Set<string>();
    context.on("request", (request) => {
      if (request.url() !== MODEL_URL) return;
      for (const [found] of (request.postData() ?? "").matchAll(/.{0,60}workspace.{0,60}/gi)) said.add(`to the model: ${found}`);
    });
    await context.exposeBinding("saysWorkspace", (_source, text: string) => { said.add(`on the page: ${text}`); });
    await context.addInitScript(() => {
      const tell = (text: string | null | undefined) => {
        if (text && /workspace/i.test(text)) void (window as unknown as { saysWorkspace(text: string): Promise<void> }).saysWorkspace(text.slice(0, 200));
      };
      const NAMES = ["title", "aria-label", "aria-description", "placeholder", "alt"];
      const look = (node: Node): void => {
        if (node instanceof Text && !(node.parentElement?.matches("style, script"))) tell(node.data);
        if (!(node instanceof Element) || node.matches("style, script")) return;
        for (const name of NAMES) tell(node.getAttribute(name));
        node.childNodes.forEach(look);
      };
      new MutationObserver((changes) => {
        for (const change of changes) {
          if (change.type === "childList") change.addedNodes.forEach(look);
          else if (change.type === "attributes") tell((change.target as Element).getAttribute(change.attributeName!));
          else look(change.target);
        }
      }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: NAMES });
      const confirm = window.confirm.bind(window);
      window.confirm = (message) => { tell(message); return confirm(message); };
    });
    await use();
    expect([...said], "a user and a model read \"chat\", \"panel\" or \"beside the map\", never \"workspace\"").toEqual([]);
  }, { auto: true }],
});
