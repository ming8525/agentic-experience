import { CommonSchemas, z } from "./catalog.js";

/** Separate the content a reader can unfold from the action that must remain visible. */
export const actionCardApi = {
  name: "ActionCard" as const,
  schema: z.object({ body: CommonSchemas.Child, action: CommonSchemas.Child }).strict(),
};
