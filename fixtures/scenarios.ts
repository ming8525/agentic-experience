import type { SpecA2UIMessage } from "@agentic-ui-experience/ui-core";
import type { ScenarioDefinition } from "../src/definition.js";

const surfaceId = "record-form";
const path = (value: string) => ({ path: value });

const equipment: ScenarioDefinition = {
  id: "equipment-check", version: "1",
  dataSchema: {
    type: "object",
    properties: {
      deviceName: { type: "string", minLength: 1 },
      result: { type: "string", enum: ["正常", "异常"] },
      note: { type: "string" },
    },
    required: ["deviceName", "result"], additionalProperties: false,
  },
  componentRefs: ["Column", "Text", "TextField", "ChoicePicker", "Button"],
  uiMessages: [
    { version: "v0.9.1", createSurface: { surfaceId, catalogId: "workspace/equipment-check/1", sendDataModel: true } },
    { version: "v0.9.1", updateComponents: { surfaceId, components: [
      { id: "root", component: "Column", children: ["heading", "device", "result", "note", "submit", "saved-status"] },
      { id: "heading", component: "Text", text: "设备检查记录" },
      { id: "device", component: "TextField", label: "设备名称", variant: "shortText", value: path("/draft/deviceName") },
      { id: "result", component: "ChoicePicker", label: "检查结果", variant: "mutuallyExclusive", displayStyle: "chips", options: [{ label: "正常", value: "正常" }, { label: "异常", value: "异常" }], value: path("/draft/result") },
      { id: "note", component: "TextField", label: "异常说明（可选）", variant: "longText", value: path("/draft/note") },
      { id: "submit", component: "Button", child: "submit-label", action: { event: { name: "record.create", context: { submissionId: path("/view/submissionId"), field_deviceName: path("/draft/deviceName"), field_result: path("/draft/result/0"), field_note: path("/draft/note") } } } },
      { id: "submit-label", component: "Text", text: "保存记录" },
      { id: "saved-status", component: "Text", text: path("/view/status") },
    ] } },
    { version: "v0.9.1", updateDataModel: { surfaceId, path: "/draft", value: { deviceName: "", result: [], note: "" } } },
  ] as SpecA2UIMessage[],
};

const interview: ScenarioDefinition = {
  id: "interview-notes", version: "1",
  dataSchema: {
    type: "object",
    properties: {
      participant: { type: "string", minLength: 1 },
      topic: { type: "string", minLength: 1 },
      summary: { type: "string", minLength: 1 },
    },
    required: ["participant", "topic", "summary"], additionalProperties: false,
  },
  componentRefs: ["Column", "Text", "TextField", "Divider", "Button"],
  uiMessages: [
    { version: "v0.9.1", createSurface: { surfaceId, catalogId: "workspace/interview-notes/1", sendDataModel: true } },
    { version: "v0.9.1", updateComponents: { surfaceId, components: [
      { id: "root", component: "Column", children: ["heading", "participant", "topic", "separator", "summary", "submit", "saved-status"] },
      { id: "heading", component: "Text", text: "访谈记录" },
      { id: "participant", component: "TextField", label: "受访者", variant: "shortText", value: path("/draft/participant") },
      { id: "topic", component: "TextField", label: "访谈主题", variant: "shortText", value: path("/draft/topic") },
      { id: "separator", component: "Divider" },
      { id: "summary", component: "TextField", label: "访谈摘要", variant: "longText", value: path("/draft/summary") },
      { id: "submit", component: "Button", child: "submit-label", action: { event: { name: "record.create", context: { submissionId: path("/view/submissionId"), field_participant: path("/draft/participant"), field_topic: path("/draft/topic"), field_summary: path("/draft/summary") } } } },
      { id: "submit-label", component: "Text", text: "保存记录" },
      { id: "saved-status", component: "Text", text: path("/view/status") },
    ] } },
    { version: "v0.9.1", updateDataModel: { surfaceId, path: "/draft", value: { participant: "", topic: "", summary: "" } } },
  ] as SpecA2UIMessage[],
};

// These are development fixtures, not a scenario registry used by the Host or renderer.
export const fixtures = [
  { label: "设备检查", description: "枚举选择 · 可选说明", definition: equipment },
  { label: "访谈记录", description: "三个必填文本字段", definition: interview },
];
