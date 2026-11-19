import { useEffect, useState, type ReactNode, type RefObject } from "react";

/** Copy the rendered answer (including folded rows), leaving its controls behind. */
function answerText(node: Node): string {
  const omit = 'button, [role="button"], [hidden], [aria-hidden="true"], script, style';
  if (node.nodeType === Node.TEXT_NODE) return node.textContent?.trim() ?? "";
  if (!(node instanceof Element) || node.matches(omit)) return "";
  if (node instanceof HTMLElement && !node.querySelector(omit)) return node.innerText.trim();
  return Array.from(node.childNodes, answerText).filter(Boolean).join("\n");
}

export function AnswerToolbar({ content, children }: { content: RefObject<HTMLElement | null>; children: ReactNode }) {
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 2500);
    return () => clearTimeout(timer);
  }, [notice]);

  async function copy() {
    const text = content.current && answerText(content.current);
    let message = "No text to copy";
    if (text) {
      try {
        await navigator.clipboard.writeText(text);
        message = "Copied";
      } catch {
        message = "Couldn't copy";
      }
    }
    setNotice(message);
  }

  return (
    <div className="chat-answer-actions" role="group" aria-label="Answer actions">
      {children}
      <button type="button" className="chat-reference-button" aria-label="Copy answer" title="Copy answer" onClick={copy}>
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          {notice === "Copied" ? <path d="m5 12 4 4L19 6" /> : <>
            <rect x="8" y="8" width="12" height="13" rx="2" />
            <path d="M15 5V4a1 1 0 0 0-1-1H5a2 2 0 0 0-2 2v10a1 1 0 0 0 1 1h1" />
          </>}
        </svg>
      </button>
      <span className="chat-copy-status" role="status">{notice}</span>
    </div>
  );
}
