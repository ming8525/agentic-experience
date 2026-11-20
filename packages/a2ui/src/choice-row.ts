import { CommonSchemas, z } from "./catalog.js";

/** One option with enough context to choose it; the whole row performs one action. */
export const choiceRowApi = {
  name: "ChoiceRow" as const,
  schema: z.object({
    title: CommonSchemas.DynamicString, description: CommonSchemas.DynamicString,
    enabled: CommonSchemas.DynamicBoolean, action: CommonSchemas.Action,
  }).strict(),
};
