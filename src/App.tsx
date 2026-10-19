import { useEffect, useRef, useState } from "react";
import { fixtures } from "../fixtures/scenarios.js";
import { createDemoSession } from "./ui-bridge.js";
import { createDefinitionDialogue } from "./agent/definition-dialogue.js";
import type { DefinitionCandidateView } from "./DefinitionDialogue.js";
import { createRecordDialogue, type RecordDialogue } from "./agent/record-dialogue.js";
import type { RecordCandidateView } from "./RecordDialogue.js";
import type { SchemaInspectorView } from "./SchemaInspector.js";
import { ModelConnection, useModelConnection } from "./ModelConnection.js";
import { useDialogueComposer } from "./use-dialogue-composer.js";
import { useWorkspaceRoute, workspaceRoutes } from "./workspace-route.js";
import { BuilderPage } from "./pages/BuilderPage.js";
import { UsePage } from "./pages/UsePage.js";

export function App() {
  const { route, onNavigate } = useWorkspaceRoute();
  const [active, setActive] = useState(() => {
    const session = createDemoSession(fixtures[0].definition);
    return { session, recordDialogue: createRecordDialogue(session) };
  });
  const { session, recordDialogue } = active;
  // Updated synchronously in the definition swap, not by a later effect.
  // Async auth transitions always reset the currently installed controller.
  const activeRef = useRef(active);
  const [dialogue] = useState(() => createDefinitionDialogue());
  const [editor, setEditor] = useState(() => JSON.stringify(fixtures[0].definition, null, 2));
  const [loadError, setLoadError] = useState("");
  const [editorOpen, setEditorOpen] = useState(false);
  const [schemaView, setSchemaView] = useState<SchemaInspectorView>({ open: false, activeUIOpen: false });
  // One bounded slot per candidate kind, not a cache of previous conversations.
  const [definitionCandidateView, setDefinitionCandidateView] = useState<DefinitionCandidateView | null>(null);
  const [recordCandidateView, setRecordCandidateView] = useState<(RecordCandidateView & { instanceId: string }) | null>(null);
  const contextRevision = useRef(0);
  const connection = useModelConnection((notice) => {
    contextRevision.current += 1;
    dialogue.reset(notice);
    activeRef.current.recordDialogue.reset(notice);
  });
  const composerConnection = {
    readConnection: connection.read,
    getContextRevision: () => contextRevision.current,
  };
  const definitionComposer = useDialogueComposer({ controller: dialogue, ...composerConnection });
  const recordComposer = useDialogueComposer({
    controller: recordDialogue,
    ...composerConnection,
    isCurrent: () => activeRef.current.session === session && activeRef.current.recordDialogue === recordDialogue,
  });

  useEffect(() => () => { active.recordDialogue.dispose(); active.session.dispose(); }, [active]);
  useEffect(() => () => dialogue.dispose(), [dialogue]);

  function changeDefinitionCandidateView(candidateId: string, part: "jsonOpen" | "uiOpen", open: boolean) {
    setDefinitionCandidateView((current) => {
      // A queued native toggle from a replaced candidate cannot update its successor.
      if (dialogue.getSnapshot().pending?.candidateId !== candidateId) return current;
      const view = current?.candidateId === candidateId ? current : { candidateId, jsonOpen: false, uiOpen: false };
      return view[part] === open ? view : { ...view, [part]: open };
    });
  }
  function changeRecordCandidateOpen(candidateId: string, open: boolean) {
    setRecordCandidateView((current) => {
      if (activeRef.current.session !== session || activeRef.current.recordDialogue !== recordDialogue
        || recordDialogue.getSnapshot().pending?.candidateId !== candidateId) return current;
      const view = current?.instanceId === session.host.instanceId && current.candidateId === candidateId
        ? current : { instanceId: session.host.instanceId, candidateId, jsonOpen: false };
      return view.jsonOpen === open ? view : { ...view, jsonOpen: open };
    });
  }

  // Both entry points use the same synchronous prepare-confirm-swap transaction.
  // Agents never receive a session; filling a record never uses this swap path.
  function loadDefinition(input: unknown, canCommit?: () => boolean): boolean {
    recordDialogue.reset("已尝试载入定义，业务对话和候选已清除；只有校验并确认后才会切换表单。");
    const candidate = createDemoSession(input);
    let candidateDialogue: RecordDialogue | undefined;
    let installed = false;
    try {
      const nextEditor = JSON.stringify(candidate.definition, null, 2);
      const confirmed = window.confirm("载入定义会清空当前记录和未提交草稿。是否继续？");
      // Native confirmation blocks expiry timers. Generated loads must recheck
      // authorization and candidate identity before disposing the current Host.
      // Check even on cancellation so expiry cannot leave an actionable candidate.
      if ((canCommit && !canCommit()) || !confirmed) return false;
      candidateDialogue = createRecordDialogue(candidate);
      const next = { session: candidate, recordDialogue: candidateDialogue };
      activeRef.current = next;
      // Preserve the old keyed Workspace's input isolation without an effect that
      // could erase input typed into the newly installed session.
      recordComposer.clear();
      setRecordCandidateView(null);
      recordDialogue.dispose();
      session.dispose();
      setActive(next);
      setEditor(nextEditor);
      setLoadError("");
      installed = true;
      return true;
    } finally {
      if (!installed) { candidateDialogue?.dispose(); candidate.dispose(); }
    }
  }

  function loadGeneratedDefinition(input: unknown): boolean {
    const pending = dialogue.getSnapshot().pending;
    const revision = contextRevision.current;
    if (!pending || pending.definition !== input) return false;
    return loadDefinition(input, () => connection.read() !== null
      && contextRevision.current === revision && dialogue.getSnapshot().pending === pending);
  }

  function loadManualDefinition(readInput: () => unknown) {
    // Invalidate before even parsing JSON: unsuccessful manual attempts also end
    // the conversation and revoke any candidate or outstanding generation.
    contextRevision.current += 1;
    dialogue.reset("已尝试载入手工定义，对话和候选已清除；只有校验并确认后才会切换当前表单。");
    recordDialogue.reset("已尝试载入手工定义，业务对话和候选已清除；当前表单与记录尚未改变。");
    setLoadError("");
    try {
      loadDefinition(readInput());
    } catch (error) {
      setLoadError(error instanceof SyntaxError
        ? "定义不是有效的 JSON；当前视图和记录保持不变。"
        : error instanceof Error ? error.message : "定义不合法，未切换当前视图。");
    }
  }

  function loadEditor() {
    loadManualDefinition(() => JSON.parse(editor));
  }

  const building = route === "/builder";
  return (
    <main className="app-shell">
      <header className="masthead"><a className="wordmark" href="#main-heading"><span className="brand-mark" aria-hidden="true">a</span>Agentic Workspace</a><span className="stage-label">阶段 2 / 定义与记录</span></header>
      <nav className="workspace-nav" aria-label="工作区导航">
        {workspaceRoutes.map((entry) => <a key={entry.path} href={entry.path} aria-current={route === entry.path ? "page" : undefined} onClick={onNavigate}>{entry.label}</a>)}
      </nav>
      <section className="intro">
        <div>
          <p className="eyebrow">{building ? "定义字段与规则，候选经确认才启用" : "沿用已启用规则，每条记录单独确认"}</p>
          <h1 id="main-heading" tabIndex={-1}>{building ? "构建 Schema，先审阅再启用。" : "使用 Schema，保存才写入。"}</h1>
          <p>{building ? "通过需求对话准备定义，或载入手工示例与 JSON。确认启用后，再前往使用页填写记录；切页不会自动启用候选。" : "直接使用当前示例，也可先到构建页调整规则。对话候选需确认填入原表单；只有点击原保存按钮，Host 才校验、写入并实际读回。"}</p>
        </div>
        <div className="proof-path" aria-label="验证路径">
          <span>{building ? "描述需求" : "审阅草稿"}</span><i aria-hidden="true">→</i><span>{building ? "审阅候选" : "确认填入"}</span><i aria-hidden="true">→</i><strong>{building ? "确认启用" : "保存读回"}</strong>
        </div>
      </section>
      <ModelConnection connection={connection} />
      {building ? (
        <BuilderPage session={session} definitionDialogue={{
          controller: dialogue, composer: definitionComposer, activeDefinition: session.definition,
          loadDefinition: loadGeneratedDefinition, connectionReady: connection.ready,
          schemaView, onSchemaViewChange: (part, open) => setSchemaView((view) => view[part] === open ? view : { ...view, [part]: open }),
          candidateView: definitionCandidateView, onCandidateViewChange: changeDefinitionCandidateView,
        }} editor={editor} onEditorChange={setEditor} editorOpen={editorOpen} onEditorOpenChange={setEditorOpen}
          loadError={loadError} loadFixture={(definition) => loadManualDefinition(() => definition)} loadEditor={loadEditor} onNavigate={onNavigate} />
      ) : (
        <UsePage key={session.host.instanceId} session={session} recordDialogue={{
          controller: recordDialogue, contract: session.recordContract, composer: recordComposer, connectionReady: connection.ready,
          candidateView: recordCandidateView?.instanceId === session.host.instanceId ? recordCandidateView : null,
          onCandidateOpenChange: changeRecordCandidateOpen,
        }} />
      )}
      <footer>阶段 2 当前切片：Agent 只提出定义或记录草稿，不直接操作业务数据。确认填入、手工编辑和原表单保存都不调用模型；两页共享当前工作区内存，刷新或新标签会重新开始，不写入业务后端。</footer>
    </main>
  );
}
