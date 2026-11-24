/**
 * What the workspace around the map shows, with no React in it: answers set
 * out as panels, each under a key.
 *
 * An answer in the chat never changes, so it can be read back; a panel is a
 * place, so the same key shows whatever was put there last. A panel holds its
 * own surface — its own processor and data model — never the chat's, so
 * closing or replacing one leaves the answer it came from as it was.
 *
 * Panels belong to one conversation and live as long as it does: nothing here
 * is stored with the app. Where a panel sits on screen is the page's.
 */

export interface WorkspacePanel<S> {
  readonly key: string;
  /** Said by the Host, on the panel's tab. */
  readonly title: string;
  readonly view: S;
}

export interface WorkspaceState<S> {
  readonly panels: readonly WorkspacePanel<S>[];
  /** The panel last placed, to bring forward; `seq` tells a second placing of the same key from the first. */
  readonly focus?: { readonly key: string; readonly seq: number };
}

export interface Workspace<S> {
  getState(): WorkspaceState<S>;
  subscribe(listener: () => void): () => void;
  /** Shows `panel` under its key, replacing what the key showed. */
  place(panel: WorkspacePanel<S>): void;
  /** Brings an open panel forward, as placing it again would. */
  show(key: string): void;
  close(key: string): void;
  /** Closes every panel, for a new conversation. */
  clear(): void;
}

export function createWorkspace<S extends { dispose(): void }>(): Workspace<S> {
  let state: WorkspaceState<S> = { panels: [] };
  let seq = 0;
  const listeners = new Set<() => void>();
  function update(next: WorkspaceState<S>): void {
    state = next;
    for (const listener of listeners) listener();
  }
  const focusOn = (key: string) => ({ key, seq: ++seq });

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    place(panel) {
      const before = state.panels.find((each) => each.key === panel.key);
      if (before && before.view !== panel.view) before.view.dispose();
      update({
        panels: before ? state.panels.map((each) => (each === before ? panel : each)) : [...state.panels, panel],
        focus: focusOn(panel.key),
      });
    },
    show(key) {
      if (state.panels.some((each) => each.key === key)) update({ ...state, focus: focusOn(key) });
    },
    close(key) {
      const panel = state.panels.find((each) => each.key === key);
      if (!panel) return;
      panel.view.dispose();
      update({ panels: state.panels.filter((each) => each !== panel), ...(state.focus?.key === key ? {} : state.focus ? { focus: state.focus } : {}) });
    },
    clear() {
      if (state.panels.length === 0) return;
      for (const panel of state.panels) panel.view.dispose();
      update({ panels: [] });
    },
  };
}
