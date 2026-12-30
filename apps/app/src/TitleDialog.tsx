/** Naming a workspace, as it is first saved or renamed: a modal, so the page behind is inert and Esc cancels. */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { MAX_TITLE_CHARACTERS } from "@agentic-workspace/definition/app-definition.js";

export function TitleDialog({ heading, title, action, children, onClose, onNamed }: {
  readonly heading: string;
  readonly title: string;
  /** What the button that names it says. */
  readonly action: string;
  readonly children?: ReactNode;
  onClose(): void;
  /** Done once it settles with nothing; what it settles with is why it was not. */
  onNamed(title: string): Promise<string | undefined>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(title.slice(0, MAX_TITLE_CHARACTERS));
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState<string>();
  useEffect(() => {
    const back = document.activeElement;
    dialog.current?.showModal();
    field.current?.select();
    return () => { if (back instanceof HTMLElement) back.focus(); };
  }, []);
  async function submit() {
    if (working || !name.trim()) return;
    setWorking(true);
    const why = await onNamed(name.trim());
    setWorking(false);
    if (why === undefined) onClose();
    else setFailed(why);
  }
  return (
    <dialog ref={dialog} className="title-dialog a2ui-light" aria-labelledby="title-dialog-heading" onCancel={(event) => { event.preventDefault(); if (!working) onClose(); }}>
      <form onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <h2 id="title-dialog-heading">{heading}</h2>
        <label>Title <input ref={field} type="text" value={name} maxLength={MAX_TITLE_CHARACTERS} onChange={(event) => setName(event.target.value)} /></label>
        {children}
        {failed && <p className="dialogue-error" role="alert">{failed}</p>}
        <p className="title-dialog-actions">
          <button type="button" className="secondary-button" disabled={working} onClick={onClose}>Cancel</button>
          <button type="submit" className="primary-button" disabled={working || !name.trim()}>{action}</button>
        </p>
      </form>
    </dialog>
  );
}
