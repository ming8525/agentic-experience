import { useRef, useState, type FormEvent } from "react";
import type { ConnectionSettings } from "./agent/dialogue-safety.js";
import type { DialogueConnectionProps } from "./ModelConnection.js";

interface ComposerController {
  getSnapshot(): { phase: string; resetRevision?: number };
  send(text: string, connection: ConnectionSettings | null): Promise<boolean>;
  reset(): void;
}

export interface DialogueComposer {
  text: string;
  change(text: string): void;
  send(event: FormEvent<HTMLFormElement>): Promise<void>;
  reset(): void;
}

/** Called only by the persistent App, never by a route-mounted panel. */
export function useDialogueComposer({ controller, readConnection, getContextRevision, isCurrent = () => true }: {
  controller: ComposerController;
  // The record composer binds this check to both the initiating session and controller.
  isCurrent?: () => boolean;
} & Pick<DialogueConnectionProps, "readConnection" | "getContextRevision">) {
  const [text, setText] = useState("");
  const draft = useRef({ text: "", revision: 0 });

  function change(value: string) {
    draft.current = { text: value, revision: draft.current.revision + 1 };
    setText(value);
  }
  // Session installation uses this synchronously, before rendering the new page.
  // It must advance the revision even when the composer was already empty.
  function clear() { change(""); }
  function reset() {
    if (!isCurrent()) return;
    clear();
    controller.reset();
  }
  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!isCurrent() || controller.getSnapshot().phase === "generating") return;
    const submitted = draft.current;
    const resetRevision = controller.getSnapshot().resetRevision;
    const contextRevision = getContextRevision();
    const connection = readConnection();
    if (!connection) return;
    const completed = await controller.send(submitted.text, connection);
    // Leaving the page is not invalidation. A new input, reset, context or
    // installed session is: an old continuation must never clear its composer.
    if (completed && isCurrent() && draft.current.revision === submitted.revision
      && controller.getSnapshot().resetRevision === resetRevision && getContextRevision() === contextRevision) clear();
  }

  return { text, change, send, reset, clear };
}
