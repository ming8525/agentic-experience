/**
 * A workspace: the app's own page (`AppPage`) on the map its address names (`?webmap=`), or a saved one (`?id=`), set out
 * again with no model. Its map, beside its title, chooses another, which is another workspace; its title renames it.
 *
 * It is saved when its user says so, conversation and all, under a title they give the first time, its address then its
 * own; the page stays as it is. Leaving asks first while something is unsaved. Its open panels may be saved as an app (`SaveAsApp.tsx`), which changes nothing of it: it is as
 * unsaved as it was.
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { DEFAULT_INTENT, definitionFromAddress, type MapAppDefinition } from "@agentic-workspace/definition/app-definition.js";
import type { AppStore } from "@agentic-workspace/definition/app-store.js";
import type { WorkspaceOwner, WorkspaceRecord } from "@agentic-workspace/definition/workspace-record.js";
import type { SavedWorkspace, WorkspaceStatus } from "@agentic-workspace/runtime/agent/saved-workspace.js";
import { AppPage, NoAppPage } from "@agentic-workspace/runtime/AppPage.js";
import type { ModelConnection } from "@agentic-workspace/web/model/ModelConnection.js";
import { navigate, useLeaveWarning } from "@agentic-workspace/web/navigation.js";
import { MapPicker } from "@agentic-workspace/web/portal/MapPicker.js";
import { SaveAsApp } from "./SaveAsApp.js";
import { TitleDialog } from "./TitleDialog.js";
import { workspaces as store } from "./workspaces.js";

const BUSY = "Wait until it has answered and its panels are up to date.";
const NOT_WHOLE = "Not opened whole, so it cannot be saved. Open it again.";
const WORKSPACES = { to: "/workspaces", label: "All workspaces" };

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** What leaving loses, in the words it is asked with; null for nothing. */
function lossOf(saved: boolean, unsaved: boolean): string | null {
  if (!unsaved) return null;
  return saved ? "Leave this workspace? What changed since it was saved will be lost." : "Leave this workspace? Its conversation and panels are not saved, and will be lost.";
}

/** What an address opens: a map to start on, or a saved workspace. */
interface Opened {
  readonly definition: MapAppDefinition;
  readonly record?: WorkspaceRecord;
}
type Read = Opened | { readonly heading: string; readonly error: string } | "nothing";

async function read(search: string, owner: WorkspaceOwner): Promise<Read> {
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
  /** Where an app made of a workspace is saved. */
  readonly apps: AppStore;
  readonly owner: WorkspaceOwner;
  readonly connection: ModelConnection;
}

export function WorkspacePage({ search, apps, owner, connection }: WorkspacePageProps) {
  // As the page opened: saving gives it an address of its own, which opens nothing anew.
  const [address] = useState(search);
  const [opened, setOpened] = useState<Read>();
  useEffect(() => {
    let current = true;
    void read(address, owner).then((next) => {
      if (!current) return;
      if (next === "nothing") navigate("/", { replace: true });
      else setOpened(next);
    });
    return () => { current = false; };
  }, [address, owner.portal, owner.username]);
  if (!opened || opened === "nothing") return null;
  if ("error" in opened) return <NoAppPage heading={opened.heading} back={WORKSPACES}><p>{opened.error}</p></NoAppPage>;
  return <OpenWorkspace opened={opened} apps={apps} owner={owner} connection={connection} />;
}

const IDLE: WorkspaceStatus = { busy: true, unsaved: false, lost: [] };

function OpenWorkspace({ opened: { definition, record }, apps, owner, connection }: Omit<WorkspacePageProps, "search"> & { readonly opened: Opened }) {
  const [workspace, setWorkspace] = useState<SavedWorkspace | null>(null);
  const [saved, setSaved] = useState(record);
  const subscribe = useCallback((listener: () => void) => workspace?.subscribe(listener) ?? (() => undefined), [workspace]);
  const status = useSyncExternalStore(subscribe, () => workspace?.getStatus() ?? IDLE);
  useLeaveWarning(lossOf(saved !== undefined, status.unsaved));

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

  /** Its name alone, at once: nothing else of it is saved. Why not, when it was not. */
  async function rename(title: string): Promise<string | undefined> {
    try {
      await store.rename(owner, saved!.id, title);
      setSaved((now) => now && { ...now, title });
      return undefined;
    } catch (error) {
      return reasonOf(error);
    }
  }

  return (
    <AppPage
      definition={definition}
      connection={connection}
      keeping={{ ...(saved ? { opening: saved } : {}), onStarted: setWorkspace }}
      notice={<Lost workspace={workspace} status={status} />}
      heading={(title) => <>
        {saved && <Title title={saved.title} rename={rename} />}
        <MapChip title={title} current={definition.map.itemId} connection={connection} />
      </>}
      actions={(title) => (
        <Save title={saved ? undefined : title} status={status} workspace={workspace} keep={keep}>
          <SaveAsApp title={saved?.title ?? title} definition={definition} status={status} workspace={workspace} apps={apps} />
        </Save>
      )}
    />
  );
}

/** A saved workspace's title, pressed to rename it. */
function Title({ title, rename }: { readonly title: string; rename(title: string): Promise<string | undefined> }) {
  const [naming, setNaming] = useState(false);
  return <>
    <button type="button" className="workspace-title" aria-label={`Rename “${title}”`} title={`${title}. Rename`} aria-haspopup="dialog" onClick={() => setNaming(true)}>{title}</button>
    {naming && <TitleDialog heading="Rename the workspace" title={title} action="Rename" onClose={() => setNaming(false)} onNamed={rename} />}
  </>;
}

const MAX_SUGGESTED = 60;

/** A workspace's first question as a title to begin from, cut at a word where it has them. */
function titleFrom(question: string): string {
  const words = question.replace(/\s+/g, " ").trim();
  const letters = [...words];
  if (letters.length <= MAX_SUGGESTED) return words;
  const cut = letters.slice(0, MAX_SUGGESTED - 1).join("");
  const space = cut.lastIndexOf(" ");
  return `${space > MAX_SUGGESTED / 2 ? cut.slice(0, space) : cut}…`;
}

/**
 * Save, at the end of what it says and what else is done, so it stays where it is as those change. It is the page's primary
 * button only while something is unsaved, and pressed all the same without: the view and folded docks are kept with it, and
 * are never unsaved.
 */
function Save({ title, status, workspace, keep, children }: {
  /** What it would be called with nothing asked in it, until it is first saved. */
  readonly title: string | undefined;
  readonly status: WorkspaceStatus;
  readonly workspace: SavedWorkspace | null;
  keep(title?: string): Promise<string | undefined>;
  readonly children: ReactNode;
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
    setSaid(why === undefined ? { text: "Saved." } : { text: why, failed: true });
    return why;
  }

  const words = said?.failed ? said.text : status.unsaved ? "Unsaved changes" : said ? [said.text, unsentWords].filter(Boolean).join(" ") : "";
  return (
    <span className="workspace-save">
      <span className={said?.failed ? "dialogue-error" : "subtle"} role={said?.failed ? "alert" : "status"} title={words}>{words}</span>
      {children}
      <button
        type="button" className={status.unsaved ? "primary-button" : "secondary-button"} disabled={status.busy || saving || status.failed !== undefined}
        title={status.failed !== undefined ? NOT_WHOLE : status.busy ? BUSY : "Save the map, panels, layout and conversation"}
        onClick={() => {
          if (title === undefined) { void save(); return; }
          setUnsent(workspace?.unsent() ?? []);
          setNaming(true);
        }}
      >{saving ? "Saving…" : "Save"}</button>
      {naming && (
        <TitleDialog heading="Save the workspace" title={titleFrom(workspace?.firstAsked() ?? title ?? "")} action="Save" onClose={() => setNaming(false)} onNamed={save}>
          <p className="subtle">Its map, panels, layout and conversation are saved in this browser.</p>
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
