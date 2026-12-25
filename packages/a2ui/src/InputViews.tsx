/**
 * The browser half of `inputs.ts`: a Choice as a dropdown, the option choosing
 * none first, writing the chosen row's ref where the app keeps it; a Draw as a
 * button per tool, one to clear, what is drawn, as the app words it, and, where
 * the app keeps one, a number for how far from it, writing it there; a
 * TextBox as a search box writing what is typed where the app keeps it, Enter
 * pressing Run, the values the app suggests offered under it as typing pauses,
 * one picked pressing Run too; Run as a button, its label or the icon named, the label then its tooltip. Each draws nothing where the app has not given it what it does.
 */

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createComponentImplementation, type ReactCatalogComponent } from "@a2ui/react";

import type { IconSet } from "./icon-button.js";
import { choiceApi, DRAW_TOOLS, drawApi, pressInput, runApi, textBoxApi } from "./inputs.js";
import { columnFormat } from "./field-text.js";
import { cellText } from "./table.js";

export const choice = createComponentImplementation(choiceApi, ({ props }) => {
  const id = useId();
  // Kept nowhere until the app says where, with none chosen: an answer drawn once has nothing to keep it in.
  if (typeof props.value !== "string") return null;
  const options = Array.isArray(props.options) ? props.options as Record<string, unknown>[] : [];
  const locale = typeof navigator === "undefined" ? undefined : navigator.language;
  return (
    <div className="a2ui-choice">
      {props.label ? <label htmlFor={id}>{props.label}</label> : null}
      <select id={id} value={props.value} onChange={(event) => props.setValue?.(event.target.value)}>
        <option value="">{props.none}</option>
        {options.map((option, index) => (
          <option key={index} value={String(option["ref"] ?? "")}>
            {cellText(option[props.key], {}, locale, columnFormat(props.formats, props.key))}
            {props.detail !== undefined ? ` (${cellText(option[props.detail], {}, locale, columnFormat(props.formats, props.detail))})` : ""}
          </option>
        ))}
      </select>
    </div>
  );
});

/** Each tool's glyph, drawn as the shape it makes. */
const TOOL_GLYPHS: Record<(typeof DRAW_TOOLS)[number], ReactNode> = {
  rectangle: <rect x="3" y="5" width="14" height="10" />,
  polygon: <path d="M4 15 L3 7 L10 3 L17 8 L14 16 Z" />,
  circle: <circle cx="10" cy="10" r="7" />,
  point: <circle cx="10" cy="10" r="2.5" fill="currentColor" />,
};

export const draw = createComponentImplementation(drawApi, ({ props, context }) => {
  const id = useId();
  if (!props.draw || typeof props.drawn !== "string") return null;
  const tools = props.tools ?? ["rectangle", "polygon"];
  return (
    <div className="a2ui-draw" role="group" aria-labelledby={props.label ? id : undefined}>
      {props.label ? <span id={id} className="a2ui-draw-label">{props.label}</span> : null}
      <div className="a2ui-draw-tools">
        {tools.map((tool) => (
          <button key={tool} type="button" aria-label={`Draw a ${tool}`} title={`Draw a ${tool}`} onClick={() => void pressInput(context, "draw", { tool })}>
            <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">{TOOL_GLYPHS[tool]}</svg>
          </button>
        ))}
        {props.drawn ? <button type="button" className="a2ui-draw-clear" onClick={() => void pressInput(context, "draw", { tool: "" })}>Clear</button> : null}
      </div>
      <span className="a2ui-draw-drawn" aria-live="polite">{props.drawn || props.none}</span>
      {typeof props.distance === "string" && props.units ? <DrawDistance distance={props.distance} units={props.units} set={props.setDistance} /> : null}
    </div>
  );
});

/** How far from the shape drawn its queries ask, as a number the user may change; its own while typed, so the caret stays put. */
function DrawDistance(props: { readonly distance: string; readonly units: string; readonly set: ((value: string) => void) | undefined }) {
  const id = useId();
  const [text, setText] = useState(props.distance);
  return (
    <div className="a2ui-draw-distance">
      <label htmlFor={id}>Within</label>
      <input id={id} type="number" min="0" step="any" inputMode="decimal" value={text}
        onChange={(event) => { setText(event.target.value); props.set?.(event.target.value); }} />
      <span>{props.units} of it</span>
    </div>
  );
}

/** How long typing pauses before the app is asked for values to suggest. */
const SUGGEST_AFTER_MS = 250;

export const textBox = createComponentImplementation(textBoxApi, ({ props, context }) => {
  const id = useId();
  const listId = useId();
  // Its own while typed, so the caret stays put, and written through to where the app keeps it.
  const [text, setText] = useState(typeof props.value === "string" ? props.value : "");
  const waiting = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(waiting.current), []);
  if (typeof props.value !== "string") return null;
  const suggestions = Array.isArray(props.suggestions) ? props.suggestions.filter((value): value is string => typeof value === "string") : [];
  return (
    <div className="a2ui-text-box">
      {props.label ? <label htmlFor={id}>{props.label}</label> : null}
      <input
        id={id}
        type="search"
        value={text}
        placeholder={props.none}
        maxLength={200}
        list={props.suggest ? listId : undefined}
        autoComplete="off"
        onChange={(event) => {
          setText(event.target.value);
          props.setValue?.(event.target.value);
          clearTimeout(waiting.current);
          // A value picked from the suggestions is sent as Enter would; what is typed asks for them once typing pauses.
          const native = event.nativeEvent;
          if (!(native instanceof InputEvent) || native.inputType === "insertReplacementText") {
            if (props.run && suggestions.includes(event.target.value)) { void pressInput(context, "run"); return; }
          }
          if (props.suggest) waiting.current = setTimeout(() => void pressInput(context, "suggest"), SUGGEST_AFTER_MS);
        }}
        onKeyDown={(event) => { if (event.key === "Enter" && props.run) { clearTimeout(waiting.current); void pressInput(context, "run"); } }}
      />
      {props.suggest ? <datalist id={listId}>{suggestions.map((value) => <option key={value} value={value} />)}</datalist> : null}
    </div>
  );
});

export function run(icons: IconSet): ReactCatalogComponent {
  return createComponentImplementation(runApi(icons), ({ props, context }) => {
    if (!props.run) return null;
    const icon = props.icon === undefined ? undefined : icons[props.icon];
    const press = () => void pressInput(context, "run");
    return icon
      ? (
        <button type="button" className="a2ui-run" data-icon={props.icon} title={props.label} aria-label={props.label} onClick={press}>
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d={icon.path} /></svg>
        </button>
      )
      : <button type="button" className="a2ui-run" onClick={press}>{props.label}</button>;
  }) as ReactCatalogComponent;
}
