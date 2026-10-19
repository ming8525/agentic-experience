import { useEffect, useRef, useSyncExternalStore } from "react";
import { dialogueLimits } from "./agent/dialogue-safety.js";
import type { RecordDialogue } from "./agent/record-dialogue.js";
import type { RecordContract } from "./record-draft.js";
import type { DialogueConnectionProps } from "./ModelConnection.js";
import type { DialogueComposer } from "./use-dialogue-composer.js";

export interface RecordCandidateView {
  candidateId: string;
  jsonOpen: boolean;
}
export interface RecordDialoguePanelProps extends Pick<DialogueConnectionProps, "connectionReady"> {
  controller: RecordDialogue;
  contract: RecordContract;
  composer: DialogueComposer;
  candidateView: RecordCandidateView | null;
  onCandidateOpenChange: (candidateId: string, open: boolean) => void;
}

export function RecordDialoguePanel({ controller, contract, composer, connectionReady, candidateView, onCandidateOpenChange }: RecordDialoguePanelProps) {
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const transcript = useRef<HTMLDivElement>(null);
  const generating = state.phase === "generating";
  useEffect(() => {
    if (transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [state.messages]);

  return (
    <section className="record-dialogue" aria-label="对话填写记录">
      <div className="record-dialogue-heading"><h3>对话填写记录</h3><span>候选 → 填入草稿 → 原表单保存</span></div>
      <p className="dialogue-privacy" id="record-privacy">本条业务文本、已完成业务对话、最近校验候选和当前字段规则（含标签与选项）会发送到上方所选模型服务。不会自动发送手工表单草稿、初始值、已保存记录或定义构建对话；只有主动发送才调用模型。</p>
      <div className="dialogue-grid">
        <section className="panel dialogue-panel" aria-labelledby="record-dialogue-heading">
          <div className="panel-heading">
            <h2 id="record-dialogue-heading">本条记录的对话</h2>
            <button type="button" className="text-button" onClick={composer.reset}>开始新记录</button>
          </div>
          <div className="dialogue-body">
            <div ref={transcript} className="dialogue-transcript" role="log" aria-label="已完成业务对话" aria-live="polite" tabIndex={0}>
              {state.messages.length ? state.messages.map((message, index) => (
                <div className={`dialogue-message ${message.role}`} key={index}>
                  <span className="message-role">{message.role === "user" ? "你" : "模型回复"}</span><p>{message.content}</p>
                </div>
              )) : <p className="transcript-empty">告诉模型这条记录的内容，再回答缺失字段的问题。模型只提出候选，不会修改规则、填写表单或保存记录。</p>}
            </div>
            <form className="requirement-form" onSubmit={composer.send} autoComplete="off">
              <div className="requirement-label"><label htmlFor="record-description">描述本条记录</label><span className="subtle">{generating ? "本轮发送内容" : "只收集当前定义的字段值"}</span></div>
              <textarea id="record-description" value={composer.text} readOnly={generating} maxLength={dialogueLimits.userCharacters} aria-describedby="record-hint record-privacy" placeholder="描述要记录的内容，也可以继续修改待确认候选。" onChange={(event) => composer.change(event.target.value)} />
              <p id="record-hint" className="composer-hint">{generating ? "正在生成。手工修改表单或保存会使本轮失效；也可主动停止。" : `每条最多 ${dialogueLimits.userCharacters} 字符，每次最多 ${dialogueLimits.turns} 轮。开始新记录只清对话，不清表单。`}</p>
              <div className="dialogue-actions">
                <button type="submit" className="primary-button" disabled={generating || !composer.text.trim() || !connectionReady}>发送记录描述</button>
                {generating && <button type="button" className="secondary-button" onClick={() => controller.cancel()}>停止填写</button>}
                {!connectionReady && <span className="subtle">请先在上方登录 ArcGIS，或直接手工填表。</span>}
              </div>
            </form>
            <p className={`dialogue-notice${state.phase === "filled" ? " draft-filled" : ""}`} role="status">{state.notice}</p>
            {state.error && <p className="dialogue-error" role="alert">{state.error}</p>}
          </div>
        </section>

        <section className="panel candidate-panel" aria-labelledby="record-candidate-heading">
          <div className="panel-heading"><h2 id="record-candidate-heading">待确认草稿</h2><span className="candidate-state">{state.pending ? "校验通过 · 尚未填入" : state.phase === "filled" ? "已填入 · 尚未保存" : "尚无候选"}</span></div>
          {state.pending ? (
            <div className="candidate-body">
              <dl className="candidate-fields record-candidate-values" aria-label="候选字段值" tabIndex={0}>
                {Object.entries(contract.fields).map(([name, field]) => {
                  const value = state.pending!.values[name];
                  const label = field.options?.find((option) => option.value === value)?.label;
                  return <div className="candidate-field" key={name}>
                    <dt><strong>{field.label}</strong><code>{name}</code></dt>
                    <dd>{value === undefined ? <span className="subtle">未选择 · 不提交该属性</span> : value === "" ? <span className="subtle">空字符串</span> : <span className="candidate-value">{value}</span>}
                      {label !== undefined && label !== value && <small>选项标签：{label}</small>}
                    </dd>
                  </div>;
                })}
              </dl>
              <details className="candidate-json record-candidate-json" key={state.pending.candidateId} open={candidateView?.candidateId === state.pending.candidateId && candidateView.jsonOpen} onToggle={(event) => {
                if (event.target === event.currentTarget) onCandidateOpenChange(state.pending!.candidateId, event.currentTarget.open);
              }}><summary>查看候选值 JSON（只读）</summary><pre tabIndex={0}>{JSON.stringify(state.pending.values, null, 2)}</pre></details>
              <div className="candidate-activation">
                <p>确认会<strong>替换整个未提交草稿</strong>，不合并手工数据，不影响已保存记录。填入仍未保存，需再点击原表单的保存按钮。</p>
                <button type="button" className="primary-button" onClick={() => {
                  if (state.pending) controller.apply(state.pending.candidateId);
                }}>确认填入表单</button>
              </div>
            </div>
          ) : (
            <div className="candidate-empty">
              <span className="candidate-placeholder" aria-hidden="true">{state.phase === "filled" ? "已填入，待保存" : "等待完整字段值"}</span>
              <p>{state.phase === "filled" ? "请核对下方表单，再点击原保存按钮。" : "这里仅展示通过完整校验的业务候选。"}</p>
              <p>{state.phase === "filled" ? "本次填入资格已使用；如需调整，可继续对话或直接编辑表单。" : "候选不会自动填入。手工改值、保存或切换定义后，旧候选和业务对话会清除。"}</p>
            </div>
          )}
        </section>
      </div>
    </section>
  );
}
