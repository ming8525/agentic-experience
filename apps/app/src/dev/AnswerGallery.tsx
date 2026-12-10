/**
 * Dev only (`/dev/gallery`): real answers, recorded from live runs
 * (`answers.json`), drawn the way the app's chat draws them — the same
 * catalog, `SurfaceView` and `ChatView` — so the answers' theme and layout can
 * be worked on without a model or a map. Not in the build.
 *
 * Buttons do nothing here; there is no map to act on.
 */

import { createAnswerSurface, type AnswerSurface } from "@agentic-workspace/a2ui/surface.js";
import type { ReactCatalogComponent } from "@agentic-workspace/a2ui/react.js";
import { renderSurface } from "@agentic-workspace/a2ui/SurfaceView.js";
import type { AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { ChatView } from "@agentic-workspace/chat/ChatView.js";
import type { ChatEntry, ChatSource } from "@agentic-workspace/chat/transcript.js";
import { APP_CATALOGS, type AppCatalogName } from "@agentic-workspace/definition/app-definition.js";
import { createSendUi } from "@agentic-workspace/a2ui/express.js";
import { pageCatalog } from "@agentic-workspace/runtime/ui/page-catalog.js";

import answers from "./answers.json";
import { REWRITES } from "./rewrites.js";

interface RecordedTurn {
  readonly user: string | null;
  readonly notes: readonly string[];
  readonly text: string;
  readonly catalogId?: string;
  readonly messages?: readonly AgentToRendererMessage[];
}

type View = AnswerSurface<ReactCatalogComponent>;

/** The catalogs a recorded catalog id names (`map-app+chart+format`). */
function catalogsOf(id: string | undefined): AppCatalogName[] {
  const known: readonly string[] = APP_CATALOGS;
  return (id ?? "").split("+").filter((name): name is AppCatalogName => known.includes(name));
}

function entriesOf(turn: RecordedTurn): ChatEntry<View>[] {
  let surface: { id: string; view: View } | undefined;
  if (turn.messages) {
    const view = createAnswerSurface(pageCatalog(catalogsOf(turn.catalogId)).drawn);
    view.ingest(turn.messages);
    const created = turn.messages.find((message) => "createSurface" in message) as { createSurface: { surfaceId: string } } | undefined;
    surface = { id: created?.createSurface.surfaceId ?? "answer", view };
  }
  return [
    ...(turn.user ? [{ kind: "user" as const, text: turn.user }] : []),
    // Recorded as the page showed them, "name: what it said".
    ...turn.notes.map((note) => ({ kind: "step" as const, name: note.split(": ")[0]!, text: note.slice(note.indexOf(": ") + 2) })),
    { kind: "assistant" as const, text: turn.text, ...(surface ? { surface } : {}) },
  ];
}

function staticSource(entries: readonly ChatEntry<View>[]): ChatSource<View> {
  const state = { entries, busy: false };
  return { getState: () => state, subscribe: () => () => {}, ask: async () => {} };
}

type Created = { createSurface: { surfaceId: string; dataModel?: { results?: Record<string, unknown> } } };

const createdOf = (turn: RecordedTurn) => turn.messages?.find((message) => "createSurface" in message) as Created | undefined;

/** Every recorded result, so that a rewrite may show several. */
const RECORDED_RESULTS = Object.assign({}, ...(answers as unknown as RecordedTurn[]).map((turn) => createdOf(turn)?.createSurface.dataModel?.results ?? {}));

/** The turn with its surface written again (`rewrites.ts`) over the recorded data, compiled as `send_ui` compiles. */
function rewritten(turn: RecordedTurn, express: string): RecordedTurn {
  const created = createdOf(turn);
  const dataModel = { ...created?.createSurface.dataModel, results: { ...RECORDED_RESULTS, ...created?.createSurface.dataModel?.results } };
  const { catalog } = pageCatalog(catalogsOf(turn.catalogId));
  try {
    const messages = createSendUi(catalog.catalog, { macros: catalog.macros }).parse(express, created?.createSurface.surfaceId ?? "rewrite")
      .map((message) => ("createSurface" in message ? { ...message, createSurface: { ...message.createSurface, dataModel } } : message));
    return { ...turn, messages: messages as AgentToRendererMessage[] };
  } catch (error) {
    return { ...turn, messages: undefined, text: `The rewrite did not compile: ${error instanceof Error ? error.message : String(error)}` };
  }
}

const turns = (answers as unknown as RecordedTurn[]).map((turn, index) => ({
  turn,
  source: staticSource(entriesOf(turn)),
  rewrites: [REWRITES[index] ?? []].flat().map((express) => staticSource(entriesOf(rewritten(turn, express)))),
}));

export function AnswerGallery() {
  return (
    <main className="answer-gallery">
      {turns.flatMap(({ turn, source, rewrites }, index) => [
        <section key={index} className="answer-gallery-item" aria-label={turn.user ?? "Opening"}>
          <h2>{index}. {turn.user ?? "Opening"}</h2>
          <div className="map-app-chat">
            <ChatView source={source} ready={false} emptyText="" composerLabel="Ask about this map" renderSurface={renderSurface} />
          </div>
        </section>,
        ...rewrites.map((rewrite, nth) => (
          <section key={`${index}-rewrite-${nth}`} className="answer-gallery-item is-rewrite" aria-label={`${turn.user} (rewritten${nth > 0 ? ` ${nth + 1}` : ""})`}>
            <h2>{index}. rewritten with the display primitives{nth > 0 ? ` (${nth + 1})` : ""}</h2>
            <div className="map-app-chat">
              <ChatView source={rewrite} ready={false} emptyText="" composerLabel="Ask about this map" renderSurface={renderSurface} />
            </div>
          </section>
        )),
      ])}
    </main>
  );
}
