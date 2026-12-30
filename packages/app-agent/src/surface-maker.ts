/**
 * One saved surface made or changed by the surface agent, whoever asks for it: the builder for the app it writes, or an
 * author for a panel they save as an app. It is made on a still session of its own, so nothing it asks is a
 * conversation's or moves the map, then its inputs are tried once by the Host (`surface-trial.ts`).
 */

import type { ConnectionSettings } from "@agentic-workspace/core/model/dialogue-safety.js";
import type { BaseLanguageModel } from "@langchain/core/language_models/base";
import type { UsageLabel } from "@agentic-workspace/core/model/model-usage.js";
import { reportSurfaceTrial, type SurfaceFlag, type SurfaceMeasure } from "@agentic-workspace/core/model/surface-measures.js";
import type { TurnActivity } from "@agentic-workspace/core/model/tool-loop.js";
import type { SavedSurface } from "@agentic-workspace/definition/app-definition.js";
import type { MapPort } from "@agentic-workspace/map/port.js";
import type { ReadingQuestion } from "@agentic-workspace/map/results.js";
import { createSchemaIndex } from "@agentic-workspace/map/schema-index.js";
import { createMapSession } from "@agentic-workspace/map/session.js";
import type { AnswerCatalog } from "./answer-catalog.js";
import { createSurfaceAgent } from "./surface-agent.js";
import type { SurfaceRequest } from "./surface-prompt.js";
import { trySurface } from "./surface-trial.js";

export interface MakerOptions {
  readonly port: MapPort;
  readonly catalog: AnswerCatalog;
  readonly intent: string;
  readonly guidance?: string;
  readonly connection?: ConnectionSettings;
  readonly model?: BaseLanguageModel;
  /** Questions asked and answered before, asked no more. */
  readonly asked?: readonly ReadingQuestion[];
  readonly usage?: UsageLabel;
  onCalled?(name: string, summary: string): void;
  onActivity?(activity: TurnActivity): void;
}

export type SurfaceMade = {
  readonly saved: SavedSurface;
  /** What the model said of it. */
  readonly said: string;
  readonly measure?: SurfaceMeasure;
  readonly advised?: readonly SurfaceFlag[];
  readonly kept?: string;
  readonly unasked?: readonly ReadingQuestion[];
  /** What the Host's trial of its inputs found, a line each for its author. */
  readonly tried?: readonly string[];
} | {
  /** Why none was made. */
  readonly problem: string;
};

export async function makeSavedSurface(
  { port, catalog, asked, ...options }: MakerOptions, request: Pick<SurfaceRequest, "instructions" | "brief" | "have" | "revise" | "change">, signal?: AbortSignal,
): Promise<SurfaceMade> {
  const schema = createSchemaIndex(port.layers);
  // Let go once the surface is made.
  const session = createMapSession(port, { describeFirst: schema.describeFirst, still: true, ...(asked ? { asked } : {}) });
  const agent = createSurfaceAgent({ catalog, session, ...options });
  try {
    const outcome = await agent.generate({ ...request, schema: await schema.describe(request.instructions), mapState: await session.describeState(), surfaceId: "builder-surface" }, signal);
    if (!outcome.saved) return { problem: `The app's assistant said: ${outcome.text || "nothing"}` };
    session.dispose();
    // The agent's session let go, its inputs tried once, on the surface as saved, by the Host alone: what fails is its author's.
    const trial = await trySurface(outcome.saved, { port, describeFirst: schema.describeFirst, catalog });
    reportSurfaceTrial({ key: outcome.saved.key, title: outcome.saved.title, tried: trial.tried });
    return {
      saved: outcome.saved, said: outcome.text, ...(outcome.measure ? { measure: outcome.measure } : {}), ...(outcome.advised ? { advised: outcome.advised } : {}),
      ...(outcome.kept ? { kept: outcome.kept } : {}), ...(outcome.unasked?.length ? { unasked: outcome.unasked } : {}), ...(trial.lines.length > 0 ? { tried: trial.lines } : {}),
    };
  } catch (error) {
    const detail = error instanceof Error && "detail" in error && error.detail ? ` (${String(error.detail)})` : "";
    return { problem: `${error instanceof Error ? error.message : String(error)}${detail}` };
  } finally {
    session.dispose();
  }
}
