import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ConnectionSettings } from "./agent/dialogue-safety.js";
import { MODEL_PROFILES } from "./connection-config.js";
import { authErrorMessage, createPKCESession } from "./auth/pkce-session.js";

export function useModelConnection(onChange: (notice: string) => void) {
  const currentChange = useRef(onChange);
  currentChange.current = onChange;
  const [controller] = useState(() => createPKCESession((notice) => currentChange.current(notice)));
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  useEffect(() => () => controller.dispose(), [controller]);
  return { ...controller, ...state, ready: state.phase === "connected", read: controller.readConnection };
}

export interface DialogueConnectionProps {
  connectionReady: boolean;
  readConnection: () => ConnectionSettings | null;
  getContextRevision: () => number;
}

export function ModelConnection({ connection }: { connection: ReturnType<typeof useModelConnection> }) {
  const [open, setOpen] = useState(true);
  const busy = connection.phase === "authorizing" || connection.phase === "exchanging";
  const profile = MODEL_PROFILES.find((entry) => entry.model === connection.model)!;
  const status = connection.ready ? "已授权 · 两种对话共用"
    : connection.phase === "authorizing" ? "等待弹窗授权"
      : connection.phase === "exchanging" ? "正在交换授权"
        : connection.phase === "expired" ? "凭据已过期 · 请重新登录" : "未连接 · 手工表单可用";
  const error = authErrorMessage(connection.error);
  return (
    <details className="model-connection" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary aria-label="模型连接"><span>模型连接</span><span className="connection-status">{status}</span></summary>
      <div className="connection-body">
        <div className="connection-fields">
          <label htmlFor="portal-url">Portal URL
            <input id="portal-url" type="text" inputMode="url" value={connection.portalInput} maxLength={2048} autoComplete="off" autoCapitalize="none" spellCheck={false} aria-invalid={!connection.portal} aria-describedby="connection-hint" onChange={(event) => connection.changePortal(event.target.value)} />
          </label>
          <label htmlFor="model-profile">模型
            <select id="model-profile" value={connection.model} onChange={(event) => connection.changeModel(event.target.value)}>
              {MODEL_PROFILES.map((entry) => <option key={entry.model} value={entry.model}>{entry.label}</option>)}
            </select>
          </label>
        </div>
        <p className="connection-hint">目标服务：<code>{new URL(profile.baseURL).host}</code> · <code>{profile.model}</code> · Responses API</p>
        <div className="dialogue-actions connection-actions">
          <button type="button" className="primary-button" disabled={busy || !connection.portal} onClick={connection.login}>{connection.ready ? "重新登录 ArcGIS" : "登录 ArcGIS"}</button>
          {busy && <button type="button" className="secondary-button" onClick={connection.cancel}>取消登录</button>}
          {connection.ready && <button type="button" className="secondary-button" onClick={connection.disconnect}>断开连接</button>}
          <span className="subtle" role="status" aria-live="polite">{status}</span>
        </div>
        {error && <p className="dialogue-error connection-error" role="alert">{error}</p>}
        <p className="connection-hint" id="connection-hint">授权仅在当前工作区内存中，两页共用，刷新即清除，不保存或刷新 token。更改 Portal 会清除授权；更改模型会取消未完成登录，但保留同 Portal 的有效授权。连接变化清除两种对话和候选，不影响当前表单、草稿和记录。断开仅结束本应用连接，不退出 Portal 网页会话。</p>
        <p className="connection-hint">内置 HTTPS 地址是拟采用配置，真实部署、模型权限与 Responses 能力尚待验证。登录需在目标 Portal 注册本页面的确切回调地址，并支持 PKCE 和浏览器 token 交换 CORS；已有 ArcGIS 网页登录不等于本应用已授权。仅点击登录或主动发送对话才发起相应请求。</p>
      </div>
    </details>
  );
}
