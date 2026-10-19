import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { compileDefinition, type ScenarioDefinition } from "./definition.js";
import { dialogueLimits, type DefinitionDialogue } from "./agent/definition-dialogue.js";
import type { DialogueConnectionProps } from "./ModelConnection.js";
import type { DialogueComposer } from "./use-dialogue-composer.js";
import { SchemaInspector, type SchemaInspectorView } from "./SchemaInspector.js";

export interface DefinitionCandidateView {
  candidateId: string;
  jsonOpen: boolean;
  uiOpen: boolean;
}
export interface DefinitionDialoguePanelProps extends Pick<DialogueConnectionProps, "connectionReady"> {
  controller: DefinitionDialogue;
  composer: DialogueComposer;
  activeDefinition: ScenarioDefinition;
  loadDefinition: (definition: ScenarioDefinition) => boolean;
  schemaView: SchemaInspectorView;
  onSchemaViewChange: (part: keyof SchemaInspectorView, open: boolean) => void;
  candidateView: DefinitionCandidateView | null;
  onCandidateViewChange: (candidateId: string, part: "jsonOpen" | "uiOpen", open: boolean) => void;
}

export function DefinitionDialoguePanel({ controller, composer, activeDefinition, loadDefinition, connectionReady, schemaView, onSchemaViewChange, candidateView, onCandidateViewChange }: DefinitionDialoguePanelProps) {
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const transcript = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [state.messages]);
  const generating = state.phase === "generating";
  const currentView = candidateView?.candidateId === state.pending?.candidateId ? candidateView : null;
  // Review is pure compilation, never a preview Host or running session.
  const review = useMemo(() => {
    if (!state.pending) return null;
    const compiled = compileDefinition(state.pending.definition);
    return { ...compiled, json: JSON.stringify(compiled.definition, null, 2) };
  }, [state.pending]);
  const required = new Set(review?.definition.dataSchema.required ?? []);

  return (
    <section className="definition-dialogue" aria-label="对话生成定义">
      <p className="dialogue-privacy" id="dialogue-privacy">需求、已完成对话和参考定义会发送到上方所选模型服务；当前表单的草稿与已保存记录不会自动发送。只有主动发送需求才会调用模型。</p>

      <div className="dialogue-grid">
        <section className="panel dialogue-panel" aria-labelledby="dialogue-heading">
          <div className="panel-heading">
            <h2 id="dialogue-heading">需求对话</h2>
            <button type="button" className="text-button" onClick={composer.reset}>开始新需求</button>
          </div>
          <div className="dialogue-body">
            <div ref={transcript} className="dialogue-transcript" role="log" aria-label="已完成对话" aria-live="polite" tabIndex={0}>
              {state.messages.length ? state.messages.map((message, index) => (
                <div className={`dialogue-message ${message.role}`} key={index}>
                  <span className="message-role">{message.role === "user" ? "你" : "模型回复"}</span>
                  <p>{message.content}</p>
                </div>
              )) : <p className="transcript-empty">从要记录什么开始，再补充字段和规则。模型回复仅用于讨论，不代表定义已启用或记录已保存。</p>}
            </div>
            <form className="requirement-form" onSubmit={composer.send} autoComplete="off">
              <div className="requirement-label"><label htmlFor="definition-requirement">描述需求</label><span className="subtle">{generating ? "本轮发送内容" : "可继续补充或修改"}</span></div>
              <textarea id="definition-requirement" value={composer.text} readOnly={generating} maxLength={dialogueLimits.userCharacters} aria-describedby="requirement-hint dialogue-privacy" placeholder="例如：记录样品交接，需要编号、接收人和保存条件。" onChange={(event) => composer.change(event.target.value)} />
              <p id="requirement-hint" className="composer-hint">{generating ? "正在生成。可停止本轮，或开始新需求；也可切到“使用 Schema”继续填表。" : `每条最多 ${dialogueLimits.userCharacters} 字符，每个需求最多 ${dialogueLimits.turns} 轮。只讨论定义，不填写业务记录。`}</p>
              <div className="dialogue-actions">
                <button type="submit" className="primary-button" disabled={generating || !composer.text.trim() || !connectionReady}>发送需求</button>
                {generating && <button type="button" className="secondary-button" onClick={() => controller.cancel()}>停止生成</button>}
                {!connectionReady && <span className="subtle">请先在上方登录 ArcGIS。</span>}
              </div>
            </form>
            <p className="dialogue-notice" role="status">{state.notice}</p>
            {state.error && <p className="dialogue-error" role="alert">{state.error}</p>}
          </div>
        </section>

        <section className="panel candidate-panel" aria-labelledby="candidate-heading">
          <div className="panel-heading"><h2 id="candidate-heading">待确认定义</h2><span className="candidate-state">{review ? "本地校验通过 · 未启用" : "尚无候选"}</span></div>
          {review && state.pending ? (
            <div className="candidate-body">
              <h3>{review.title}</h3>
              <p className="definition-key"><code>{review.definition.id}</code><span>版本 {review.definition.version}</span></p>
              <dl className="candidate-fields" tabIndex={0} aria-label="候选字段与约束">
                {Object.entries(review.definition.dataSchema.properties).map(([name, schema]) => (
                  <div className="candidate-field" key={name}>
                    <dt><strong>{review.fields[name].label}</strong><code>{name}</code></dt>
                    <dd><span>{required.has(name) ? "必填属性" : "可选属性"}</span><span>string</span>{schema.minLength !== undefined && <span>minLength: {schema.minLength} · 至少 {schema.minLength} 字符</span>}
                      {schema.enum && <div className="candidate-enum"><span>enum</span><ul>{schema.enum.map((option) => <li key={option}><code>{JSON.stringify(option)}</code></li>)}</ul></div>}
                    </dd>
                  </div>
                ))}
              </dl>
              <p className="candidate-rule-hint">必填要求属性存在；非空与长度由 minLength 约束。</p>
              <div className="component-contracts"><span className="subtle">候选组件范围</span><div>{review.definition.componentRefs.map((name) => <code key={name}>{name}</code>)}</div><small>唯一业务操作：<code>record.create</code></small></div>
              <details className="candidate-json" key={state.pending.candidateId} open={currentView?.jsonOpen ?? false} onToggle={(event) => {
                if (event.target === event.currentTarget) onCandidateViewChange(state.pending!.candidateId, "jsonOpen", event.currentTarget.open);
              }}><summary>查看候选 JSON（只读）</summary><pre tabIndex={0}>{review.json}</pre></details>
              <div className="candidate-activation">
                <p>这份候选尚未启用，也没有写入记录。启用会清空当前记录和未提交草稿，并再次询问确认。</p>
                <button type="button" className="primary-button" onClick={() => {
                  if (state.pending) controller.activate(state.pending.candidateId, loadDefinition);
                }}>确认并启用</button>
              </div>
            </div>
          ) : (
            <div className="candidate-empty">
              <span className="candidate-placeholder" aria-hidden="true">待审阅</span>
              <p>目前没有可启用的候选定义。</p>
              <p>发送需求后，只有通过本地校验的提案才会出现在这里。单独的模型回复不会启用表单或保存记录。</p>
            </div>
          )}
        </section>
      </div>
      <SchemaInspector activeDefinition={activeDefinition} pending={state.pending} phase={state.phase}
        view={schemaView} onViewChange={onSchemaViewChange} pendingUIOpen={currentView?.uiOpen ?? false}
        onPendingUIOpenChange={(candidateId, open) => onCandidateViewChange(candidateId, "uiOpen", open)} />
    </section>
  );
}
