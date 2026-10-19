import { useSyncExternalStore } from "react";
import { UIAgentSurface } from "@agentic-ui-experience/ui-react";
import type { DemoSession } from "../ui-bridge.js";
import { RecordDialoguePanel, type RecordDialoguePanelProps } from "../RecordDialogue.js";

export function UsePage({ session, recordDialogue }: { session: DemoSession; recordDialogue: RecordDialoguePanelProps }) {
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const fields = Object.entries(session.definition.dataSchema.properties);
  const required = new Set(session.definition.dataSchema.required ?? []);

  return (
    <section className="use-page" aria-label="使用 Schema 工作区">
      <div className="workspace-heading">
        <div>
          <p className="eyebrow">当前定义</p>
          <h2>{session.title}</h2>
          <p className="definition-key"><code>{session.definition.id}</code><span>版本 {session.definition.version}</span><span className="active-definition-state">已启用</span></p>
        </div>
        <span className="memory-badge"><span />仅内存 · 刷新即清空</span>
      </div>

      <RecordDialoguePanel {...recordDialogue} />

      <div className="workspace-grid">
        <section className="panel form-panel" aria-labelledby="form-heading">
          <div className="panel-heading"><h3 id="form-heading">填写记录</h3><span className="subtle">编辑草稿不会写入记录</span></div>
          <div className="generated-form">
            <UIAgentSurface runtime={session.runtime} />
          </div>
          <div className={`feedback ${state.feedback.kind}`} role={state.feedback.kind === "error" ? "alert" : "status"} aria-live="polite">
            {state.feedback.messages.map((message, index) => <p key={index}>{message}</p>)}
          </div>
          {state.projectionError && (
            <div className="projection-error" role="alert">
              <p>记录已保存在 Host，但表单视图未刷新。不会撤销记录或再次执行写入。</p>
              <button className="secondary-button" onClick={() => session.refresh()}>重建表单视图</button>
            </div>
          )}
        </section>

        <section className="panel records-panel" aria-labelledby="records-heading">
          <div className="panel-heading"><h3 id="records-heading">Host 已保存记录</h3><span className="record-count" aria-label="已保存记录数">{state.host.records.length}</span></div>
          {state.host.records.length === 0 ? (
            <div className="empty-state">
              <div className="empty-mark" aria-hidden="true"><span /><span /><span /></div>
              <h4>这里还没有记录</h4>
              <p>填写表单并保存。只有通过校验、实际写入内存的数据才会出现在这里。</p>
            </div>
          ) : (
            <ol className="record-list">
              {[...state.host.records].reverse().map((record) => (
                <li key={record.recordId} className="record-card">
                  <div className="record-heading"><span className="saved-mark">已写入</span><time dateTime={record.createdAt}>{new Date(record.createdAt).toLocaleTimeString("zh-CN", { hour12: false })}</time></div>
                  <dl>
                    {fields.map(([name]) => (
                      <div key={name}><dt>{session.fieldLabels[name] ?? name}</dt><dd>{record.data[name] === undefined ? <span className="subtle">未填写</span> : record.data[name] === "" ? <span className="subtle">空字符串</span> : record.data[name]}</dd></div>
                    ))}
                  </dl>
                  <details className="receipt"><summary>查看真实回执</summary><dl>
                    <div><dt>recordId</dt><dd><code>{record.recordId}</code></dd></div>
                    <div><dt>definition</dt><dd><code>{record.definitionId}@{record.definitionVersion}</code></dd></div>
                    <div><dt>instanceId</dt><dd><code>{record.instanceId}</code></dd></div>
                  </dl></details>
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>

      <section className="contract-strip" aria-labelledby="contract-heading">
        <div className="contract-intro"><p className="eyebrow">这份定义的边界</p><h3 id="contract-heading">字段与组件子集</h3><p>表单可以不同，校验与写入走同一条路径。</p></div>
        <div className="field-contracts">
          {fields.map(([name, schema]) => <div className="field-contract" key={name}><code>{name}</code><span>{required.has(name) ? "必填属性" : "可选属性"}{schema.minLength ? ` · 至少 ${schema.minLength} 字符` : ""}</span>{schema.enum && <small>{schema.enum.join(" / ")}</small>}</div>)}
        </div>
        <div className="component-contracts"><span className="subtle">当前可用组件</span><div>{session.definition.componentRefs.map((name) => <code key={name}>{name}</code>)}</div><small>唯一业务操作：record.create</small></div>
      </section>
    </section>
  );
}
