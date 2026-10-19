import type { MouseEventHandler } from "react";
import { fixtures } from "../../fixtures/scenarios.js";
import { DefinitionDialoguePanel, type DefinitionDialoguePanelProps } from "../DefinitionDialogue.js";
import type { ScenarioDefinition } from "../definition.js";
import type { DemoSession } from "../ui-bridge.js";

interface BuilderPageProps {
  session: DemoSession;
  definitionDialogue: DefinitionDialoguePanelProps;
  editor: string;
  onEditorChange: (value: string) => void;
  editorOpen: boolean;
  onEditorOpenChange: (open: boolean) => void;
  loadError: string;
  loadFixture: (definition: ScenarioDefinition) => void;
  loadEditor: () => void;
  onNavigate: MouseEventHandler<HTMLAnchorElement>;
}

export function BuilderPage({ session, definitionDialogue, editor, onEditorChange, editorOpen, onEditorOpenChange, loadError, loadFixture, loadEditor, onNavigate }: BuilderPageProps) {
  return (
    <section className="builder-page" aria-label="构建 Schema 工作区">
      <DefinitionDialoguePanel {...definitionDialogue} />
      <div className="workspace-heading builder-active-definition">
        <div>
          <p className="eyebrow">当前定义</p>
          <h2>{session.title}</h2>
          <p className="definition-key"><code>{session.definition.id}</code><span>版本 {session.definition.version}</span><span className="active-definition-state">已启用</span></p>
        </div>
        <a className="secondary-button use-schema-link" href="/app" onClick={onNavigate}>去使用当前 Schema</a>
      </div>
      <nav className="fixture-picker" aria-label="开发验证夹具">
        <span className="fixture-label">手工验证夹具</span>
        {fixtures.map((fixture) => <button key={fixture.definition.id} aria-pressed={session.definition.id === fixture.definition.id} onClick={() => loadFixture(fixture.definition)}><strong>{fixture.label}</strong><span>{fixture.description}</span></button>)}
      </nav>
      {loadError && <p className="load-error" role="alert">{loadError}</p>}
      <details className="definition-editor" open={editorOpen} onToggle={(event) => {
        if (event.target === event.currentTarget) onEditorOpenChange(event.currentTarget.open);
      }}>
        <summary>查看或编辑定义 JSON</summary>
        <p>仅接受当前 demo 支持的声明式表单。先完整校验，成功后再确认切换；无效定义不会替换当前视图。尝试载入也会结束两种对话并清除待确认候选。</p>
        <textarea aria-label="定义 JSON" value={editor} onChange={(event) => onEditorChange(event.target.value)} spellCheck={false} />
        <div><button className="secondary-button" onClick={loadEditor}>校验并载入定义</button><span className="subtle">切换会清空当前记录与草稿</span></div>
      </details>
    </section>
  );
}
