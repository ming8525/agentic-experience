/**
 * One answer's renderer: its own processor, its own surface, its own data
 * model. A chat scrolls back, and an answer from three turns ago must still
 * show what it showed, so nothing is shared between answers.
 *
 * The same object runs headless (tests, through `NodeResolver`) and drawn
 * (`SurfaceView`), so what the tests click is what the page clicks.
 */

import type { AgentToRendererMessage } from "@a2ui/agent";
import { MessageProcessor, type ActionPayload, type Catalog, type ComponentApi, type SurfaceModel } from "@a2ui/web_core/v1_0";

export type { ActionPayload };

export interface AnswerSurfaceHandlers {
  /** A button's event: its name, and its context resolved against the data. */
  onAction?(action: ActionPayload): void;
  /** Anything the renderer refused or failed at. */
  onError?(message: string): void;
}

export interface AnswerSurface<T extends ComponentApi = ComponentApi> {
  readonly catalog: Catalog<T>;
  readonly processor: MessageProcessor<T>;
  ingest(messages: readonly AgentToRendererMessage[]): void;
  /** The surface the messages created, once they have. */
  readonly surface: SurfaceModel<T> | undefined;
  dispose(): void;
}

export function createAnswerSurface<T extends ComponentApi>(catalog: Catalog<T>, handlers: AnswerSurfaceHandlers = {}): AnswerSurface<T> {
  const processor = new MessageProcessor<T>([catalog], (action) => handlers.onAction?.(action));
  return {
    catalog,
    processor,
    ingest(messages) {
      for (const { error } of processor.processMessagesWithErrors(messages)) {
        handlers.onError?.(error.message);
      }
    },
    get surface() {
      return [...processor.getSurfaces().values()][0];
    },
    dispose: () => processor.dispose(),
  };
}
