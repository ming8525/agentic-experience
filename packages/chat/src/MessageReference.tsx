import type { AnswerQuote } from "./transcript.js";

/** Host controls: a reference belongs to the composer, outside the answer's generated surface. */
export function ReferenceButton({ to, disabled, onClick }: { to: "builder" | "reply"; disabled: boolean; onClick(): void }) {
  const label = to === "reply" ? "Quote this answer" : "Reference in Builder";
  return (
    <button type="button" className="chat-reference-button" data-reference={to} aria-label={label} title={to === "reply" ? label : undefined} disabled={disabled} onClick={onClick}>
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        {to === "reply" ? <path fill="currentColor" stroke="none" d="M4 6h7v7l-4 5H4l3-5H4zm10 0h7v7l-4 5h-3l3-5h-3z" /> : <>
          <path d="M5 3.5h14A2 2 0 0 1 21 5.5v9a2 2 0 0 1-2 2H9L3 21V5.5a2 2 0 0 1 2-2Z" />
          <path d="M12 6.5v7m-3.5-3.5h7" />
        </>}
      </svg>
      {to === "builder" && <span aria-hidden="true" className="chat-builder-action-label">{label}</span>}
    </button>
  );
}

export function MessageReference({ label, message, notice, onRemove }: {
  label: string;
  message: AnswerQuote;
  notice?: string;
  onRemove(): void;
}) {
  return (
    <div role="group" aria-label={label} className="chat-reference">
      <div className="chat-reference-header">
        <span className="chat-reference-label">{label}</span>
        <button type="button" className="chat-reference-button" aria-label="Remove reference" title="Remove reference" onClick={onRemove}>
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m7 7 10 10M17 7 7 17" /></svg>
        </button>
      </div>
      <div className="chat-reference-question">{message.question}</div>
      {message.answer && <div className="chat-reference-excerpt">{message.answer}</div>}
      {notice && <div className="chat-reference-notice" role="status">{notice}</div>}
    </div>
  );
}
