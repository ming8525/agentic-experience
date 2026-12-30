/**
 * A workspace: the app's own page (`AppPage`) on the map its address names (`?webmap=`), or a saved one (`?id=`), set out
 * again with no model. Its title is the map's, and chooses another, which is another workspace.
 *
 * It is saved when its user says so, under a title they give the first time, its address then its own; the page stays as
 * it is, conversation and all. The conversation, closed panels and features shown apart are not saved, which Save says; leaving asks first while there is one, or
 * something unsaved. Its open panels may be saved as an app (`SaveAsApp.tsx`), which changes nothing of it: it is as
 * unsaved as it was.
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { DEFAULT_INTENT, definitionFromAddress, type MapAppDefinition } from "@agentic-workspace/definition/app-definition.js";
import type { AppStore } from "@agentic-workspace/definition/app-store.js";
import type { WorkspaceOwner, WorkspaceRecord } from "@agentic-workspace/definition/workspace-record.js";
import type { WorkspaceStore } from "@agentic-workspace/definition/workspace-store.js";
import type { SavedWorkspace, WorkspaceStatus } from "@agentic-workspace/runtime/agent/saved-workspace.js";
import { AppPage, NoAppPage } from "@agentic-workspace/runtime/AppPage.js";
import type { ModelConnection } from "@agentic-workspace/web/model/ModelConnection.js";
import { navigate, useLeaveWarning } from "@agentic-workspace/web/navigation.js";
import { MapPicker } from "@agentic-workspace/web/portal/MapPicker.js";
import { SaveAsApp } from "./SaveAsApp.js";
import { TitleDialog } from "./TitleDialog.js";

const NOT_KEPT = "The conversation, closed panels and features shown apart are not saved.";
const BUSY = "Wait until it has answered and its panels are up to date.";
const NOT_WHOLE = "Not opened whole, so it cannot be saved. Open it again.";
const WORKSPACES = { to: "/workspaces", label: "All workspaces" };

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** What leaving loses, in the words it is asked with; null for nothing. */
function lossOf(saved: boolean, unsaved: boolean, asked: boolean): string | null {
  if (!unsaved && !asked) return null;
  if (!saved) return "Leave this workspace? Its conversation and panels are not saved, and will be lost.";
  if (!asked) return "Leave this workspace? What changed since it was saved will be lost.";
  return unsaved ? "Leave this workspace? What changed since it was saved will be lost, and so will its conversation, which is not saved."
    : "Leave this workspace? Its conversation is not saved, and will be lost.";
}

/** What an address opens: a map to start on, or a saved workspace. */
interface Opened {
  readonly definition: MapAppDefinition;
  readonly record?: WorkspaceRecord;
}
type Read = Opened | { readonly heading: string; readonly error: string } | "nothing";

async function read(search: string, owner: WorkspaceOwner, store: WorkspaceStore): Promise<Read> {
  const id = new URLSearchParams(search).get("id");
  if (id === null) {
    try {
      const definition = definitionFromAddress(search, owner.portal);
      return definition ? { definition } : "nothing";
    } catch (error) {
      return { heading: "This address does not bind a map", error: reasonOf(error) };
    }
  }
  try {
    const found = await store.get(owner, id);
    if (!found) return { heading: "No such workspace", error: `${owner.username} has no workspace “${id}” saved in this browser.` };
    if ("error" in found) return { heading: "This workspace cannot be opened", error: found.error };
    const { map, catalogs } = found.workspace;
    return { definition: { map, intent: DEFAULT_INTENT, ...(catalogs ? { catalogs } : {}) }, record: found.workspace };
  } catch (error) {
    return { heading: "This workspace cannot be opened", error: `The browser's storage could not be read: ${reasonOf(error)}` };
  }
}

interface WorkspacePageProps {
  readonly search: string;
  readonly store: WorkspaceStore;
  /** Where an app made of a workspace is saved. */
  readonly apps: AppStore;
  readonly owner: WorkspaceOwner;
  readonly connection: ModelConnection;
}

export function WorkspacePage({ search, store, apps, owner, connection }: WorkspacePageProps) {
  // As the page opened: saving gives it an address of its own, which opens nothing anew.
  const [address] = useState(search);
  const [opened, setOpened] = useState<Read>();
  useEffect(() => {
    let current = true;
    void read(address, owner, store).then((next) => {
      if (!current) return;
      if (next === "nothing") navigate("/", { replace: true });
      else setOpened(next);
    });
    return () => { current = false; };
  }, [address, owner.portal, owner.username, store]);
  if (!opened || opened === "nothing") return null;
  if ("error" in opened) return <NoAppPage heading={opened.heading} back={WORKSPACES}><p>{opened.error}</p></NoAppPage>;
  return <OpenWorkspace opened={opened} store={store} apps={apps} owner={owner} connection={connection} />;
}

const IDLE: WorkspaceStatus = { busy: true, unsaved: false, lost: [] };

function OpenWorkspace({ opened: { definition, record }, store, apps, owner, connection }: Omit<WorkspacePageProps, "search"> & { readonly opened: Opened }) {
  const [workspace, setWorkspace] = useState<SavedWorkspace | null>(null);
  const [saved, setSaved] = useState(record);
  const [asked, setAsked] = useState(false);
  const subscribe = useCallback((listener: () => void) => workspace?.subscribe(listener) ?? (() => undefined), [workspace]);
  const status = useSyncExternalStore(subscribe, () => workspace?.getStatus() ?? IDLE);
  useLeaveWarning(lossOf(saved !== undefined, status.unsaved, asked));

  /** Keeps the workspace as it is now; why not, when it was not. */
  async function keep(title?: string): Promise<string | undefined> {
    if (!workspace || workspace.getStatus().busy) return `Not saved. ${BUSY}`;
    try {
      const content = workspace.content();
      const whole = { ...content, map: definition.map, ...(definition.catalogs ? { catalogs: definition.catalogs } : {}) };
      let result = await store.save(owner, whole, saved ? { id: saved.id, savedAt: saved.savedAt } : { title: title! });
      if ("refused" in result && saved) {
        if (result.refused === "newer") {
          if (!confirm("This workspace was saved in another tab since you opened it. Replace what was saved there with what is here?")) return "Not saved: another tab saved it since you opened it.";
          result = await store.save(owner, whole, { id: saved.id, savedAt: "any" });
        }
        if ("refused" in result) {
          if (!confirm("This workspace was deleted in another tab. Save it as a new one?")) return "Not saved: it was deleted in another tab.";
          result = await store.save(owner, whole, { title: saved.title });
        }
      }
      if ("refused" in result) return "Not saved.";
      workspace.kept(content);
      setSaved(result.saved);
      navigate(`/workspace?id=${result.saved.id}`, { replace: true });
      return undefined;
    } catch (error) {
      return `Not saved: ${reasonOf(error)}`;
    }
  }

  return (
    <AppPage
      definition={definition}
      connection={connection}
      onAsked={() => setAsked(true)}
      keeping={{ ...(saved ? { opening: saved } : {}), onStarted: setWorkspace }}
      notice={<Lost workspace={workspace} status={status} />}
      heading={(title) => <>
        {saved && <span className="stage-label workspace-title">{saved.title}</span>}
        <MapChip title={title} current={definition.map.itemId} connection={connection} />
        <Save title={saved ? undefined : title} status={status} workspace={workspace} keep={keep} />
        <SaveAsApp title={saved?.title ?? title} definition={definition} status={status} workspace={workspace} apps={apps} />
      </>}
    />
  );
}

/** Save, with what there is to save, whether it was, and what it does not keep. */
function Save({ title, status, workspace, keep }: {
  /** What it would be called, until it is first saved. */
  readonly title: string | undefined;
  readonly status: WorkspaceStatus;
  readonly workspace: SavedWorkspace | null;
  keep(title?: string): Promise<string | undefined>;
}) {
  const [naming, setNaming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [said, setSaid] = useState<{ readonly text: string; readonly failed?: true }>();
  /** Panels whose user set something and has not run it: said only while there is one. */
  const [unsent, setUnsent] = useState<readonly string[]>([]);
  const unsentWords = unsent.length > 0
    ? `${unsent.map((each) => `“${each}”`).join(", ")} ${unsent.length === 1 ? "has" : "have"} an input set but not run: saved as last run.` : "";

  async function save(name?: string): Promise<string | undefined> {
    setSaving(true);
    setUnsent(workspace?.unsent() ?? []);
    const why = await keep(name);
    setSaving(false);
    setSaid(why === undefined ? { text: `Saved. ${NOT_KEPT}` } : { text: why, failed: true });
    return why;
  }

  const words = said?.failed ? said.text : status.unsaved ? "Unsaved changes" : said ? [said.text, unsentWords].filter(Boolean).join(" ") : "";
  return (
    <span className="workspace-save">
      <button
        type="button" className="primary-button" disabled={status.busy || saving || status.failed !== undefined}
        title={status.failed !== undefined ? NOT_WHOLE : status.busy ? BUSY : `Save the map, panels and layout. ${NOT_KEPT}`}
        onClick={() => {
          if (title === undefined) { void save(); return; }
          setUnsent(workspace?.unsent() ?? []);
          setNaming(true);
        }}
      >{saving ? "Saving…" : "Save"}</button>
      <span className={said?.failed ? "dialogue-error" : "subtle"} role={said?.failed ? "alert" : "status"} title={words}>{words}</span>
      {naming && (
        <TitleDialog heading="Save the workspace" title={title ?? ""} action="Save" onClose={() => setNaming(false)} onNamed={save}>
          <p className="subtle">Its map, panels and layout are saved in this browser. {NOT_KEPT}</p>
          {unsentWords && <p className="subtle">{unsentWords}</p>}
        </TitleDialog>
      )}
    </span>
  );
}

/**
 * What of the saved workspace could not be put back, each tried again or let go of: until then it is saved as it was. One
 * not opened whole is only opened again.
 */
function Lost({ workspace, status: { lost, busy, failed } }: { readonly workspace: SavedWorkspace | null; readonly status: WorkspaceStatus }): ReactNode {
  if (workspace && failed !== undefined) {
    return (
      <section className="workspace-lost" role="alert">
        <ul>
          <li>
            <span>This workspace was not opened whole: {failed}. What was saved is unchanged, and cannot be saved over from here.</span>
            <button type="button" className="link-button" onClick={() => location.reload()}>Open again</button>
          </li>
        </ul>
      </section>
    );
  }
  if (!workspace || lost.length === 0) return null;
  return (
    <section className="workspace-lost" aria-label="Not put back">
      <ul>
        {lost.map((item) => (
          <li key={`${item.kind} ${item.id}`}>
            <span>The {item.kind} {item.kind === "panel" ? <strong>{item.title}</strong> : <>on <strong>{item.title}</strong></>} could not be put back: {item.reason}.</span>
            <button type="button" className="link-button" disabled={busy} onClick={() => void workspace.retry(item)}>Try again</button>
            <button type="button" className="link-button" disabled={busy} onClick={() => workspace.remove(item)}>Remove</button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function MapChip({ title, current, connection }: { readonly title: string; readonly current: string; readonly connection: ModelConnection }) {
  const [picking, setPicking] = useState(false);
  const chip = useRef<HTMLButtonElement>(null);
  return (
    <span className="a2ui-light">
      <button ref={chip} type="button" className="map-chip" aria-label={`Map: ${title}`} title={`Map: ${title}. Choose another, for a new workspace`} aria-haspopup="dialog" aria-expanded={picking} onClick={() => setPicking(true)}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 3.5l4-1.5 5 1.5 4-1.5v10.5l-4 1.5-5-1.5-4 1.5zM5.5 2v10.5M10.5 3.5V14" /></svg>
        <span>{title}</span>
      </button>
      {picking && (
        <MapPicker
          connection={connection}
          current={current}
          returnFocus={chip}
          onClose={() => setPicking(false)}
          onChoose={(itemId) => {
            setPicking(false);
            if (itemId !== current) navigate(`/workspace?webmap=${itemId}`);
          }}
        />
      )}
    </span>
  );
}
