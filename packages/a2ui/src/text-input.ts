import { CommonSchemas, z } from "./catalog.js";

/** A line of the author's words on a Host card, its label naming its box; `value` is bound, and the box writes it. */
export const textInputApi = {
  name: "TextInput" as const,
  schema: z.object({ label: CommonSchemas.DynamicString, value: CommonSchemas.DynamicString }).strict(),
};
