/**
 * A provider's own rendering, for the parts of it that are not a capability.
 *
 * A map is the case that forces this to exist. It is a provider, it answers
 * through declared methods, and it is also a thing on screen that draws from
 * its own state and raises its own events — a pin click is the user choosing,
 * which is neither an A2UI action nor anything the agent may do. That surface
 * area has to be rendered by somebody, and the two candidates are both wrong:
 * the generated surface cannot (a map is not a component that carries data),
 * and the runner cannot (it is the one file that must not know what app it is
 * running).
 *
 * So it belongs to whoever implements the capabilities — the same line already
 * drawn for declarations and for guidance. A provider hands the runner a
 * panel; the runner gives it a tick, a busy flag and the one verb it is
 * allowed to use, and draws it beside the surface.
 *
 * What a panel may not do is reach around the gate. `run` is the same entry a
 * click uses, so a pin is held to exactly what a button is held to.
 */

import type { ReactNode } from "react";

export interface PanelRunOptions {
  /** Defaults to `user-action`: a panel only exists because a user touched it. */
  readonly origin?: "agent" | "user-action";
  /** What the user did, for the generating model. */
  readonly userIntent?: string;
}

export interface PanelContext {
  /**
   * Bumped after every turn, refusals included.
   *
   * A provider's state is not React state and cannot be depended on, so this
   * is what tells a panel to read it again.
   */
  readonly tick: number;
  readonly busy: boolean;
  /** Invokes a capability and plays the turn it produces. */
  run(name: string, args: Record<string, unknown>, options?: PanelRunOptions): void;
  /** Says something in the app's log. Not a capability result. */
  note(text: string, kind?: "user" | "error"): void;
}

export interface ProviderPanel {
  /** The provider that owns it, so a log line can name it. */
  readonly provider: string;
  render(context: PanelContext): ReactNode;
}
