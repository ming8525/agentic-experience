import { callbackMessage } from "./oauth-message.js";

// No React, Host, token exchange, storage, arbitrary remote text, or console output.
const message = callbackMessage(window.location.search, window.location.hash);
window.history.replaceState(null, "", window.location.pathname);
const status = document.getElementById("oauth-status")!;
status.textContent = "授权返回已处理。请返回原窗口；如登录未完成，请在原窗口重试。";
if (message && window.opener) {
  try { window.opener.postMessage(message, window.location.origin); }
  catch { /* A closed or separated opener cannot receive this result. */ }
}
