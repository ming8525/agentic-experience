/**
 * Progressive disclosure, checked as mechanics rather than taken on trust.
 *
 * A skill is worth having only if its body is *not* in every call. That is the
 * whole claim, and it is the kind of claim that quietly stops being true — a
 * harness change, a different middleware order, and the content is back in the
 * prompt while the directory layout still looks like a skill. So the test is:
 * the name and the description are in the system prompt, the body is not, and
 * `read_file` can reach the body at the path the prompt cites.
 *
 * The skill text is read from the same `.md` files the browser bundles through
 * `?raw`. Node cannot import that, so the loader differs and the content does
 * not; what the bundle-only path is proving is that the import resolves, which
 * is `pnpm build`'s job.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { AIMessage, type BaseMessage } from "@langchain/core/messages";
import type { ChatResult } from "@langchain/core/outputs";

import { createScopeBuilderAgent } from "@agentic-workspace/builder/scope-agent.js";
import { SAMPLE_PROVIDERS } from "@agentic-workspace/providers/registry.js";
import { readSkill, skillFiles } from "@agentic-workspace/core/skills/skill.js";

const GUIDANCE_PATH = new URL("../packages/providers/src/places/place-guidance.md", import.meta.url);
const PLACE_GUIDANCE = readSkill(readFileSync(GUIDANCE_PATH, "utf8"), "place-guidance.md");

/** Records the system prompt as the model actually receives it. */
class PromptProbe extends BaseChatModel {
  prompts: string[] = [];
  readonly toolNames: string[] = [];

  constructor() {
    super({ maxRetries: 0 });
  }

  _llmType(): string {
    return "prompt-probe";
  }

  override bindTools(tools: unknown[]): this {
    for (const entry of tools) {
      const named = entry as { name?: string };
      if (named.name) this.toolNames.push(named.name);
    }
    return this;
  }

  async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    // The system message's content is an array of text parts, one per
    // prompt-producing middleware, so it has to be flattened rather than
    // stringified.
    this.prompts.push(messages
      .filter((message) => message.getType() === "system")
      .map((message) => (typeof message.content === "string"
        ? message.content
        : message.content.map((part) => ("text" in part ? String(part.text) : "")).join("\n")))
      .join("\n"));
    return { generations: [{ text: "ok", message: new AIMessage("ok") }] };
  }
}

test("a SKILL.md is read with its name and description, and a bad one is refused", () => {
  assert.equal(PLACE_GUIDANCE.name, "place-guidance");
  assert.match(PLACE_GUIDANCE.description, /place-map provider/);
  // The name has to match the directory the file is seeded into, or the
  // middleware drops the skill — which looks exactly like a model choosing not
  // to read it, so it is refused here instead.
  assert.throws(() => readSkill("# No front matter", "x.md"), /no YAML front matter/);
  assert.throws(
    () => readSkill("---\nname: Place Guidance\ndescription: x\n---\nbody", "x.md"),
    /not lowercase-and-hyphens/,
  );
  assert.throws(
    () => readSkill("---\nname: ok-name\n---\nbody", "x.md"),
    /needs a description/,
  );
});

test("the seeded path is the one the skills middleware scans", () => {
  const files = skillFiles([PLACE_GUIDANCE]);
  assert.deepEqual(Object.keys(files), ["/skills/place-guidance/SKILL.md"]);
  assert.equal(files["/skills/place-guidance/SKILL.md"]!.content[0], "---");
  // Byte-identical between invocations, so a turn stays reproducible.
  assert.deepEqual(skillFiles([PLACE_GUIDANCE]), files);
});

test("the prompt carries a skill's name and description, and not its body", async () => {
  const model = new PromptProbe();
  const agent = createScopeBuilderAgent({
    registry: SAMPLE_PROVIDERS.capabilities,
    model,
    skills: [PLACE_GUIDANCE],
  });
  await agent.converse([{ role: "user", text: "An app for walks." }]);

  const prompt = model.prompts[0]!;
  assert.match(prompt, /place-guidance/);
  assert.match(prompt, /place-map provider's capabilities/);
  assert.match(prompt, /\/skills\/place-guidance\/SKILL\.md/);

  // The body. If this is ever in the prompt, the skill has stopped paying for
  // itself and is just a file the prompt happens to inline.
  assert.doesNotMatch(prompt, /focusPlace is a camera move/);
  // The harness's own skills boilerplate is ~2 kB, and the body is of the same
  // order, so "is the body in here" is not answerable by a generous bound. This
  // is the strict one: everything always sent, plus the body, is more than the
  // whole prompt — so the body cannot be in it twice over, boilerplate included.
  assert.ok(
    prompt.length < agent.systemPrompt.length + PLACE_GUIDANCE.body.length,
    `the prompt is ${prompt.length} chars, large enough to contain the ${PLACE_GUIDANCE.body.length}-char skill body`,
  );

  // And the body is reachable: `read_file` is mounted, which is the floor the
  // harness forces on us anyway.
  assert.ok(model.toolNames.includes("read_file"));
});

test("with no skills there is no skills section at all", async () => {
  const model = new PromptProbe();
  const agent = createScopeBuilderAgent({ registry: SAMPLE_PROVIDERS.capabilities, model });
  await agent.converse([{ role: "user", text: "An app for walks." }]);
  // A listing of nothing is worse than no listing: it tells the model to go
  // looking for reference material that does not exist.
  assert.doesNotMatch(model.prompts[0]!, /Available Skills/);
});

test("provider guidance is not in the always-sent prompt", async () => {
  // The point of the split. The capability catalogue is the input and is always
  // sent; how to *use* a provider well is reference, is long, and belongs to
  // whoever implements it.
  const agent = createScopeBuilderAgent({
    registry: SAMPLE_PROVIDERS.capabilities,
    model: new PromptProbe(),
    skills: [PLACE_GUIDANCE],
  });
  assert.match(agent.systemPrompt, /findPlaces\(category: string\)/);
  assert.doesNotMatch(agent.systemPrompt, /camera move/);
});
