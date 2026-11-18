import type { AnswerExample } from "./transcript.js";

/** Host controls: a reference belongs to the composer, outside the answer's generated surface. */
export function ReferenceButton({ label, disabled, onClick }: { label: string; disabled: boolean; onClick(): void }) {
  return (
    <button type="button" className="chat-reference-button" aria-label={label} title={label} disabled={disabled} onClick={onClick}>
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <rect x="3" y="4" width="18" height="16" rx="3" />
        <path d="M9 4.5v15M17.5 12h-5m2.5-2.5L12.5 12l2.5 2.5" />
      </svg>
    </button>
  );
}

export function MessageReference({ label, message, notice, onRemove }: {
  label: string;
  message: Pick<AnswerExample, "question" | "answer">;
  notice?: string;
  onRemove(): void;
}) {
  return (
    <div role="group" aria-label={label} className="chat-reference">
      <div className="chat-reference-label">{label}</div>
      <div className="chat-reference-line">
        <div className="chat-reference-question">{message.question}</div>
        <button type="button" className="chat-reference-button" aria-label="Remove reference" title="Remove reference" onClick={onRemove}>
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m7 7 10 10M17 7 7 17" /></svg>
        </button>
      </div>
      {message.answer && <div className="chat-reference-excerpt">{message.answer}</div>}
      {notice && <div className="chat-reference-notice" role="status">{notice}</div>}
    </div>
  );
}
