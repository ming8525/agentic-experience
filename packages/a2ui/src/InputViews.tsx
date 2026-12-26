/**
 * The browser half of `inputs.ts`: an AttributeInput as the app says it is set, a dropdown of the values offered, the
 * option for none first, each with how many hold it; a list of them to tick several; or a search box, Enter pressing
 * Run, the values the app suggests offered under it as typing pauses, one picked pressing Run too; each writing what is
 * set where the app keeps it, and, where the app asks as it is set, asking as a value is picked or a text is left. A Draw as a button per tool, one to clear, what is drawn, as the app words it, and, where
 * the app keeps one, a number for how far from it, writing it there; Run as a button, its label or the icon named, the
 * label then its tooltip. Each draws nothing where the app has not given it what it does.
 */

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createComponentImplementation, type ReactCatalogComponent } from "@a2ui/react";

import type { IconSet } from "./icon-button.js";
import { attributeInputApi, DRAW_TOOLS, drawApi, pressInput, runApi } from "./inputs.js";

/** A value the app offers to pick, as it puts it in: the value, its words, how many hold it. */
interface Offered {
  readonly value: string | number;
  readonly label: string;
  readonly count: number;
}

function offeredOf(options: unknown): Offered[] {
  return (Array.isArray(options) ? options : []).filter((option): option is Offered =>
    !!option && typeof option === "object" && typeof (option as Offered).label === "string" && ["string", "number"].includes(typeof (option as Offered).value));
}

/** How long typing pauses before the app is asked for values to suggest. */
const SUGGEST_AFTER_MS = 250;

export const attributeInput = createComponentImplementation(attributeInputApi, ({ props, context }) => {
  const id = useId();
  const listId = useId();
  // A text is its own while typed, so the caret stays put, and written through to where the app keeps it.
  const [text, setText] = useState(typeof props.value === "string" ? props.value : "");
  // What a text last asked, so leaving it unchanged asks nothing.
  const asked = useRef(text);
  const waiting = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(waiting.current), []);
  // Kept nowhere until the app says where: an answer drawn once has nothing to keep it in.
  if (!props.kind || props.value === undefined) return null;
  const locale = typeof navigator === "undefined" ? undefined : navigator.language;
  const counted = (option: Offered) => `${option.label} (${new Intl.NumberFormat(locale).format(option.count)})`;
  const label = props.label ? <label htmlFor={id}>{props.label}</label> : null;
  if (props.kind === "pick") {
    return (
      <div className="a2ui-attribute-input">
        {label}
        <select id={id} value={typeof props.value === "string" || typeof props.value === "number" ? String(props.value) : ""} onChange={(event) => {
          props.setValue?.(event.target.value);
          if (props.run) void pressInput(context, "run");
        }}>
          <option value="">{props.none}</option>
          {offeredOf(props.options).map((option) => <option key={String(option.value)} value={String(option.value)}>{counted(option)}</option>)}
        </select>
      </div>
    );
  }
  if (props.kind === "picks") {
    const picked = new Set(Array.isArray(props.value) ? props.value.map(String) : []);
    const options = offeredOf(props.options);
    return (
      <fieldset className="a2ui-attribute-input a2ui-attribute-picks">
        {props.label ? <legend>{props.label}</legend> : null}
        {options.length === 0 ? <span className="a2ui-attribute-none">{props.none}</span> : null}
        {options.map((option) => (
          <label key={String(option.value)}>
            <input type="checkbox" checked={picked.has(String(option.value))} onChange={(event) => {
              const next = new Set(picked);
              if (event.target.checked) next.add(String(option.value)); else next.delete(String(option.value));
              props.setValue?.(options.map((each) => String(each.value)).filter((value) => next.has(value)));
              if (props.run) void pressInput(context, "run");
            }} />
            {counted(option)}
          </label>
        ))}
      </fieldset>
    );
  }
  if (props.kind === "number" || props.kind === "count" || props.kind === "date") {
    return (
      <div className={`a2ui-attribute-input a2ui-attribute-${props.kind}`}>
        {label}
        <Typed id={id} kind={props.kind} value={typeof props.value === "string" ? props.value : ""} none={props.none} unit={props.unit}
          set={(value) => props.setValue?.(value)} ask={props.run ? () => void pressInput(context, "run") : undefined} atOnce={!!props.atOnce} />
      </div>
    );
  }
  if (props.kind === "numbers" || props.kind === "dates") {
    const range = Array.isArray(props.value) ? props.value.map((each) => (typeof each === "string" ? each : String(each ?? ""))) : ["", ""];
    const kind = props.kind === "numbers" ? "number" : "date";
    // Both bounds or neither: one alone asks nothing at once, as it compares nothing yet.
    const set = (at: number) => (value: string) => { range[at] = value; props.setValue?.([range[0] ?? "", range[1] ?? ""]); };
    const ready = () => (range[0] === "") === (range[1] === "");
    const ask = props.run ? () => { if (!props.atOnce || ready()) void pressInput(context, "run"); } : undefined;
    return (
      <fieldset className={`a2ui-attribute-input a2ui-attribute-range`}>
        {props.label ? <legend>{props.label}</legend> : null}
        <Typed kind={kind} value={range[0] ?? ""} none={props.none} name="From" set={set(0)} ask={ask} atOnce={!!props.atOnce} />
        <Typed kind={kind} value={range[1] ?? ""} none="" name="To" set={set(1)} ask={ask} atOnce={!!props.atOnce} />
      </fieldset>
    );
  }
  const ask = (typed: string) => {
    clearTimeout(waiting.current);
    asked.current = typed;
    void pressInput(context, "run");
  };
  const suggestions = Array.isArray(props.suggestions) ? props.suggestions.filter((value): value is string => typeof value === "string") : [];
  return (
    <div className="a2ui-attribute-input a2ui-text-box">
      {label}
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
            if (props.run && suggestions.includes(event.target.value)) { ask(event.target.value); return; }
          }
          if (props.suggest) waiting.current = setTimeout(() => void pressInput(context, "suggest"), SUGGEST_AFTER_MS);
        }}
        onKeyDown={(event) => { if (event.key === "Enter" && props.run) ask(text); }}
        onBlur={() => { if (props.atOnce && props.run && text !== asked.current) ask(text); }}
      />
      {props.suggest ? <datalist id={listId}>{suggestions.map((value) => <option key={value} value={value} />)}</datalist> : null}
    </div>
  );
});

/**
 * A number, a count of a unit or a day, its own while typed, so the caret stays put, written through to where the app
 * keeps it. Enter asks, and, where the app asks as it is set, so does leaving it changed, or a day picked.
 */
function Typed(props: {
  readonly id?: string; readonly kind: "number" | "count" | "date"; readonly value: string; readonly none: string | undefined; readonly name?: string;
  readonly unit?: string | undefined; readonly set: (value: string) => void; readonly ask: (() => void) | undefined; readonly atOnce: boolean;
}) {
  const own = useId();
  const [text, setText] = useState(props.value);
  const asked = useRef(props.value);
  const ask = (now = text) => { if (props.ask) { asked.current = now; props.ask(); } };
  return (
    <span className="a2ui-attribute-typed">
      {props.name ? <label htmlFor={props.id ?? own}>{props.name}</label> : null}
      <input
        id={props.id ?? own}
        type={props.kind === "date" ? "date" : "number"}
        inputMode={props.kind === "date" ? undefined : "decimal"}
        min={props.kind === "count" ? "1" : undefined}
        step={props.kind === "date" ? undefined : "any"}
        value={text}
        placeholder={props.none}
        onChange={(event) => {
          setText(event.target.value);
          props.set(event.target.value);
          if (props.kind === "date" && props.atOnce && event.target.value !== asked.current) ask(event.target.value);
        }}
        onKeyDown={(event) => { if (event.key === "Enter") ask(); }}
        onBlur={() => { if (props.atOnce && text !== asked.current) ask(); }}
      />
      {props.unit ? <span className="a2ui-attribute-unit">{props.unit}</span> : null}
    </span>
  );
}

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
      {typeof props.distance === "string" && props.units
        ? <DrawDistance distance={props.distance} units={props.units} set={props.setDistance} ask={props.run ? () => void pressInput(context, "run") : undefined} />
        : null}
    </div>
  );
});

/**
 * How far from the shape drawn its queries ask, as a number the user may change; its own while typed, so the caret stays
 * put. Where the app asks as it is set, leaving it or Enter asks.
 */
function DrawDistance(props: { readonly distance: string; readonly units: string; readonly set: ((value: string) => void) | undefined; readonly ask: (() => void) | undefined }) {
  const id = useId();
  const [text, setText] = useState(props.distance);
  // What it last asked with, so leaving it unchanged asks nothing.
  const asked = useRef(props.distance);
  const ask = () => { if (props.ask && text !== asked.current) { asked.current = text; props.ask(); } };
  return (
    <div className="a2ui-draw-distance">
      <label htmlFor={id}>Within</label>
      <input id={id} type="number" min="0" step="any" inputMode="decimal" value={text}
        onChange={(event) => { setText(event.target.value); props.set?.(event.target.value); }}
        onBlur={ask} onKeyDown={(event) => { if (event.key === "Enter") ask(); }} />
      <span>{props.units} of it</span>
    </div>
  );
}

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
