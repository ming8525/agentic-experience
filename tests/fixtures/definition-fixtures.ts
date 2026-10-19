import type { SpecA2UIMessage } from "@agentic-ui-experience/ui-core";
import { AIMessage } from "@langchain/core/messages";
import { catalogIdFor, type ScenarioDefinition } from "../../src/definition.js";
import type { DefinitionIdentity, DefinitionTurnInput } from "../../src/agent/definition-agent.js";

export const definitionIdentity: DefinitionIdentity = { id: "specimen-handoff", version: "r1" };
export function turnInput(identity: DefinitionIdentity = definitionIdentity): DefinitionTurnInput {
  return { identity: { ...identity }, messages: [{ role: "user", content: "Create a specimen handoff form with code, optional custodian and cold-chain storage selection." }] };
}

/** Test-authored, novel definition; no production fixture or template selection. */
export function specimenDefinition(identity: DefinitionIdentity = definitionIdentity): ScenarioDefinition {
  const surfaceId = "specimen-form";
  const path = (path: string) => ({ path });
  return {
    ...identity,
    dataSchema: {
      type: "object", additionalProperties: false,
      properties: {
        specimenCode: { type: "string", minLength: 1 },
        custodian: { type: "string" },
        storageMode: { type: "string", enum: ["ambient", "chilled", "deep-frozen"] },
      },
      required: ["specimenCode", "storageMode"],
    },
    componentRefs: ["Column", "Row", "Text", "TextField", "ChoicePicker", "Divider", "Button"],
    uiMessages: [
      { version: "v0.9.1", createSurface: { surfaceId, catalogId: catalogIdFor(identity.id, identity.version), sendDataModel: true } },
      { version: "v0.9.1", updateComponents: { surfaceId, components: [
        { id: "root", component: "Column", children: ["heading", "identity-row", "rule", "storage", "save", "status"] },
        { id: "heading", component: "Text", text: "Specimen handoff", variant: "h2" },
        { id: "identity-row", component: "Row", children: ["code", "custodian"] },
        { id: "code", component: "TextField", label: "Specimen code", variant: "shortText", value: path("/draft/specimenCode") },
        { id: "custodian", component: "TextField", label: "Custodian (optional)", variant: "longText", value: path("/draft/custodian") },
        { id: "rule", component: "Divider", axis: "horizontal" },
        { id: "storage", component: "ChoicePicker", label: "Storage mode", variant: "mutuallyExclusive", displayStyle: "chips", options: [
          { label: "Ambient", value: "ambient" }, { label: "Chilled", value: "chilled" }, { label: "Deep frozen", value: "deep-frozen" },
        ], value: path("/draft/storageMode") },
        { id: "save", component: "Button", child: "save-label", variant: "primary", action: { event: { name: "record.create", context: {
          submissionId: path("/view/submissionId"), field_specimenCode: path("/draft/specimenCode"), field_custodian: path("/draft/custodian"), field_storageMode: path("/draft/storageMode/0"),
        } } } },
        { id: "save-label", component: "Text", text: "Save specimen", variant: "caption" },
        { id: "status", component: "Text", text: path("/view/status"), variant: "body" },
      ] } },
      { version: "v0.9.1", updateDataModel: { surfaceId, path: "/draft", value: { specimenCode: "", custodian: "", storageMode: [] } } },
    ] as SpecA2UIMessage[],
  };
}

export function proposalMessage(definition: unknown = specimenDefinition(), id = "proposal-1", name = "propose_definition") {
  return new AIMessage({ content: "", tool_calls: [{ id, name, type: "tool_call", args: definition as Record<string, unknown> }] });
}

export const syntheticToken = "definition-fixture-only-token-NOT-A-CREDENTIAL";
export const fixtureBaseURL = "https://definition-fixture.invalid/arcgis/rest/ai";
export function wireText(text = "Ready for your review.", id = "message-final") {
  return { type: "message", id, status: "completed", role: "assistant", content: [{ type: "output_text", text, annotations: [], logprobs: [] }] };
}
export function wireProposal(definition: unknown, callId = "call-propose") {
  return { type: "function_call", id: `fc-${callId}`, call_id: callId, name: "propose_definition", arguments: JSON.stringify(definition), status: "completed" };
}
export function wireResponse(output: unknown[]) {
  return { object: "response", id: "response-fixture", status: "completed", error: null, incomplete_details: null, output };
}
export function wireReasoning(id = "reasoning-fixture") {
  return { type: "reasoning", id, encrypted_content: `fixture-encrypted-${id}`, summary: [{ type: "summary_text", text: "Synthetic reasoning only." }] };
}
