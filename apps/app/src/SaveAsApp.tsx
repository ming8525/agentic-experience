/**
 * Save as app: a workspace's open panels as a new app, which holds on another day, for another person and in another
 * conversation. Its author looks over what each panel is saved as (`runtime/agent/app-draft.ts`), with no builder; the
 * workspace stays as it is, as unsaved as it was. The app opens in a tab of its own, so nothing here is left.
 */

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { MAX_INTENT_CHARACTERS, MAX_STARTER_CHARACTERS, MAX_SURFACE_PURPOSE, MAX_TITLE_CHARACTERS, type MapAppDefinition } from "@agentic-workspace/definition/app-definition.js";
import type { AppStore } from "@agentic-workspace/definition/app-store.js";
import type { AppDraft, DraftPanel } from "@agentic-workspace/runtime/agent/app-draft.js";
import type { SavedWorkspace, WorkspaceStatus } from "@agentic-workspace/runtime/agent/saved-workspace.js";
import { addressOf } from "@agentic-workspace/web/navigation.js";

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function whyNot(status: WorkspaceStatus): string | undefined {
  if (status.failed !== undefined) return "Not opened whole, so it cannot be made an app. Open it again.";
  if (status.busy) return "Wait until it has answered and its panels are up to date.";
  return status.empty ? "Place an answer beside the map first: an app is made of the open panels." : undefined;
}

export function SaveAsApp({ title, definition, status, workspace, apps }: {
  /** What the app is called until its author says. */
  readonly title: string;
  readonly definition: Pick<MapAppDefinition, "map" | "catalogs">;
  readonly status: WorkspaceStatus;
  readonly workspace: SavedWorkspace | null;
  readonly apps: AppStore;
}) {
  const [draft, setDraft] = useState<AppDraft>();
  const [saved, setSaved] = useState<string>();
  useEffect(() => () => draft?.dispose(), [draft]);
  const why = workspace ? whyNot(status) : whyNot({ busy: true, unsaved: false, lost: [] });
  const lost = status.lost.filter(({ kind }) => kind === "panel").map((item) => `“${item.title}”`);
  return (
    <span className="workspace-save-as">
      <button type="button" className="secondary-button" disabled={why !== undefined} title={why ?? "Save the open panels as a new app"}
        onClick={() => setDraft(workspace!.draftApp({ title, map: definition.map, ...(definition.catalogs ? { catalogs: definition.catalogs } : {}) }))}>Save as app</button>
      {saved !== undefined && (
        <span className="subtle" role="status">
          Saved as app.{" "}
          {/* Ours, on this origin: its tab is given this one's sign-in, which the browser copies to a tab it opens with an opener. */}
          <a href={addressOf(`/?app=${saved}`)} target="_blank" rel="opener">Open app</a>
        </span>
      )}
      {draft && <Draft draft={draft} lost={lost} onClose={() => setDraft(undefined)} onSave={() => {
        setSaved(apps.save(draft.definition()).id);
        setDraft(undefined);
      }} />}
    </span>
  );
}

function Draft({ draft, lost, onClose, onSave }: {
  readonly draft: AppDraft;
  /** Panels of the workspace that did not open, so are not the app's. */
  readonly lost: readonly string[];
  onClose(): void;
  /** Throws why it was not saved. */
  onSave(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [failed, setFailed] = useState<string>();
  const { title, intent, starters, panels, texts, blocked } = useSyncExternalStore(draft.subscribe, draft.getState);
  useEffect(() => {
    const back = document.activeElement;
    dialog.current?.showModal();
    return () => { if (back instanceof HTMLElement) back.focus(); };
  }, []);
  return (
    <dialog ref={dialog} className="title-dialog app-dialog a2ui-light" aria-labelledby="app-dialog-heading" onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <form onSubmit={(event) => {
        event.preventDefault();
        if (blocked) return;
        try { onSave(); } catch (error) { setFailed(`Not saved: ${reasonOf(error)}`); }
      }}>
        <h2 id="app-dialog-heading">Save as app</h2>
        <div className="app-dialog-body">
          <p className="subtle">A new app of the open panels, where they sit now. Each is asked again whenever the app opens, with the conditions fixed below. The conversation, the map's filters, view and selection are not saved.</p>
          {lost.length > 0 && <p className="subtle">Not in it, as {lost.length === 1 ? "it" : "they"} did not open: {lost.join(", ")}.</p>}
          <p className="subtle" role="status">
            {texts === "writing" ? "Writing what the app is for and what each panel answers. You need not wait: what you write yourself is kept."
              : texts === "failed" ? "What the app is for and what its panels answer could not be written: each panel has its title instead, and there are no starter questions. Write them here, or save as it is."
              : "What the app is for, its starter questions and what each panel answers were written from how the panels are made. Change any of it."}
          </p>
          <label>Title <input type="text" value={title} maxLength={MAX_TITLE_CHARACTERS} onChange={(event) => draft.setTitle(event.target.value)} /></label>
          <label>What the app is for, told to its assistant <textarea value={intent} maxLength={MAX_INTENT_CHARACTERS} rows={3} onChange={(event) => draft.setIntent(event.target.value)} /></label>
          <fieldset>
            <legend>Starter questions</legend>
            {starters.map((text, index) => (
              <input key={index} type="text" aria-label={`Starter question ${index + 1}`} value={text} maxLength={MAX_STARTER_CHARACTERS} onChange={(event) => draft.setStarter(index, event.target.value)} />
            ))}
          </fieldset>
          {panels.map((panel) => <PanelCard key={panel.key} panel={panel} draft={draft} />)}
        </div>
        <div className="app-dialog-foot">
          {failed ? <p className="dialogue-error" role="alert">{failed}</p> : <p className="subtle" role="status">{blocked ?? ""}</p>}
          <p className="title-dialog-actions">
            <button type="button" className="secondary-button" onClick={onClose}>Cancel</button>
            <button type="submit" className="primary-button" disabled={blocked !== undefined}>Save app</button>
          </p>
        </div>
      </form>
    </dialog>
  );
}

/** One panel: what it is saved as, what its author has to say of it, and what it answers. */
function PanelCard({ panel, draft }: { readonly panel: DraftPanel; readonly draft: AppDraft }) {
  const { key, title, out, open, conditions, problems, dates, datesKept, filter, purpose, purposeProblem, notes } = panel;
  const state = out ? "Left out" : problems.length > 0 ? "Cannot be saved" : filter?.asked === "asking" ? "Checking…" : open ? "Needs your choice" : "Ready";
  return (
    <section className={["app-panel", open && "is-open", out && "is-out"].filter(Boolean).join(" ")} aria-label={title}>
      <div className="app-panel-head">
        <h3>{title}</h3>
        <span className="subtle">{state}</span>
        <button type="button" className="link-button" onClick={() => draft.leaveOut(key, !out)}>{out ? "Put back" : "Leave out"}</button>
      </div>
      {!out && <>
        {problems.length > 0 && <div className="dialogue-error"><ul>{problems.map((each) => <li key={each}>{each}</li>)}</ul></div>}
        {conditions.length > 0 && <ul aria-label="Conditions">{conditions.map((each) => <li key={each}><span className="app-fixed">Fixed</span>{each}</li>)}</ul>}
        {filter && (
          <fieldset>
            <legend>It was asked inside the map's filter, which an app does not keep: {filter.words}</legend>
            <label className="app-choice">
              <input type="radio" name={`filter-${key}`} checked={filter.choice === "keep"} disabled={filter.cannotKeep !== undefined} onChange={() => draft.setFilter(key, "keep")} />
              <span>Keep in the panel{filter.cannotKeep !== undefined ? ` — not possible. ${filter.cannotKeep}` : ": the filter becomes a condition of its own"}</span>
            </label>
            <label className="app-choice">
              <input type="radio" name={`filter-${key}`} checked={filter.choice === "without"} onChange={() => draft.setFilter(key, "without")} />
              <span>Without the filter: it shows all the data its own conditions keep</span>
            </label>
            {filter.setBy !== undefined && <p className="subtle">{filter.choice === "keep"
              ? `“${filter.setBy}” sets this filter in the app: another choice there will leave this panel with nothing.`
              : `“${filter.setBy}” sets this filter, so its choice stays the app's user's.`}</p>}
            {filter.asked === "differs" && <p className="subtle">Asked again with the filter in it, it shows something else than the panel does now: the data may have changed since.</p>}
          </fieldset>
        )}
        {dates.length > 0 && problems.length === 0 && (
          <fieldset>
            <legend>{dates.join(" ")}</legend>
            <label className="app-choice">
              <input type="checkbox" checked={datesKept} onChange={(event) => draft.keepDates(key, event.target.checked)} />
              <span>Keep the date: the panel stays on it, whenever the app is opened</span>
            </label>
          </fieldset>
        )}
        {problems.length === 0 && <label>What it answers <textarea value={purpose} maxLength={MAX_SURFACE_PURPOSE} rows={2} aria-invalid={purposeProblem !== undefined} onChange={(event) => draft.setPurpose(key, event.target.value)} /></label>}
        {problems.length === 0 && purposeProblem !== undefined && <p className="dialogue-error">{purposeProblem}</p>}
        {problems.length === 0 && notes.length > 0 && <ul>{notes.map((each) => <li key={each} className="subtle">{each}</li>)}</ul>}
      </>}
    </section>
  );
}
