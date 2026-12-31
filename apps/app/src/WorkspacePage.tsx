/**
 * A workspace: the app's own page (`AppPage`) on the map its address names (`?webmap=`), or a saved one (`?id=`), set out
 * again with no model. Its map, beside its title, chooses another, which is another workspace; its title renames it.
 *
 * Once something was asked in it, it is kept as it goes on (`runtime/agent/autosave.ts`), conversation and all, under its first question,
 * its address then its own; the page stays as it is. The masthead says whether what is here is saved. Where another tab
 * saved or deleted it since, that is said over the map, with what may become of what is here. Leaving waits for what is
 * being written, and asks only where something is in no record. Its open panels may be saved as an app
 * (`ShareAsApp.tsx`), which changes nothing of it.
 */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { DEFAULT_INTENT, definitionFromAddress, MAX_TITLE_CHARACTERS, type MapAppDefinition } from "@agentic-workspace/definition/app-definition.js";
import type { AppStore } from "@agentic-workspace/definition/app-store.js";
import type { WorkspaceOwner, WorkspaceRecord } from "@agentic-workspace/definition/workspace-record.js";
import { createAutosave, type Autosave, type AutosaveState } from "@agentic-workspace/runtime/agent/autosave.js";
import type { SavedWorkspace, WorkspaceStatus } from "@agentic-workspace/runtime/agent/saved-workspace.js";
import { AppPage, NoAppPage } from "@agentic-workspace/runtime/AppPage.js";
import type { ModelConnection } from "@agentic-workspace/web/model/ModelConnection.js";
import { navigate, useLeaveGuard, type LeaveGuard } from "@agentic-workspace/web/navigation.js";
import { NewWorkspace } from "./NewWorkspace.js";
import { ShareAsApp } from "./ShareAsApp.js";
import { TitleDialog } from "./TitleDialog.js";
import { workspaces as store } from "./workspaces.js";

const WORKSPACES = { to: "/chats", label: "All chats" };

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** What leaving loses, in the words it is asked with; null for nothing. */
function lossOf(autosave: Autosave<WorkspaceRecord>): string | null {
  const loses = autosave.loses();
  if (!loses) return null;
  if (loses === "answer") return "Leave now? The answer on its way will be lost.";
  return autosave.getState().record ? "Leave now? What changed since it was last saved will be lost." : "Leave now? What is here could not be saved, and will be lost.";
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
    if (!found) return { heading: "No such chat", error: `${owner.username} has no chat “${id}” saved in this browser.` };
    if ("error" in found) return { heading: "This chat cannot be opened", error: found.error };
    const { map, catalogs } = found.workspace;
    return { definition: { map, intent: DEFAULT_INTENT, ...(catalogs ? { catalogs } : {}) }, record: found.workspace };
  } catch (error) {
    return { heading: "This chat cannot be opened", error: `The browser's storage could not be read: ${reasonOf(error)}` };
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
  // As the page opened: being saved gives it an address of its own, which opens nothing anew.
  const [address, setAddress] = useState({ search });
  const [opened, setOpened] = useState<Read>();
  useEffect(() => {
    let current = true;
    void read(address.search, owner).then((next) => {
      if (!current) return;
      if (next === "nothing") navigate("/", { replace: true });
      else setOpened(next);
    });
    return () => { current = false; };
  }, [address, owner.portal, owner.username]);
  if (!opened || opened === "nothing") return null;
  if ("error" in opened) return <NoAppPage heading={opened.heading} back={WORKSPACES}><p>{opened.error}</p></NoAppPage>;
  return <OpenWorkspace opened={opened} apps={apps} owner={owner} connection={connection} onOpenLatest={(id) => { setOpened(undefined); setAddress({ search: `?id=${id}` }); }} />;
}

const IDLE: WorkspaceStatus = { busy: true, unsaved: false, lost: [] };

function OpenWorkspace({ opened: { definition, record }, apps, owner, connection, onOpenLatest }: Omit<WorkspacePageProps, "search"> & {
  readonly opened: Opened;
  /** Opens the record as it is now, in place of what is here. */
  onOpenLatest(id: string): void;
}) {
  const [workspace, setWorkspace] = useState<SavedWorkspace | null>(null);
  const subscribe = useCallback((listener: () => void) => workspace?.subscribe(listener) ?? (() => undefined), [workspace]);
  const status = useSyncExternalStore(subscribe, () => workspace?.getStatus() ?? IDLE);
  const [autosave] = useState(() => createAutosave<WorkspaceRecord>({
    ...(record ? { opened: record } : {}),
    save: (content, as) => store.save(owner, { ...content, map: definition.map, ...(definition.catalogs ? { catalogs: definition.catalogs } : {}) }, as),
    onLeft: (left, look) => store.left(owner, left, look),
    titleFrom,
    onMade: ({ id }) => navigate(`/chat?id=${id}`, { replace: true }),
  }));
  useEffect(() => () => autosave.dispose(), [autosave]);
  const keeping = useSyncExternalStore(autosave.subscribe, autosave.getState);
  const { record: saved } = keeping;
  const [guard] = useState<LeaveGuard>(() => ({ pending: autosave.pending, settle: autosave.settle, leaving: autosave.keepLook, loses: () => lossOf(autosave) }));
  useLeaveGuard(guard);

  /** Its name alone, at once: nothing else of it is saved. Why not, when it was not. */
  async function rename(title: string): Promise<string | undefined> {
    try {
      await store.rename(owner, saved!.id, title);
      autosave.renamed(title);
      return undefined;
    } catch (error) {
      return reasonOf(error);
    }
  }

  return (
    <AppPage
      definition={definition}
      connection={connection}
      keeping={{ ...(saved ? { opening: saved } : {}), onStarted: (next) => { setWorkspace(next); autosave.follow(next); } }}
      notice={<>
        <Elsewhere autosave={autosave} keeping={keeping} owner={owner} onOpenLatest={onOpenLatest} />
        <Lost workspace={workspace} status={status} />
      </>}
      heading={(title) => <>
        {saved && <Title title={saved.title} rename={rename} />}
        <MapChip title={title} current={definition.map.itemId} connection={connection} />
      </>}
      actions={(title) => {
        const name = saved && namedByHand(saved.title, workspace) ? saved.title : undefined;
        return <span className="workspace-save">
          <Keeping keeping={keeping} onRetry={autosave.retry} />
          <ShareAsApp title={name ?? title} named={name !== undefined} definition={definition} status={status} workspace={workspace} apps={apps} />
        </span>;
      }}
    />
  );
}

/** A saved workspace's title, pressed to rename it. */
function Title({ title, rename }: { readonly title: string; rename(title: string): Promise<string | undefined> }) {
  const [naming, setNaming] = useState(false);
  return <>
    <button type="button" className="workspace-title" aria-label={`Rename “${title}”`} title={`${title}. Rename`} aria-haspopup="dialog" onClick={() => setNaming(true)}>{title}</button>
    {naming && <TitleDialog heading="Rename the chat" title={title} action="Rename" onClose={() => setNaming(false)} onNamed={rename} />}
  </>;
}

const MAX_FROM_QUESTION = 60;

/** A workspace's first question as its title until it is renamed, cut at a word where it has them. */
function titleFrom(question: string): string {
  const words = question.replace(/\s+/g, " ").trim();
  const letters = [...words];
  if (letters.length <= MAX_FROM_QUESTION) return words;
  const cut = letters.slice(0, MAX_FROM_QUESTION - 1).join("");
  const space = cut.lastIndexOf(" ");
  return `${space > MAX_FROM_QUESTION / 2 ? cut.slice(0, space) : cut}…`;
}

/** Another name than the one it was made apart from. */
function copyOf(title: string): string {
  const mark = " (copy)";
  return `${title.slice(0, MAX_TITLE_CHARACTERS - mark.length).trimEnd()}${mark}`;
}

/** Whether its user named it: its first question is the conversation's, and none of that is an app's. */
function namedByHand(title: string, workspace: SavedWorkspace | null): boolean {
  const own = titleFrom(workspace?.firstAsked() ?? "");
  return title !== own && title !== copyOf(own);
}

/** Whether what is here is saved, and if not why, to try again. */
function Keeping({ keeping: { phase, reason, unsent }, onRetry }: { readonly keeping: AutosaveState<WorkspaceRecord>; onRetry(): void }) {
  if (phase === "failed") {
    const words = `Not saved: ${reason}`;
    return <>
      <span className="dialogue-error" role="alert" title={words}>{words}</span>
      <button type="button" className="secondary-button" onClick={onRetry}>Retry</button>
    </>;
  }
  if (phase === "elsewhere") return <span className="dialogue-error" role="status">Not saved</span>;
  const words = phase === "saving" ? "Saving…" : phase === "saved" ? unsent ? "Saved, except inputs not run" : "Saved" : "";
  return <span className="subtle" role="status" title={words}>{words}</span>;
}

/** Another tab saved or deleted this since: nothing of either is lost by what its user chooses, but what they say to let go of. */
function Elsewhere({ autosave, keeping: { elsewhere, record }, owner, onOpenLatest }: {
  readonly autosave: Autosave<WorkspaceRecord>;
  readonly keeping: AutosaveState<WorkspaceRecord>;
  readonly owner: WorkspaceOwner;
  onOpenLatest(id: string): void;
}) {
  const [failed, setFailed] = useState<string>();
  if (!elsewhere || !record) return null;
  /** What is here is let go of only once there is another to open. */
  async function openLatest() {
    try {
      const found = await store.get(owner, record!.id);
      if (!found) { autosave.gone(); return; }
      if ("error" in found) setFailed(`It cannot be opened: ${found.error}`);
      else onOpenLatest(record!.id);
    } catch (error) {
      setFailed(`It cannot be opened: ${reasonOf(error)}`);
    }
  }
  return (
    <section className="workspace-lost" role="alert">
      <ul>
        <li>
          {elsewhere === "newer" ? <>
            <span>This was changed in another tab, so what you do here is no longer saved. Opening the latest lets go of what changed here.</span>
            <button type="button" className="link-button" onClick={() => void openLatest()}>Open the latest</button>
            <button type="button" className="link-button" onClick={() => autosave.separate(copyOf(record.title))}>Keep this as a copy</button>
          </> : <>
            <span>This was deleted in another tab, so what you do here is no longer saved.</span>
            <button type="button" className="link-button" onClick={() => autosave.separate(record.title)}>Save as new</button>
            <button type="button" className="link-button" onClick={() => { autosave.dispose(); navigate(WORKSPACES.to); }}>Leave without saving</button>
          </>}
          {failed && <span className="dialogue-error">{failed}</span>}
        </li>
      </ul>
    </section>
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
            <span>This chat was not opened whole: {failed}. What was saved is unchanged, and cannot be saved over from here.</span>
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
      <button ref={chip} type="button" className="map-chip" aria-label={`Map: ${title}`} title={`Map: ${title}. Choose another, for a new chat`} aria-haspopup="dialog" aria-expanded={picking} onClick={() => setPicking(true)}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 3.5l4-1.5 5 1.5 4-1.5v10.5l-4 1.5-5-1.5-4 1.5zM5.5 2v10.5M10.5 3.5V14" /></svg>
        <span>{title}</span>
      </button>
      {picking && (
        <NewWorkspace connection={connection} current={current} returnFocus={chip} onClose={() => setPicking(false)} />
      )}
    </span>
  );
}
