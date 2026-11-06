/**
 * Which skills this build ships, and where their text comes from.
 *
 * Separate from `skill.ts` because this is the only file that needs a bundler:
 * `?raw` is Vite's, so importing this from a Node test would fail on the file
 * extension. Everything mechanical lives next door and is tested there against
 * the same files read from disk; what is proven only by `pnpm build` is that
 * these two imports resolve.
 *
 * `place-guidance.md` sits beside `place-capabilities.json` rather than in this
 * directory, which is the whole argument for it being a skill at all: the
 * provider ships its own advice, in its own folder, and the builder's prompt
 * stays ignorant of maps.
 */

import placeGuidance from "./places/place-guidance.md?raw";
import { readSkill, type AgentSkill } from "@agentic-workspace/core/skills/skill.js";

/**
 * Guidance keyed by the provider that ships it.
 *
 * An app only needs the guidance for providers it can actually reach, which is
 * what `skillsForProviders` is for: a food-only app should not be told how to
 * use a map it cannot touch.
 */
const BY_PROVIDER: Readonly<Record<string, AgentSkill>> = {
  "place-map": readSkill(placeGuidance, "src/places/place-guidance.md"),
};

/** Every skill this build has, for a builder that can see every provider. */
export const ALL_SKILLS: readonly AgentSkill[] = Object.values(BY_PROVIDER);

export function skillsForProviders(providers: readonly string[]): readonly AgentSkill[] {
  return providers.map((provider) => BY_PROVIDER[provider]).filter((skill): skill is AgentSkill => !!skill);
}
