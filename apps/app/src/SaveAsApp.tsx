/**
 * Save as app: a workspace's open panels as a new app, which holds on another day, for another person and in another
 * conversation. Its author looks over what each panel is saved as (`runtime/agent/app-draft.ts`), with no builder, and may
 * have one changed for the app alone, looking at it before it is used; the workspace stays as it is. The app opens in a tab of its own, so nothing here is left.
 */

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { MAX_INTENT_CHARACTERS, MAX_PANEL_TITLE, MAX_STARTER_CHARACTERS, MAX_SURFACE_PURPOSE, MAX_TITLE_CHARACTERS, type MapAppDefinition } from "@agentic-workspace/definition/app-definition.js";
import type { AppStore } from "@agentic-workspace/definition/app-store.js";
import type { AppDraft, DraftChange, DraftCondition, DraftPanel } from "@agentic-workspace/runtime/agent/app-draft.js";
import type { SavedWorkspace, WorkspaceStatus } from "@agentic-workspace/runtime/agent/saved-workspace.js";
import { ChangedPanel } from "@agentic-workspace/runtime/ChangedPanel.js";
import { addressOf } from "@agentic-workspace/web/navigation.js";

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function SaveAsApp({ title, named, definition, status, workspace, apps }: {
  /** What the app is called until its author says, or another is written: the chat's name where its user `named` it, else the map's. */
  readonly title: string;
  readonly named: boolean;
  readonly definition: Pick<MapAppDefinition, "map" | "catalogs">;
  readonly status: WorkspaceStatus;
  readonly workspace: SavedWorkspace | null;
  readonly apps: AppStore;
}) {
  const [draft, setDraft] = useState<AppDraft>();
  const [saved, setSaved] = useState<string>();
  useEffect(() => () => draft?.dispose(), [draft]);
  // An app is made of the open panels: with none there is nothing to offer, nor while it opens, or was not opened whole.
  const offered = workspace !== null && status.failed === undefined && !status.empty;
  const lost = status.lost.filter(({ kind }) => kind === "panel").map((item) => `“${item.title}”`);
  return (
    <span className="workspace-save-as">
      {saved !== undefined && (
        <span className="subtle" role="status">
          Saved as app.{" "}
          {/* Ours, on this origin: its tab is given this one's sign-in, which the browser copies to a tab it opens with an opener. */}
          <a href={addressOf(`/?app=${saved}`)} target="_blank" rel="opener">Open app</a>
        </span>
      )}
      {offered && <button type="button" className="secondary-button" disabled={status.busy} title={status.busy ? "Wait until it has answered and its panels are up to date." : "Save the open panels as a new app"}
        onClick={() => setDraft(workspace.draftApp({ title, named, map: definition.map, ...(definition.catalogs ? { catalogs: definition.catalogs } : {}) }))}>Save as app</button>}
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
  const { title, titled, intent, starters, panels, texts, touched, blocked } = useSyncExternalStore(draft.subscribe, draft.getState);
  useEffect(() => {
    const back = document.activeElement;
    dialog.current?.showModal();
    return () => { if (back instanceof HTMLElement) back.focus(); };
  }, []);
  /** What was changed here is nowhere else, so closing asks first. */
  const leave = () => { if (!touched || confirm("Close without saving the app? What you changed here will be lost.")) onClose(); };
  return (
    <dialog ref={dialog} className="title-dialog app-dialog a2ui-light" aria-labelledby="app-dialog-heading"
      // Escape twice in a row closes a dialog whatever `cancel` says, so the key is taken before it does.
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); leave(); } }} onCancel={(event) => { event.preventDefault(); leave(); }}>
      {/* A changed panel's own inputs and buttons are in it, so only Save app saves, never Enter. */}
      <form onSubmit={(event) => event.preventDefault()}>
        <h2 id="app-dialog-heading">Save as app</h2>
        <div className="app-dialog-body">
          <p className="subtle">A new app of the open panels, where they sit now. Each is asked again whenever the app opens, with the conditions below, fixed unless you change them. The conversation, the map's filters, view and selection are not saved.</p>
          {lost.length > 0 && <p className="subtle">Not in it, as {lost.length === 1 ? "it" : "they"} did not open: {lost.join(", ")}.</p>}
          <p className="subtle" role="status">
            {texts === "writing" ? `Writing ${titled === "map" ? "a title, " : ""}what the app is for and what each panel answers. You need not wait: what you write yourself is kept.`
              : texts === "failed" ? "What the app is for and what its panels answer could not be written: each panel has its title instead, and there are no starter questions. Write them here, or save as it is."
              : `${titled === "written" ? "The title, what" : "What"} the app is for, its starter questions and what each panel answers were written from how the panels are made. Change any of it.`}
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
            <button type="button" className="secondary-button" onClick={leave}>Cancel</button>
            <button type="button" className="primary-button" disabled={blocked !== undefined} onClick={() => { try { onSave(); } catch (error) { setFailed(`Not saved: ${reasonOf(error)}`); } }}>Save app</button>
          </p>
        </div>
      </form>
    </dialog>
  );
}

const CHOICE_WORDS: Readonly<Record<DraftCondition["choice"], string>> = { fixed: "Fixed", input: "Let users choose", remove: "Remove" };

/** One panel: what it is saved as, what its author has to say of it, and what it answers. */
function PanelCard({ panel, draft }: { readonly panel: DraftPanel; readonly draft: AppDraft }) {
  const { key, title, out, open, conditions, choices, problems, dates, datesKept, fixes, canChange, changing, failed, changed, used, filter, purpose, purposeProblem, notes } = panel;
  const state = out ? "Left out" : changing ? "Being changed…" : changed ? "Changed: use it or not" : problems.length > 0 ? "Cannot be saved" : filter?.asked === "asking" ? "Checking…" : open ? "Needs your choice" : "Ready";
  const moving = changing === true || changed !== undefined;
  const chosen = choices.some(({ choice }) => choice !== "fixed");
  return (
    <section className={["app-panel", open && "is-open", out && "is-out"].filter(Boolean).join(" ")} aria-label={title}>
      <div className="app-panel-head">
        <h3>{title}</h3>
        <span className="subtle">{state}</span>
        <button type="button" className="link-button" onClick={() => draft.leaveOut(key, !out)}>{out ? "Put back" : "Leave out"}</button>
      </div>
      {!out && <>
        {problems.length > 0 && <div className="dialogue-error"><ul>{problems.map((each) => <li key={each}>{each}</li>)}</ul></div>}
        {conditions.length > 0 && <ul aria-label="What it asks">{conditions.map((each) => <li key={each}>{each}</li>)}</ul>}
        {filter && (
          <fieldset disabled={filter.locked}>
            <legend>It was asked inside the map's filter, which an app does not keep: {filter.words}</legend>
            <label className="app-choice">
              <input type="radio" name={`filter-${key}`} checked={filter.choice === "keep"} disabled={filter.cannotKeep !== undefined} onChange={() => draft.setFilter(key, "keep")} />
              <span>Keep in the panel{filter.cannotKeep !== undefined ? ` — not possible. ${filter.cannotKeep}` : ": the filter becomes a condition of its own"}</span>
            </label>
            <label className="app-choice">
              <input type="radio" name={`filter-${key}`} checked={filter.choice === "without"} onChange={() => draft.setFilter(key, "without")} />
              <span>Without the filter: it shows all the data its own conditions keep</span>
            </label>
            {filter.locked ? <p className="subtle">{used ? "The panel was changed from this choice. Undo the change to choose again." : "The panel is being changed from this choice."}</p>
              : filter.setBy !== undefined && <p className="subtle">{filter.choice === "keep"
                ? `“${filter.setBy}” sets this filter in the app: another choice there will leave this panel with nothing.`
                : `“${filter.setBy}” sets this filter, so its choice stays the app's user's.`}</p>}
            {filter.asked === "differs" && <p className="subtle">Asked again with the filter in it, it shows something else than the panel does now: the data may have changed since.</p>}
          </fieldset>
        )}
        {choices.length > 0 && (
          <fieldset disabled={moving}>
            <legend>Its conditions, in the app</legend>
            <ul aria-label="Conditions">{choices.map(({ id, words, takes, choice, why }) => (
              <li key={id} className="app-condition">
                {takes.length === 0 ? <span className="app-fixed">Fixed</span> : (
                  <select aria-label={words} value={choice} onChange={(event) => draft.setCondition(key, id, event.target.value as DraftCondition["choice"])}>
                    {(["fixed", ...takes] as const).map((each) => <option key={each} value={each}>{CHOICE_WORDS[each]}</option>)}
                  </select>
                )}
                <span>{words}{!takes.includes("input") && why !== undefined && <span className="subtle"> Users cannot choose it: {why}.</span>}</span>
              </li>
            ))}</ul>
          </fieldset>
        )}
        {dates.length > 0 && !moving && (
          <fieldset>
            <legend>{dates.join(" ")}</legend>
            <label className="app-choice">
              <input type="checkbox" checked={datesKept} onChange={(event) => draft.keepDates(key, event.target.checked)} />
              <span>Keep the date: the panel stays on it, whenever the app is opened</span>
            </label>
          </fieldset>
        )}
        {!moving && failed !== undefined && <p className="dialogue-error" role="alert">Not changed: {failed} The panel is as it was.</p>}
        {!moving && (canChange || (fixes?.length ?? 0) > 0) && (
          <div className="app-change">
            {fixes?.map((each) => <p key={each} className="subtle">{each}</p>)}
            <p className="app-change-actions">
              <button type="button" className="secondary-button" disabled={!canChange} onClick={() => void draft.change(key)}>{failed !== undefined ? "Try again" : fixes?.length ? "Fix" : "Change the panel"}</button>
              <span className="subtle">{chosen ? "Makes what you chose, all in one request. " : ""}Only the app's panel is changed, and you see it before it is used.</span>
            </p>
          </div>
        )}
        {changing && <p className="app-change-actions" role="status"><span>Changing the panel…</span> <button type="button" className="link-button" onClick={() => draft.cancelChange(key)}>Cancel the change</button></p>}
        {(changed ?? used) && <Changed key={changed ? "changed" : "used"} name={key} change={(changed ?? used)!} used={!changed} draft={draft} />}
        {problems.length === 0 && <label>What it answers <textarea value={changed?.purpose.now ?? purpose} maxLength={MAX_SURFACE_PURPOSE} rows={2} aria-invalid={purposeProblem !== undefined} onChange={(event) => draft.setPurpose(key, event.target.value)} /></label>}
        {problems.length === 0 && purposeProblem !== undefined && <p className="dialogue-error">{purposeProblem}</p>}
        {problems.length === 0 && notes.length > 0 && <ul>{notes.map((each) => <li key={each} className="subtle">{each}</li>)}</ul>}
      </>}
    </section>
  );
}

/** A panel as it was changed: what it shows, what is different and what to look at, to be used or not, or undone. */
function Changed({ name, change, used, draft }: { readonly name: string; readonly change: DraftChange; readonly used: boolean; readonly draft: AppDraft }) {
  const { preview, lines, title, purpose, look, questions } = change;
  const waiting = questions.some(({ chosen }) => chosen !== 0);
  return (
    <div className="app-changed" role="group" aria-label={used ? "The changed panel, used" : "The changed panel"}>
      <ChangedPanel preview={preview} title={title.now} />
      <ul aria-label="What changed">
        {lines.map((line) => <li key={line}>{line}</li>)}
        {title.now !== title.was && <li>Title: “{title.was}” is now “{title.now}”.</li>}
        {!used && purpose.now !== purpose.was && <li>What it answers: “{purpose.was}” is now “{purpose.now}”</li>}
      </ul>
      {look.length > 0 && <ul className="app-look" aria-label="Look at">{look.map((each) => <li key={each}>{each}</li>)}</ul>}
      <label>Panel title <input type="text" value={title.now} maxLength={MAX_PANEL_TITLE} aria-invalid={title.problem !== undefined} onChange={(event) => draft.setPanelTitle(name, event.target.value)} /></label>
      {title.problem !== undefined && <p className="dialogue-error">{title.problem}</p>}
      {!used && questions.map(({ words, options, chosen }, question) => (
        <fieldset key={words}>
          <legend>{words}</legend>
          {options.map((option, index) => (
            <label key={option} className="app-choice">
              <input type="radio" name={`reading-${name}-${question}`} checked={chosen === index} onChange={() => void draft.answerReading(name, question, index)} />
              <span>{option}</span>
            </label>
          ))}
        </fieldset>
      ))}
      <p className="app-change-actions">
        {used ? <button type="button" className="secondary-button" onClick={() => draft.dropChange(name)}>Undo the change</button> : <>
          <button type="button" className="primary-button" disabled={waiting} onClick={() => draft.useChange(name)}>Use this</button>
          <button type="button" className="secondary-button" onClick={() => draft.dropChange(name)}>Discard</button>
        </>}
      </p>
      {used && <p className="subtle">What the app is for and its starter questions stay as they are: check that they do not speak of what changed.</p>}
    </div>
  );
}
