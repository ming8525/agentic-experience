import "./style.css";

const mode = document.querySelector<HTMLSelectElement>("#mode")!;
const configuration = document.querySelector<HTMLFieldSetElement>("#configuration")!;
const mockConfig = document.querySelector<HTMLFieldSetElement>("#mock-config")!;
const arcgisConfig = document.querySelector<HTMLFieldSetElement>("#arcgis-config")!;
const baseURL = document.querySelector<HTMLInputElement>("#base-url")!;
const model = document.querySelector<HTMLInputElement>("#model")!;
const token = document.querySelector<HTMLInputElement>("#token")!;
const button = document.querySelector<HTMLButtonElement>("#run")!;
const cancel = document.querySelector<HTMLButtonElement>("#cancel")!;
const failModel = document.querySelector<HTMLInputElement>("#fail-model")!;
const status = document.querySelector<HTMLParagraphElement>("#status")!;
const evidence = document.querySelector<HTMLPreElement>("#evidence")!;
const error = document.querySelector<HTMLPreElement>("#error")!;
const modeLabel = document.querySelector<HTMLElement>("#mode-label")!;
const modeDescription = document.querySelector<HTMLElement>("#mode-description")!;
const runtimeNote = document.querySelector<HTMLElement>("#runtime-note")!;

type SDK = typeof import("./agent");
let sdk: SDK | undefined;
let generation = 0;
let active: { id: number; controller: AbortController } | undefined;

function updateControls() {
  const arcgis = mode.value === "arcgis";
  configuration.disabled = !sdk || !!active;
  mockConfig.hidden = arcgis;
  mockConfig.disabled = arcgis || !!active;
  arcgisConfig.hidden = !arcgis;
  arcgisConfig.disabled = !arcgis || !!active;
  button.disabled = !sdk || !!active;
  cancel.disabled = !active;
  button.textContent = arcgis ? "运行 Responses 回合" : "运行 mock 回合";
  modeLabel.textContent = arcgis ? "ARCGIS RESPONSES" : "MOCK ONLY";
  modeDescription.textContent = arcgis
    ? "浏览器直连你配置的模型服务；点击运行前不会发出模型请求。"
    : "确定性内存模型，不是 ArcGIS 或真实 LLM。";
  runtimeNote.textContent = arcgis
    ? "仅调用配置的 /responses 接口；仅开放验证文件的 read_file / write_file。无业务后端、shell 或任意代码执行。"
    : "Mock 不发出模型网络请求；仅开放验证文件的 read_file / write_file。无 shell 或任意代码执行。";
}

function clearResult() {
  error.hidden = true;
  error.textContent = "";
  evidence.textContent = "尚未运行。通过实际工具结果和内存文件状态验证，不以模型的成功描述作为依据。";
  status.dataset.state = sdk ? "ready" : "loading";
  status.textContent = sdk
    ? (mode.value === "arcgis" ? "SDK 已加载。填写配置后运行；真实服务尚未验证。" : "SDK 已加载。准备运行 mock 验证。")
    : "正在加载 SDK…";
}

function cancelActive() {
  if (!active) return;
  active.controller.abort();
  generation += 1;
  active = undefined;
  clearResult();
  status.dataset.state = "cancelled";
  status.textContent = "运行已取消。不会接收旧回合结果；远端是否已执行无法由浏览器保证。";
  updateControls();
}

function configurationChanged() {
  if (active) cancelActive();
  generation += 1;
  clearResult();
  updateControls();
}

mode.addEventListener("change", () => {
  if (mode.value !== "arcgis") token.value = "";
  configurationChanged();
});
baseURL.addEventListener("input", () => {
  // A credential entered for one target must not silently follow a changed target.
  token.value = "";
  configurationChanged();
});
model.addEventListener("input", configurationChanged);
token.addEventListener("input", configurationChanged);
failModel.addEventListener("change", configurationChanged);
cancel.addEventListener("click", cancelActive);

button.addEventListener("click", async () => {
  if (!sdk || active) return;
  const api = sdk;
  const id = ++generation;
  const controller = new AbortController();
  const selectedMode = mode.value;
  const currentBaseURL = baseURL.value.trim();
  const currentModel = model.value.trim();
  const currentToken = token.value.trim();
  const redact = (text: string) => currentToken ? text.split(currentToken).join("[REDACTED]") : text;
  const shouldFail = failModel.checked;
  if (selectedMode === "arcgis" && (!currentBaseURL || !currentModel || !currentToken)) {
    clearResult();
    status.dataset.state = "error";
    status.textContent = "配置未完成，没有发送请求。";
    error.textContent = "请填写 API baseURL、实际 model ID 和短期 token。不要填写 Portal URL 或完整 /responses 地址。";
    error.hidden = false;
    return;
  }

  active = { id, controller };
  error.hidden = true;
  error.textContent = "";
  evidence.textContent = "等待模型、工具结果与内存文件状态…";
  status.dataset.state = "running";
  status.textContent = selectedMode === "arcgis" ? "正在执行 Responses → 工具 → Responses…" : "正在执行 mock → 工具 → mock…";
  updateControls();
  try {
    const spike = selectedMode === "arcgis"
      ? api.initializeSpike({ mode: "arcgis", baseURL: currentBaseURL, model: currentModel, getArcGISToken: () => currentToken })
      : api.initializeSpike({ mode: "mock", fail: shouldFail });
    const result = await spike.run({ signal: controller.signal });
    if (generation !== id || controller.signal.aborted) return;
    // Also redact an exact credential echo from an untrusted successful response.
    evidence.textContent = JSON.stringify(result, (_key, value: unknown) =>
      typeof value === "string" ? redact(value) : value, 2);
    status.dataset.state = "passed";
    status.textContent = `${selectedMode === "arcgis" ? "Responses" : "Mock"} 验证通过：实际写入、随后读回与内存文件状态匹配。`;
  } catch (cause) {
    if (generation !== id) return;
    evidence.textContent = "本次未产生通过验证的结果。";
    status.dataset.state = controller.signal.aborted ? "cancelled" : "error";
    status.textContent = controller.signal.aborted ? "运行已取消。" : "运行未通过；没有把失败或模型描述当成成功。";
    error.textContent = redact(api.formatRunError(cause));
    error.hidden = false;
  } finally {
    if (generation === id) {
      active = undefined;
      updateControls();
    }
  }
});

async function load() {
  try {
    // Loading does not construct an agent or send a request. Every click owns a fresh run.
    sdk = await import("./agent");
    clearResult();
    updateControls();
  } catch {
    status.dataset.state = "error";
    status.textContent = "SDK 加载失败，尚未发送模型请求。";
    error.textContent = "请检查依赖安装、构建结果和浏览器兼容配置。";
    error.hidden = false;
  }
}

updateControls();
void load();
