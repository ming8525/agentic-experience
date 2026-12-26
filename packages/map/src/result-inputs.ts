/**
 * What a surface's input is, as a query follows it (`query.inputs`): the operators a field takes, how its user sets a
 * value, its name, and what it ran with.
 */

import type { DistanceUnit, DrawnShape } from "./port.js";

/** How an input compares a field with the values its user sets: one of them, any of several, held in it, its start. */
export const INPUT_OPERATORS = ["is", "isAnyOf", "contains", "startsWith", "isAtLeast", "isAtMost", "isBetween", "isBefore", "isAfter", "isInTheLast"] as const;
export type InputOperator = (typeof INPUT_OPERATORS)[number];

/**
 * The operators a field takes as an input, by what it holds, named as Experience Builder's SQL clauses are: a string's
 * value picked or typed, a code picked by what it means, a number compared, a day compared or a span back from now.
 */
export const STRING_OPERATORS = ["is", "isAnyOf", "contains", "startsWith"] as const satisfies readonly InputOperator[];
export const CODE_OPERATORS = ["is", "isAnyOf"] as const satisfies readonly InputOperator[];
export const NUMBER_OPERATORS = ["is", "isAtLeast", "isAtMost", "isBetween"] as const satisfies readonly InputOperator[];
export const DATE_OPERATORS = ["isBefore", "isAfter", "isBetween", "isInTheLast"] as const satisfies readonly InputOperator[];

/** The spans `isInTheLast` counts back in, from the moment the query is asked. */
export const TIME_UNITS = ["days", "weeks", "months", "years"] as const;
export type TimeUnit = (typeof TIME_UNITS)[number];

/**
 * How a user sets an input's value, as its field and operator say: one picked of those offered, several, a text typed, a
 * number or two (from and to), a day or two, or how many of a unit back from now.
 */
export const INPUT_EDITORS = ["pick", "picks", "text", "number", "numbers", "date", "dates", "count"] as const;
export type InputEditor = (typeof INPUT_EDITORS)[number];

/** Whether an input's user picks values the Host offers: a place, or a string's or code's value. */
export function picksValues(input: ResultInput): boolean {
  return input.form === "place" || (input.form === "field" && (input.editor === "pick" || input.editor === "picks"));
}

/** A value of a field a user sets, as the field holds it: a string, a code or a number, a day as `YYYY-MM-DD`, or a count of units. */
export type InputValue = string | number;

/**
 * A surface's input a query follows, by its name (`query.inputs`), with what its user set when it ran: none while
 * nothing was, and the query ran without it. Its form: a value of the query's own field, compared as `operator` says;
 * a shape the user draws; or a value of another layer's field the user picks, those features its place. `initial`: what
 * it is set to until its user sets it, as its query names it.
 */
export type ResultInput = {
  readonly name: string;
  /** The Host's words for what was set: “Manufacturer is Eddy”, “rectangle about 9.8 km across, within 5 km”. */
  readonly text?: string;
} & (
  | {
    readonly form: "field"; readonly field: string; readonly operator: InputOperator; readonly editor: InputEditor;
    /** What `isInTheLast` counts, as its query names it. */
    readonly unit?: TimeUnit;
    readonly values?: readonly InputValue[]; readonly initial?: readonly InputValue[];
  }
  | { readonly form: "drawn"; readonly shape?: DrawnShape; readonly distance?: { readonly value: number; readonly units: DistanceUnit } }
  | {
    readonly form: "place"; readonly layerId: string; readonly field: string; readonly values?: readonly InputValue[];
    readonly initial?: readonly InputValue[]; readonly distance?: { readonly value: number; readonly units: DistanceUnit };
  }
);

/** How an input is named, by the queries it narrows and the control for it: a word of letters and digits, starting lowercase. */
export const INPUT_NAME = /^[a-z][A-Za-z0-9]*$/;

/** A shape a user drew, in words, as a reply and a panel say it: "rectangle about 9.8 km across", "point". */
export function shapeWords(shape: DrawnShape): string {
  const km = shape.acrossKm;
  return km === undefined ? shape.tool : `${shape.tool} about ${km < 10 ? km.toFixed(1) : Math.round(km)} km across`;
}
