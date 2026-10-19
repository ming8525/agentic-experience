import { normalizeUIResponse, type SpecA2UIMessage } from "@agentic-ui-experience/ui-core";
import { Catalog, basicCatalog } from "@agentic-ui-experience/ui-react";
import { createCatalogComponentValidator } from "@agentic-ui-experience/ui-runtime";
import { validateDataSchema, type DataSchema } from "./data-schema.js";

export interface ScenarioDefinition {
  id: string;
  version: string;
  dataSchema: DataSchema;
  componentRefs: string[];
  uiMessages: SpecA2UIMessage[];
}

export interface FieldBinding { label: string; choice: boolean; path: string; }
export const SUPPORTED_COMPONENTS = Object.freeze(["Column", "Row", "Text", "TextField", "ChoicePicker", "Button", "Divider"] as const);
const supported = new Set<string>(SUPPORTED_COMPONENTS);
const identifier = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const forbiddenKeys = new Set(["__proto__", "constructor", "prototype"]);

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new Error("需要普通 JSON 对象。");
  return value as Record<string, unknown>;
}

function onlyKeys(value: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(value).some((key) => !allowed.includes(key))) throw new Error("定义含有未开放的属性。");
}

function copyJSON(value: unknown, depth = 0): unknown {
  if (depth > 16) throw new Error("定义嵌套过深。");
  if (value === null || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) return value;
  if (typeof value === "string" && value.length <= 8000) return value;
  if (Array.isArray(value) && value.length <= 80) return value.map((item) => copyJSON(item, depth + 1));
  const source = object(value);
  const keys = Reflect.ownKeys(source);
  if (keys.length > 64) throw new Error("定义属性过多。");
  return Object.fromEntries(keys.map((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(source, key);
    if (typeof key !== "string" || forbiddenKeys.has(key) || !descriptor?.enumerable || !("value" in descriptor)) throw new Error("定义必须是纯 JSON 数据。");
    return [key, copyJSON(descriptor.value, depth + 1)];
  }));
}

function freeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

export function catalogIdFor(id: string, version: string) {
  return `workspace/${id}/${version}`;
}

function bindingPath(value: unknown): string {
  const binding = object(value);
  if (Object.keys(binding).length !== 1 || typeof binding.path !== "string") throw new Error("需要明确的路径绑定，当前不开放 UI 函数。");
  return binding.path;
}

export function validateDraft(draft: unknown, fields: Record<string, FieldBinding>, schema: DataSchema) {
  const values = object(draft);
  if (Object.keys(values).length !== Object.keys(fields).length) throw new Error("草稿字段与定义不一致。");
  for (const [name, field] of Object.entries(fields)) {
    const value = values[name];
    if (!Object.hasOwn(values, name)) throw new Error("缺少草稿字段。");
    if (field.choice) {
      if (!Array.isArray(value) || value.length > 1 || value.some((item) => typeof item !== "string" || !schema.properties[name].enum?.includes(item))) throw new Error("单选草稿必须是零个或一个已定义选项。");
    } else if (typeof value !== "string" || value.length > 8000) {
      throw new Error("文本草稿必须是有限长度的字符串。");
    }
  }
}

export function compileDefinition(input: unknown) {
  const raw = object(copyJSON(input));
  if (new TextEncoder().encode(JSON.stringify(raw)).length > 64 * 1024) throw new Error("定义不能超过 64 KB。");
  onlyKeys(raw, ["id", "version", "dataSchema", "componentRefs", "uiMessages"]);
  if (typeof raw.id !== "string" || !identifier.test(raw.id) || typeof raw.version !== "string" || !identifier.test(raw.version)) throw new Error("定义 id/version 必须是短标识符。");
  const dataSchema = validateDataSchema(raw.dataSchema);
  if (!Array.isArray(raw.componentRefs) || !raw.componentRefs.length || raw.componentRefs.length > supported.size
    || new Set(raw.componentRefs).size !== raw.componentRefs.length) throw new Error("组件子集必须是非空、不重复的名称列表。");
  const componentRefs: string[] = raw.componentRefs.map((name: unknown) => {
    if (typeof name !== "string" || !basicCatalog.components.has(name)) throw new Error("组件不在平台 Catalog 中。");
    if (!supported.has(name)) throw new Error(`当前表单 demo 尚未开放组件 ${name}。`);
    return name;
  });
  const catalog = new Catalog(catalogIdFor(raw.id, raw.version), componentRefs.map((name) => basicCatalog.components.get(name)!), [], basicCatalog.themeSchema);
  if (!Array.isArray(raw.uiMessages)) throw new Error("uiMessages 必须是公开 UI 消息数组。");
  const uiMessages = normalizeUIResponse(raw.uiMessages, {
    mode: "strict", validateComponent: createCatalogComponentValidator(catalog),
  }).uiMessages;
  if (uiMessages.length !== 3 || !("createSurface" in uiMessages[0]) || !("updateComponents" in uiMessages[1]) || !("updateDataModel" in uiMessages[2])) throw new Error("定义需要依次提供创建表面、组件和初始草稿三条消息。");
  const surface = uiMessages[0].createSurface;
  const update = uiMessages[1].updateComponents;
  const initial = uiMessages[2].updateDataModel;
  onlyKeys(surface as unknown as Record<string, unknown>, ["surfaceId", "catalogId", "sendDataModel"]);
  if (!identifier.test(surface.surfaceId) || surface.catalogId !== catalog.id || !("sendDataModel" in surface) || surface.sendDataModel !== true
    || update.surfaceId !== surface.surfaceId || initial.surfaceId !== surface.surfaceId) throw new Error("表面身份、版本化 Catalog 或草稿读回设置不一致。");
  if (initial.path !== "/draft") throw new Error("定义只能初始化 /draft，不能写入 Host 的 /view 投影。");
  if (!update.components.length || update.components.length > 48) throw new Error("组件数量超出 demo 范围。");

  const components = update.components as unknown as Record<string, unknown>[];
  const byId = new Map<string, Record<string, unknown>>();
  const children = new Map<string, string[]>();
  const fields: Record<string, FieldBinding> = {};
  const submitters: Record<string, unknown>[] = [];
  let title = raw.id;
  for (const component of components) {
    const { id, component: name } = component;
    if (typeof id !== "string" || !identifier.test(id) || byId.has(id) || typeof name !== "string" || !componentRefs.includes(name)) throw new Error("组件 ID 重复、无效或不在当前子集中。");
    byId.set(id, component);
    let refs: string[] = [];
    const common = ["id", "component"];
    switch (name) {
      case "Column": case "Row":
        onlyKeys(component, [...common, "children", "align", "justify"]);
        if (!Array.isArray(component.children) || !component.children.length || component.children.some((child) => typeof child !== "string")) throw new Error("布局只能引用非空的组件 ID 列表。");
        refs = component.children as string[];
        break;
      case "Text":
        onlyKeys(component, [...common, "text", "variant"]);
        if (typeof component.text !== "string" && bindingPath(component.text) !== "/view/status") throw new Error("文本只能读取已开放的 Host 状态投影。");
        if (id === "heading" && typeof component.text === "string") title = component.text;
        break;
      case "TextField": case "ChoicePicker": {
        onlyKeys(component, [...common, "label", "value", "variant", ...(name === "ChoicePicker" ? ["options", "displayStyle"] : [])]);
        if (typeof component.label !== "string") throw new Error("输入标签必须是明确的文本。");
        const path = bindingPath(component.value);
        const fieldName = /^\/draft\/([A-Za-z][A-Za-z0-9_]{0,39})$/.exec(path)?.[1];
        if (!fieldName || !Object.hasOwn(dataSchema.properties, fieldName) || Object.hasOwn(fields, fieldName)) throw new Error("输入只能独占绑定一个已定义的 /draft 字段，不能写入 /view。");
        const choice = name === "ChoicePicker";
        if (choice) {
          const choices = dataSchema.properties[fieldName].enum;
          const options = component.options as { label: unknown; value: unknown }[];
          if (component.variant !== "mutuallyExclusive" || !choices || !Array.isArray(options)
            || options.length !== choices.length || new Set(options.map((option) => option.value)).size !== choices.length
            || options.some((option) => typeof option.label !== "string" || typeof option.value !== "string" || !choices.includes(option.value))) throw new Error("单选控件必须准确对应字段的字符串 enum。");
        } else if (component.variant !== "shortText" && component.variant !== "longText") {
          throw new Error("当前只开放 shortText 和 longText 文本输入。");
        }
        fields[fieldName] = { label: component.label, choice, path: choice ? `${path}/0` : path };
        break;
      }
      case "Button":
        onlyKeys(component, [...common, "child", "action", "variant"]);
        if (typeof component.child !== "string") throw new Error("按钮需要引用一个文本子组件。");
        refs = [component.child];
        submitters.push(component);
        break;
      case "Divider":
        onlyKeys(component, [...common, "axis"]);
        break;
    }
    children.set(id, refs);
  }
  if (Object.keys(fields).length !== Object.keys(dataSchema.properties).length) throw new Error("每个业务字段都需要一个输入绑定。");
  if (submitters.length !== 1) throw new Error("定义必须包含一个显式保存按钮。");
  const submitter = submitters[0];
  const action = object(submitter.action);
  onlyKeys(action, ["event"]);
  const event = object(action.event);
  onlyKeys(event, ["name", "context"]);
  if (event.name !== "record.create") throw new Error("唯一开放的操作是 record.create。");
  const context = object(event.context);
  const expectedKeys = ["submissionId", ...Object.keys(fields).map((name) => `field_${name}`)];
  onlyKeys(context, expectedKeys);
  if (Object.keys(context).length !== expectedKeys.length || bindingPath(context.submissionId) !== "/view/submissionId") throw new Error("提交需要 Host 发放的提交标识和完整字段绑定。");
  for (const [name, field] of Object.entries(fields)) {
    if (bindingPath(context[`field_${name}`]) !== field.path) throw new Error("提交字段必须读取对应草稿路径。");
  }
  if (byId.get(submitter.child as string)?.component !== "Text") throw new Error("保存按钮的子组件必须是 Text。");
  if (!["Column", "Row"].includes(String(byId.get("root")?.component))) throw new Error("需要 ID 为 root 的根布局。");
  const visited = new Set<string>();
  function visit(id: string) {
    if (!byId.has(id) || visited.has(id)) throw new Error("组件引用缺失、重复或形成循环。");
    visited.add(id);
    children.get(id)!.forEach(visit);
  }
  visit("root");
  if (visited.size !== components.length) throw new Error("定义含有不可达组件。");
  validateDraft(initial.value, fields, dataSchema);
  const definition = freeze<ScenarioDefinition>({ id: raw.id, version: raw.version, dataSchema, componentRefs, uiMessages });
  return { definition, catalog, surfaceId: surface.surfaceId, submitterId: submitter.id as string, fields: freeze(fields), title, initialDraft: freeze(object(initial.value)) };
}
