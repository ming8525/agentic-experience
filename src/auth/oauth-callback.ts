import { callbackMessage } from "./oauth-message.js";

// No React, Host, token exchange, storage, arbitrary remote text, or console output.
const message = callbackMessage(window.location.search, window.location.hash);
window.history.replaceState(null, "", window.location.pathname);
const status = document.getElementById("oauth-status")!;
status.textContent = "The authorization callback has been handled. Return to the original window; if the sign-in did not complete, retry it there.";
if (message && window.opener) {
  try { window.opener.postMessage(message, window.location.origin); }
  catch { /* A closed or separated opener cannot receive this result. */ }
}
