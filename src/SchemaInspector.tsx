import { useMemo } from "react";
import type { ScenarioDefinition } from "./definition.js";
import type { DialogueSnapshot, PendingDefinition } from "./agent/definition-dialogue.js";

export interface SchemaInspectorView {
  open: boolean;
  activeUIOpen: boolean;
}
interface SchemaInspectorProps {
  activeDefinition: ScenarioDefinition;
  pending: PendingDefinition | null;
  phase: DialogueSnapshot["phase"];
  view: SchemaInspectorView;
  onViewChange: (part: keyof SchemaInspectorView, open: boolean) => void;
  pendingUIOpen: boolean;
  onPendingUIOpenChange: (candidateId: string, open: boolean) => void;
}

function DefinitionSchema({ definition, label, uiOpen, onUIOpenChange }: {
  definition: ScenarioDefinition;
  label: string;
  uiOpen: boolean;
  onUIOpenChange: (open: boolean) => void;
}) {
  const json = useMemo(() => {
    const message = definition.uiMessages.find((item) => "updateComponents" in item);
    return {
      data: JSON.stringify(definition.dataSchema, null, 2),
      components: JSON.stringify(message?.updateComponents.components ?? [], null, 2),
    };
  }, [definition]);

  return (
    <>
      <p className="definition-key"><code>{definition.id}</code><span>版本 {definition.version}</span><span>{Object.keys(definition.dataSchema.properties).length} 个字段</span></p>
      <h4>数据规则 · dataSchema</h4>
      <pre className="schema-json schema-data-json" tabIndex={0} aria-label={`${label}数据规则 JSON`}>{json.data}</pre>
      <h4>组件类型子集 · componentRefs</h4>
      <div className="component-contracts schema-components"><div>{definition.componentRefs.map((name) => <code key={name}>{name}</code>)}</div></div>
      <details className="schema-ui" open={uiOpen} onToggle={(event) => {
        if (event.target === event.currentTarget) onUIOpenChange(event.currentTarget.open);
      }}>
        <summary>UI 组件结构：实例、布局与绑定</summary>
        <p className="subtle">只显示组件声明；绑定路径不是当前字段值，不包含初始化草稿。</p>
        <pre className="schema-json schema-ui-json" tabIndex={0} aria-label={`${label}UI 组件结构 JSON`}>{json.components}</pre>
      </details>
    </>
  );
}

export function SchemaInspector({ activeDefinition, pending, phase, view, onViewChange, pendingUIOpen, onPendingUIOpenChange }: SchemaInspectorProps) {
  const empty = phase === "generating"
    ? { status: "生成中", description: "正在生成新的候选。完整结束并通过本地校验前，这里不展示部分结果；当前定义保持不变。" }
    : phase === "cancelled"
      ? { status: "已停止 · 无候选", description: "本轮已停止，未完成的候选已丢弃；当前定义保持不变。" }
      : phase === "error"
        ? { status: "本轮未产生候选", description: "本轮未产生可启用的候选。请查看上方错误说明；当前定义保持不变。" }
        : { status: "无待确认候选", description: "在上方需求对话中描述或修改规则。只有完整校验通过、仍待确认的定义才会显示在这里。" };

  return (
    <details className="schema-inspector" open={view.open} onToggle={(event) => {
      if (event.target === event.currentTarget) onViewChange("open", event.currentTarget.open);
    }}>
      <summary><strong>Schema 实时查看</strong><span className="schema-state" role="status">当前定义已启用 · {pending ? "有待确认候选 · 未启用" : empty.status}</span></summary>
      <div className="schema-inspector-body">
        <p className="schema-explanation">需求改变候选定义，确认后才启用；记录对话只填数据，不改规则。这里跟随已校验状态更新，不会因键入或展开面板调用模型。</p>
        <p className="schema-explanation">数据 Schema 定义字段规则，组件子集选择已有类型，UI 结构描述如何组合。组件类型自身的 Schema 由组件包提供，目前不会动态生成。</p>
        <div className="schema-columns">
          <section className="schema-snapshot schema-active" aria-label="当前已启用定义">
            <h3>当前已启用</h3>
            <p className="schema-description">“使用 Schema”页的表单和记录校验正在使用的定义。</p>
            <DefinitionSchema definition={activeDefinition} label="当前已启用" uiOpen={view.activeUIOpen} onUIOpenChange={(open) => onViewChange("activeUIOpen", open)} />
          </section>
          <section className="schema-snapshot schema-pending" aria-label="待确认候选定义">
            <h3>待确认候选{pending && <span className="schema-pending-badge">未启用</span>}</h3>
            {pending ? (
              <>
                <p className="schema-description">先审阅，再用上方“确认并启用”替换当前定义。</p>
                <DefinitionSchema key={pending.candidateId} definition={pending.definition} label="待确认候选" uiOpen={pendingUIOpen} onUIOpenChange={(open) => onPendingUIOpenChange(pending.candidateId, open)} />
              </>
            ) : <p className="schema-empty">{empty.description}</p>}
          </section>
        </div>
        <p className="schema-editor-hint">这是只读视图。底部定义 JSON 的未载入编辑不会改变“当前已启用”。</p>
      </div>
    </details>
  );
}
