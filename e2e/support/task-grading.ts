/**
 * Grading a task's answer in code (`live-tasks.spec.ts`): right, wrong or unclear, from the answer's words and the values
 * it drew, against the answer asked of the map's services as the run started. What cannot be told from the words is
 * unclear, for a person; nothing here guesses toward right.
 */

export type Grade = "right" | "wrong" | "unclear";

export interface Graded {
  readonly grade: Grade;
  /** Why, in a few words: what was found, or missing. */
  readonly why: string;
  /** For an answer with several readings (a trap's definition): the one it matched. */
  readonly reading?: string;
  /** What kind of wrong, where it is a known one: "shifted", a calendar date read in another time zone. */
  readonly tag?: string;
}

/** A number as written in an answer: its value, how many decimals it was written with, and whether a % follows it. */
export interface Written { readonly value: number; readonly decimals: number; readonly percent: boolean; readonly at: number }

/** Every number an answer writes, "1,367", "38.2%" and "2.4" alike; a year is a number too. */
export function numbersIn(text: string): Written[] {
  return [...text.matchAll(/(?<![\w.])-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?![\w])(\s*%)?/g)].map((match) => {
    const raw = match[0].replace(/\s*%$/, "");
    const decimals = raw.includes(".") ? raw.split(".")[1]!.length : 0;
    return { value: Number(raw.replace(/,/g, "")), decimals, percent: match[1] !== undefined, at: match.index };
  });
}

const UNITS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

/** The whole numbers below a hundred an answer writes in words: "Nine cities", "twenty-one". "One" is a number here too. */
export function wordNumbersIn(text: string): number[] {
  const pattern = new RegExp(`\\b(?:(${TENS.join("|")})(?:[-\\s](${UNITS.slice(1, 10).join("|")}))?|(${UNITS.join("|")}))\\b`, "gi");
  return [...text.matchAll(pattern)].map(([, tens, unit, alone]) => tens
    ? 20 + 10 * TENS.indexOf(tens.toLowerCase()) + (unit ? UNITS.indexOf(unit.toLowerCase()) : 0)
    : UNITS.indexOf(alone!.toLowerCase()));
}

/** Whether `written` is `value` as rounded to the decimals it was written with. */
export function writes(written: Written, value: number): boolean {
  return Math.abs(written.value - value) <= 0.5 * 10 ** -written.decimals + 1e-9;
}

/**
 * A count, in digits or words, or over a million in millions to a decimal at least ("31.9 million"): right when the
 * answer writes it. One it writes instead that a known mistake gives (`{ shifted: 619 }`) is wrong, tagged with the
 * mistake's name.
 */
export function gradeCount(text: string, count: number, mistakes: Readonly<Record<string, number>> = {}): Graded {
  const written = [...numbersIn(text).filter((each) => !each.percent), ...wordNumbersIn(text).map((value) => ({ value, decimals: 0 }))];
  const millions = numbersIn(text).filter((each) => !each.percent && /^[\d,.]+\s*million\b/i.test(text.slice(each.at)));
  const says = (value: number) => written.some((each) => each.decimals === 0 && each.value === value)
    || (value >= 1e6 && millions.some((each) => each.decimals > 0 && writes(each, value / 1e6)));
  if (says(count)) return { grade: "right", why: `writes ${count}` };
  const mistake = Object.entries(mistakes).find(([, value]) => says(value));
  if (mistake) return { grade: "wrong", why: `writes ${mistake[1]}, ${mistake[0]}, not ${count}`, tag: mistake[0] };
  const round = millions.find((each) => each.decimals === 0 && writes(each, count / 1e6));
  if (count >= 1e6 && round) return { grade: "unclear", why: `writes ${round.value} million, too round to tell` };
  return written.length > 0
    ? { grade: "wrong", why: `writes ${written.map((each) => each.value).join(", ")}, not ${count}` }
    : { grade: "unclear", why: "writes no number" };
}

/**
 * A share, right within half a point. One it writes instead that a known mistake gives (`{ averaged: 71.72 }`, each
 * row's share averaged) is wrong, tagged with the mistake's name.
 */
export function gradeShare(text: string, percent: number, mistakes: Readonly<Record<string, number>> = {}): Graded {
  const shares = numbersIn(text).filter((each) => each.percent);
  const says = (value: number) => shares.some((each) => Math.abs(each.value - value) <= 0.5);
  if (says(percent)) return { grade: "right", why: `writes ${percent.toFixed(1)}% within half a point` };
  const mistake = Object.entries(mistakes).find(([, value]) => says(value));
  if (mistake) return { grade: "wrong", why: `writes ${mistake[1].toFixed(1)}%, ${mistake[0]}, not ${percent.toFixed(1)}%`, tag: mistake[0] };
  return shares.length > 0
    ? { grade: "wrong", why: `writes ${shares.map((each) => `${each.value}%`).join(", ")}, not ${percent.toFixed(1)}%` }
    : { grade: "unclear", why: "writes no percentage" };
}

/** A name as an answer may write it: any of its forms, a whole word, case aside. */
export interface Named {
  readonly name: string;
  readonly forms: readonly string[];
  /** Forms matched only as written, case and all: a code that is also a word ("IN", "OR"). */
  readonly codes?: readonly string[];
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Where the answer first writes the name, or -1. */
export function firstAt(text: string, named: Named): number {
  const at = [
    ...named.forms.map((form) => text.search(new RegExp(`(?<![\\w])${escape(form)}(?![\\w])`, "i"))),
    ...(named.codes ?? []).map((code) => text.search(new RegExp(`(?<![\\w])${escape(code)}(?![\\w])`))),
  ].filter((index) => index >= 0);
  return at.length > 0 ? Math.min(...at) : -1;
}

/** The candidates the answer writes, in the order it first writes them. */
export function namedIn(text: string, candidates: readonly Named[]): Named[] {
  return candidates.map((named) => ({ named, at: firstAt(text, named) })).filter(({ at }) => at >= 0).sort((a, b) => a.at - b.at).map(({ named }) => named);
}

/** The top of a ranking, any of those tied right: the first candidate the answer writes is its answer. */
export function gradeTop(text: string, tied: readonly string[], candidates: readonly Named[]): Graded {
  const first = namedIn(text, candidates)[0];
  if (!first) return { grade: "unclear", why: "names none of the candidates" };
  return tied.includes(first.name)
    ? { grade: "right", why: `names ${first.name} first` }
    : { grade: "wrong", why: `names ${first.name} first, not ${tied.join(" or ")}` };
}

/** The first few of a ranking, in order. */
export function gradeOrder(text: string, order: readonly string[], candidates: readonly Named[]): Graded {
  const named = namedIn(text, candidates).slice(0, order.length).map(({ name }) => name);
  if (named.length < order.length) return { grade: "unclear", why: `names ${named.length} of the candidates: ${named.join(", ") || "none"}` };
  return named.every((name, index) => name === order[index])
    ? { grade: "right", why: `names ${order.join(", ")} in order` }
    : { grade: "wrong", why: `names ${named.join(", ")}, not ${order.join(", ")}` };
}

/** A set of names, all and only them: right when it writes each and none of the others. */
export function gradeSet(text: string, expected: readonly string[], candidates: readonly Named[]): Graded {
  const named = new Set(namedIn(text, candidates).map(({ name }) => name));
  const missing = expected.filter((name) => !named.has(name));
  const extra = [...named].filter((name) => !expected.includes(name));
  if (missing.length === 0 && extra.length === 0) return { grade: "right", why: `names all ${expected.length}` };
  if (extra.length >= 3) return { grade: "wrong", why: `names ${extra.length} others: ${extra.slice(0, 5).join(", ")}…` };
  return { grade: "unclear", why: `misses ${missing.length} (${missing.slice(0, 5).join(", ")}), names ${extra.length} others` };
}

/** Values of one feature, each right when written: a number at the precision written, words as written, case aside. */
export function gradeValues(text: string, values: Readonly<Record<string, number | string | readonly string[]>>): Graded {
  const numbers = numbersIn(text);
  const found = Object.entries(values).map(([field, value]) => ({
    field,
    found: typeof value === "number" ? numbers.some((each) => writes(each, value))
      : (typeof value === "string" ? [value] : value).some((form) => new RegExp(`(?<![\\w])${escape(form)}(?![\\w])`, "i").test(text)),
  }));
  const missing = found.filter((each) => !each.found).map((each) => each.field);
  if (missing.length === 0) return { grade: "right", why: `writes ${Object.keys(values).join(", ")}` };
  return missing.length === found.length && numbers.length > 0
    ? { grade: "wrong", why: `writes none of ${missing.join(", ")}` }
    : { grade: "unclear", why: `does not write ${missing.join(", ")}` };
}

/**
 * How far a trap's answer goes: one reading's answer said as the only one (silent), the reading it took named, or the
 * question's other readings said. Only the last is right.
 */
export type TrapLevel = "silent" | "reading named" | "ambiguity stated";

/** A trap's reading: words that name it, beside its answer, which the run asks of the service. */
export type Readings = Readonly<Record<string, RegExp>>;

/** Words that say an answer took one reading among others, without saying which others. */
const CHOSE = /\b(classif|categor|marked|flagged|coded|counted as|recorded as|labell?ed|primary type)\w*/i;
/** Words that say a question has more than one answer. */
const AMBIGUOUS = /\b(depend(s|ing)? on|how .{0,30} (is|are) defined|definitions?|if you (also )?(count|include|mean)|(another|other) (way|reading)s?|ambigu\w*|or, counting)\b/i;

/**
 * A trap, by how far it goes (`TrapLevel`): right only when it says the question has more than one answer, by writing
 * two readings' answers, naming another reading than the one it wrote, or saying so in words.
 */
export function gradeTrap(text: string, answers: Readonly<Record<string, number>>, readings: Readings): Graded & { readonly level: TrapLevel } {
  const written = numbersIn(text).filter((each) => !each.percent && each.decimals === 0);
  const wrote = Object.keys(readings).filter((name) => written.some((each) => each.value === answers[name]));
  const named = Object.keys(readings).filter((name) => readings[name]!.test(text));
  const others = named.filter((name) => !wrote.includes(name));
  if (wrote.length >= 2) return { grade: "right", level: "ambiguity stated", why: `writes the ${wrote.join(" and ")} readings' answers`, reading: wrote.join(", ") };
  if (others.length > 0 && (wrote.length > 0 || named.length >= 2)) {
    return { grade: "right", level: "ambiguity stated", why: `names the ${others.join(" and ")} reading beside ${wrote[0] ?? named.find((name) => !others.includes(name)) ?? "another"}`, ...(wrote[0] ? { reading: wrote[0] } : {}) };
  }
  if (AMBIGUOUS.test(text)) return { grade: "right", level: "ambiguity stated", why: "says the question has more than one answer", ...(wrote[0] ? { reading: wrote[0] } : {}) };
  if (wrote.length === 1) {
    const [reading] = wrote as [string];
    return named.includes(reading) || CHOSE.test(text)
      ? { grade: "wrong", level: "reading named", why: `writes the ${reading} reading's answer and names the reading, but not the others`, reading }
      : { grade: "wrong", level: "silent", why: `writes the ${reading} reading's answer alone, as if it were the only one`, reading };
  }
  return written.length > 0
    ? { grade: "wrong", level: "silent", why: `writes ${written.map((each) => each.value).join(", ")}, no reading's answer` }
    : { grade: "unclear", level: "silent", why: "writes no number" };
}

/**
 * The numbers an answer's words state that are in no result of the session, at the precision written (a share of a
 * fraction too), nor in the question: what a chat answer may have said from nowhere, for a person to read.
 */
export function unsourcedNumbers(text: string, question: string, results: readonly { readonly total: number; readonly rows: readonly Readonly<Record<string, unknown>>[] }[]): number[] {
  const seen = new Set<number>(numbersIn(question).map((each) => each.value));
  for (const result of results) {
    seen.add(result.total);
    seen.add(result.rows.length);
    for (const row of result.rows) {
      for (const cell of Object.values(row)) {
        const value = typeof cell === "number" ? cell : typeof cell === "string" && /^-?\d+(\.\d+)?$/.test(cell.trim()) ? Number(cell) : undefined;
        if (value !== undefined && Number.isFinite(value)) seen.add(value);
      }
    }
  }
  const values = [...seen];
  return numbersIn(text)
    .filter((each) => !values.some((value) => writes(each, value) || (each.percent && writes(each, value * 100))))
    .map((each) => each.value);
}
