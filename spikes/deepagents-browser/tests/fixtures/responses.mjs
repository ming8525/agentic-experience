/** Synthetic wire fixtures only. No service credentials and no provider SDK shortcuts. */
export const SYNTHETIC_TOKEN = "synthetic-token-DO-NOT-USE-AS-A-CREDENTIAL";
export const TEST_BASE_URL = "https://fixture.invalid/arcgis/rest/ai";

export function completedResponse(output, overrides = {}) {
  return {
    object: "response", id: "resp_fixture", status: "completed",
    error: null, incomplete_details: null, output,
    ...overrides,
  };
}

export function textItem(text = "Done.", id = "msg_fixture") {
  return {
    type: "message", id, role: "assistant", status: "completed",
    content: [{ type: "output_text", text, annotations: [], logprobs: [] }],
  };
}

export function functionCallItem({ name = "read_file", args = { file_path: "/browser-proof.txt" }, callId = "call_read", itemId = "fc_read", ...overrides } = {}) {
  return { type: "function_call", id: itemId, call_id: callId, name, arguments: JSON.stringify(args), status: "completed", ...overrides };
}

export function reasoningItem(id = "rs_fixture") {
  return {
    type: "reasoning", id,
    summary: [{ type: "summary_text", text: "Synthetic replay metadata; never user-visible." }],
    encrypted_content: `fixture-only-encrypted-${id}`,
  };
}

/** Supply the graph's actual proofText; these responses still go through native fetch. */
export function makeProofResponses({ proofPath = "/browser-proof.txt", proofText = "Synthetic browser proof." } = {}) {
  return [
    completedResponse([
      reasoningItem("rs_write"),
      textItem("Writing the proof file.", "msg_write"),
      functionCallItem({ name: "write_file", args: { file_path: proofPath, content: proofText }, callId: "call_write", itemId: "fc_write" }),
    ], { id: "resp_write" }),
    completedResponse([
      reasoningItem("rs_read"),
      textItem("Reading the proof file.", "msg_read"),
      functionCallItem({ name: "read_file", args: { file_path: proofPath }, callId: "call_read", itemId: "fc_read" }),
    ], { id: "resp_read" }),
    completedResponse([textItem("The proof file was written and read back.", "msg_final")], { id: "resp_final" }),
  ];
}
