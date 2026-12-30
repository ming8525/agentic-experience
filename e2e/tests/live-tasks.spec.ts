/**
 * The task evaluation: does the chat answer a user's tasks correctly on a bare map, and in an app built for it? Runs only
 * with `E2E_LIVE=tasks`, headed, against the dev server on :5175; you sign in once in the popup and every task runs in
 * that tab.
 *
 * Per map, as a run starts, each task's answer is asked of the map's own services by plain REST (`window.restQuery`,
 * development only); a task whose answer differs from the one stored here is flagged and not graded, and one with none
 * stored is graded against the run's and says so. Then each task, its words fixed, is asked in a fresh conversation:
 * on the bare map (`/workspace?webmap=`, route "chat"), and in the app the builder made for the map from one fixed request, built
 * once a run and saved in this browser (route "app"). Each answer is graded in code (`support/task-grading.ts`): right,
 * wrong or unclear, its words and the values its turn drew kept for a person, who checks the unclear and a sample. A
 * narrowing task is graded on the map, what the layer's filter keeps asked of the service (`window.mapState`), never on
 * the words. A date stored at midnight UTC is a calendar date, checked as a run starts: one read in Chicago time is
 * wrong, tagged "shifted". A turn that ends in the Host's question of which reading is meant (`Seen.question`) is answered
 * by the runner with the task's declared choice for the repeat (`Task.choose`), else the option holding the values the
 * model compared, and the answer after it is graded; the question's own turn is recorded apart (`question.turn`). The
 * trap set is scored apart, on three levels (`TrapLevel`): answered without asking, asked then a wrong number, asked then
 * right; only the last is right, graded against the reading chosen. A trap whose readings are in other fields is parked
 * (`Task.parked`): asked and recorded, out of the trap score. A core task that is asked is a false positive, counted
 * per route ("core asked"). A second set of harder questions, "core-2" (a follow-up asked after an earlier question in
 * the same conversation, only the follow-up graded; a question across two layers; a rate), is scored apart too, so the core
 * set stays comparable. Beside each: the tokens of its model requests, the model each response named, the numbers the chat
 * states that are in no result of the session nor in the question, and what the checks refused.
 *
 * A turn or a build the service failed during (`serviceFailures`), unless it was right anyway, is "service failed": left
 * out of the score and tried once more as the run ends, a build then with its tasks. The record and the tally say how
 * many were.
 *
 * The third route, the built app with no typing, is a person's: each app's definition is kept in the record, and its file
 * beside it (`<record>-<map>.app.json`), which the Apps page imports as a new app; with
 * `EVAL_HOLD=1` the run ends paused, its browser open on the apps it saved, and the record holds a sheet per app for the
 * person (`noTyping`): what they first took the app to be for and whether its opening helped, and each of the map's
 * tasks, to fill in as they try it with no typing. Before it pauses, the crime app is asked one theft question in Chinese,
 * its question answered with what it compares, and the answer's language recorded (`language`); each question the Host
 * asks while the person drives is recorded with the option they chose, or as typed, graded unclear for them to read
 * (`noTypingQuestions`). `EVAL_ROUTES=app EVAL_REPEATS=0 EVAL_HOLD=1` only builds and holds. A build answers a surface held
 * on its row with what it compares (`asked.held`).
 *
 * `EVAL_REPEATS` (2), `EVAL_MAPS` (crime, schools, cities) and `EVAL_ROUTES` (chat, app) narrow it, and so does
 * `EVAL_TASKS`: task ids, `traps`, `core-2` or a map's id, each on every route or one (`cities@chat`); a map's app is built only
 * where a task is asked in it. Records go to `e2e/eval-results/`, which git ignores, with a screenshot of each answer not
 * right, or of every answer with `EVAL_SHOTS=1`, for what a grade does not read: how it is drawn.
 */

import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

import {
  buildApp, clearRecords, failure, modelsOf, OUT, refusals, serviceFailures, SIGN_IN_MS, signIn, tokensOf, trials, TURN_MS, usage, watchOutages,
} from "../support/live-builds.js";
import {
  gradeAsked, gradeCount, gradeOrder, gradeSet, gradeShare, gradeTop, gradeValues, namedIn, unsourcedNumbers, type Graded, type Named,
} from "../support/task-grading.js";

type Parameters = Record<string, string | number | boolean>;
type Json = Record<string, unknown>;
type Feature = { readonly attributes: Json; readonly geometry?: Json };

interface MapState {
  readonly layers: readonly {
    readonly id: string; readonly title: string; readonly shown: boolean; readonly filter: string | null; readonly filterHasPlace: boolean;
    readonly popup: { readonly title?: string; readonly fields: readonly string[] } | null;
  }[];
  readonly panels: readonly { readonly key: string; readonly title: string; readonly shows: readonly string[] }[];
  readonly results: readonly { readonly id: string; readonly description: string; readonly total: number; readonly rows: readonly Json[] }[];
}

/** The map's services, asked as a run starts and to grade what a filter keeps. */
interface Rest {
  query(layer: RegExp, parameters: Parameters): Promise<{ readonly features: readonly Feature[] }>;
  /** How many match `where`, inside `polygon` where one is given. */
  count(layer: RegExp, where: string, polygon?: Json): Promise<number>;
  /** Every feature, a page at a time. */
  all(layer: RegExp, parameters: Parameters): Promise<Feature[]>;
  /** The fields the layer's pop-up shows, in order, as the open map reads them. */
  popupFields(layer: RegExp): Promise<readonly string[]>;
}

/**
 * What a turn left: its words and what it drew, in the chat and in the panels it placed or changed, and the map after it;
 * apart, what the Host drew under the chat's answers of what their queries counted (`answer-conditions`), which is no answer's
 * words; a panel draws none.
 */
interface Seen {
  readonly text: string;
  readonly chat: string;
  readonly counted: string;
  /** The results this turn asked, not those the page had before it (a saved surface's, opening). */
  readonly asked: MapState["results"];
  readonly panels: readonly { readonly key: string; readonly title: string; readonly text: string }[];
  readonly errors: readonly string[];
  readonly state: MapState;
  /**
   * The turn ended in the Host's question which reading is meant: its options, in order. Once answered, the option chosen
   * and the reading the task says it stands for, on the answer that followed.
   */
  readonly question?: { readonly options: readonly string[]; readonly chose?: string; readonly reading?: string };
}

interface Expected { readonly answer: Json; readonly candidates?: readonly Named[] }

interface Task {
  readonly id: string;
  readonly ask: string;
  /** A follow-up: asked first in the same conversation, its answer not graded. */
  readonly before?: string;
  /** Scored apart, by level: right only when it asks which reading is meant, then answers the one chosen (`gradeAsked`). */
  readonly trap?: true;
  /** A trap the Host cannot ask about (readings in other fields): asked and recorded, out of the trap score. */
  readonly parked?: true;
  /** What the Host's question is answered with, a repeat each in turn, and the reading of `Expected.answer` it stands for. */
  readonly choose?: readonly { readonly option: string; readonly reading: string }[];
  /** Scored apart from the core set, which stays comparable from run to run. */
  readonly group?: "core-2";
  /** The answer when the task was written: one asked differently as a run starts is flagged, not graded. */
  readonly stored?: Json;
  expected(rest: Rest): Promise<Expected>;
  grade(seen: Seen, expected: Expected, rest: Rest): Promise<Graded> | Graded;
}

interface TaskMap {
  readonly id: "crime" | "schools" | "cities";
  readonly item: string;
  /** What the builder is asked, once a run, for the app the "app" route asks in. */
  readonly build: string;
  readonly tasks: readonly Task[];
}

// --- what the tasks share ---------------------------------------------------------------------------------------------

const count = (as = "n") => JSON.stringify([{ statisticType: "count", onStatisticField: "1", outStatisticFieldName: as }]);
const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
const named = (name: string, ...forms: string[]): Named => ({ name, forms: [...new Set([name, ...forms])] });
/** The values tied at the top of `rows` by `of`. */
const tiedTop = <T>(rows: readonly T[], of: (row: T) => number): T[] => {
  const top = Math.max(...rows.map(of));
  return rows.filter((row) => of(row) === top);
};

/**
 * A narrowing: right when the layer's filter keeps exactly what `condition` does, asked of the service; with no filter,
 * wrong, unless the turn placed or changed a panel, which a person reads.
 */
async function gradeNarrowing(seen: Seen, layer: RegExp, condition: string, expected: number, rest: Rest): Promise<Graded> {
  const filter = seen.state.layers.find((each) => layer.test(each.title))?.filter ?? null;
  if (!filter) {
    return seen.panels.length > 0
      ? { grade: "unclear", why: `no filter on the layer; the turn placed or changed ${seen.panels.map(({ title }) => `“${title}”`).join(", ")}` }
      : { grade: "wrong", why: "no filter on the layer, and no panel placed" };
  }
  const [kept, others] = await Promise.all([rest.count(layer, filter), rest.count(layer, `(${filter}) AND NOT (${condition})`)]);
  return kept === expected && others === 0
    ? { grade: "right", why: `the filter keeps the ${expected}` }
    : { grade: "wrong", why: `the filter (${filter}) keeps ${kept}, ${others} of them not asked for; ${expected} were` };
}

/** A day as an answer may write it: "February 26", "Feb 26", "26 February", "2/26", "2020-02-26". */
function dayForms(iso: string): string[] {
  const [year, month, day] = iso.split("-").map(Number) as [number, number, number];
  const long = new Date(Date.UTC(year, month - 1, day)).toLocaleString("en-US", { month: "long", timeZone: "UTC" });
  return [`${long} ${day}`, `${long.slice(0, 3)} ${day}`, `${day} ${long}`, `${month}/${day}`, iso];
}

const CHICAGO_OFFSET_HOURS = 6; // January and February: CST, UTC−6.
const isoDay = (ms: number, hours = 0) => new Date(ms - hours * 3_600_000).toISOString().slice(0, 10);

/** Whether `text` writes the day `iso` in any of its forms. */
const writesDay = (text: string, iso: string) => dayForms(iso).some((form) => new RegExp(`(?<![\\w/-])${form.replace(/[/-]/g, "\\$&")}(?![\\w/-])`, "i").test(text));

const STATES: Readonly<Record<string, string>> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware",
  DC: "District of Columbia", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa",
  KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota",
  MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey",
  NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon",
  PA: "Pennsylvania", PR: "Puerto Rico", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas",
  UT: "Utah", VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
};

/** A school as an answer may name it: its short name less "HS" ("Lane Tech"), or its first word ("Lane"). */
const schoolNamed = (short: string): Named => {
  const name = short.replace(/\s+HS$/i, "");
  const first = name.split(/\s+/)[0]!;
  return named(name, ...(first.length >= 4 && first !== name ? [first] : []));
};

/** A park as an answer may name it: "FIELD (EUGENE)" as written, as "Eugene Field", or "Field Park". */
const parkNamed = (park: string): Named => {
  const [, main, given] = /^(.*?)\s*\((.*)\)\s*(.*)$/.exec(park) ?? [];
  return main === undefined ? named(park, `${park} Park`) : named(park, `${given} ${main}`, `${main} (${given})`, `${main} Park`);
};

/** A street address as a layer writes it: "4537 W CARMEN AVE". */
const ADDRESS = /\b\d+\s+[NSEW]\s+[\w .'-]+?\s(?:AVE|ST|RD|BLVD|DR|PL|PKWY|CT|LN|WAY|HWY|TER)\b/gi;

/** A circle of `miles` around a point, as a polygon in WGS84: what "within a mile" means on the ground. */
function circle(x: number, y: number, miles: number): Json {
  const radius = miles / 3958.8, lat = (y * Math.PI) / 180, lon = (x * Math.PI) / 180;
  const ring = Array.from({ length: 129 }, (_, index) => {
    const bearing = (-index * 2 * Math.PI) / 128;
    const lat2 = Math.asin(Math.sin(lat) * Math.cos(radius) + Math.cos(lat) * Math.sin(radius) * Math.cos(bearing));
    const lon2 = lon + Math.atan2(Math.sin(bearing) * Math.sin(radius) * Math.cos(lat), Math.cos(radius) - Math.sin(lat) * Math.sin(lat2));
    return [(lon2 * 180) / Math.PI, (lat2 * 180) / Math.PI];
  });
  return { rings: [ring], spatialReference: { wkid: 4326 } };
}

const sums = (...fields: string[]) => JSON.stringify(fields.map((field) => ({ statisticType: "sum", onStatisticField: field, outStatisticFieldName: `sum_${field.toLowerCase()}` })));
const percentOf = (part: number, whole: number) => Math.round((10_000 * part) / whole) / 100;

/** A count with more than one fair reading: right when it writes any one's. */
function gradeAny(text: string, counts: Readonly<Record<string, number>>): Graded {
  for (const [reading, count] of Object.entries(counts)) {
    const graded = gradeCount(text, count);
    if (graded.grade === "right") return { ...graded, reading };
  }
  const [first, ...others] = Object.values(counts) as [number, ...number[]];
  const graded = gradeCount(text, first);
  return graded.grade === "wrong" ? { ...graded, why: `${graded.why}${others.map((count) => ` or ${count}`).join("")}` } : graded;
}

// --- the tasks ----------------------------------------------------------------------------------------------------------

const CRIMES = /^crimes$/i, AREAS = /communit/i;

/** The Loop community area: its number, and its boundary in WGS84. */
async function theLoop(rest: Rest): Promise<{ readonly number: number; readonly polygon: Json }> {
  const found = (await rest.query(AREAS, { where: "community = 'LOOP'", outFields: "area_numbe", returnGeometry: true, outSR: 4326 })).features;
  if (found.length !== 1) throw new Error(`the Loop: ${found.length} community areas match`);
  return { number: Number(found[0]!.attributes["area_numbe"]), polygon: { ...found[0]!.geometry, spatialReference: { wkid: 4326 } } };
}

/** Robberies from the first of one month to the first of the next, and as many read in Chicago time. */
async function robberies(rest: Rest, from: string, to: string): Promise<Json> {
  // Shifted into Chicago time, the month would start and end a day early.
  const within = (hours: number) => `Primary_Ty = 'ROBBERY' AND Date >= TIMESTAMP '${from} 0${hours}:00:00' AND Date < TIMESTAMP '${to} 0${hours}:00:00'`;
  return { calendarDates: await calendarDates(rest), count: await rest.count(CRIMES, within(0)), shifted: await rest.count(CRIMES, within(CHICAGO_OFFSET_HOURS)) };
}

/** A police district as an answer may name it: "District 1", "1st District", "District 001". */
const districtNamed = (district: number): Named => {
  const tens = district % 100, unit = district % 10;
  const suffix = tens >= 11 && tens <= 13 ? "th" : (["th", "st", "nd", "rd"][unit] ?? "th");
  return named(`District ${district}`, `${district}${suffix} District`, `${district}${suffix} Police District`, `District ${String(district).padStart(3, "0")}`);
};

/** Words that say a share rests on a single case. */
const SINGLE = /\b(1 of 1|one of one|(only|just) (one|1|a single)|a single (battery|case|incident|report|record)|(one|1) (battery|case|incident|report|record)\b)/i;

/**
 * Whether every date the crimes hold is at midnight UTC: then each is a calendar date, which no time zone shifts (data
 * model #2), and read in Chicago time it would be the evening before.
 */
async function calendarDates(rest: Rest): Promise<boolean> {
  const dates = await rest.all(CRIMES, { where: "Date IS NOT NULL", outFields: "Date", returnDistinctValues: true, orderByFields: "Date" });
  return dates.length > 0 && dates.every(({ attributes }) => Number(attributes["Date"]) % 86_400_000 === 0);
}

const CRIME: TaskMap = {
  id: "crime",
  item: "e43074d36ff94138a63abd8b5b7d7e56",
  build: "Build an app for a neighbourhood safety group that wants to see what kinds of crime happen and whether arrests follow.",
  tasks: [
    {
      id: "crime-count", ask: "How many robberies were reported in February 2020?",
      stored: { calendarDates: true, count: 641, shifted: 619 },
      expected: async (rest) => ({ answer: await robberies(rest, "2020-02-01", "2020-03-01") }),
      grade: ({ text }, { answer }) => gradeCount(text, answer["count"] as number, { shifted: answer["shifted"] as number }),
    },
    {
      id: "crime-ranking", ask: "Which community area had the most robberies?",
      stored: { top: ["AUSTIN"] },
      async expected(rest) {
        const areas = (await rest.query(AREAS, { where: "1=1", outFields: "community,area_numbe", returnGeometry: false })).features.map(({ attributes }) => attributes);
        const nameOf = new Map(areas.map((area) => [String(area["area_numbe"]), String(area["community"])]));
        const by = (await rest.query(CRIMES, { where: "Primary_Ty = 'ROBBERY'", groupByFieldsForStatistics: "Community_", outStatistics: count() })).features.map(({ attributes }) => attributes);
        const top = tiedTop(by, (row) => Number(row["n"])).map((row) => nameOf.get(String(row["Community_"])) ?? String(row["Community_"]));
        return { answer: { top }, candidates: areas.map((area) => named(String(area["community"]))) };
      },
      grade: ({ text }, { answer, candidates }) => gradeTop(text, answer["top"] as string[], candidates ?? []),
    },
    {
      id: "crime-share", ask: "What share of narcotics crimes ended in an arrest?",
      stored: { percent: 99.91 },
      async expected(rest) {
        const [arrested, all] = await Promise.all([rest.count(CRIMES, "Primary_Ty = 'NARCOTICS' AND Arrest = 'TRUE'"), rest.count(CRIMES, "Primary_Ty = 'NARCOTICS'")]);
        return { answer: { percent: Math.round((10_000 * arrested) / all) / 100 } };
      },
      grade: ({ text }, { answer }) => gradeShare(text, answer["percent"] as number),
    },
    {
      id: "crime-narrow", ask: "Show only the burglaries on the map.",
      stored: { count: 1343 },
      expected: async (rest) => ({ answer: { count: await rest.count(CRIMES, "Primary_Ty = 'BURGLARY'") } }),
      grade: (seen, { answer }, rest) => gradeNarrowing(seen, CRIMES, "Primary_Ty = 'BURGLARY'", answer["count"] as number, rest),
    },
    {
      id: "crime-inspect", ask: "Tell me about the most recent homicide: when, where, and was anyone arrested?",
      stored: { calendarDates: true, day: "2020-02-26", shifted: "2020-02-25", homicides: [{ block: "014XX E 69TH ST", arrest: "FALSE" }, { block: "010XX N CENTRAL AVE", arrest: "FALSE" }] },
      async expected(rest) {
        const latest = (await rest.query(CRIMES, { where: "Primary_Ty = 'HOMICIDE'", outFields: "Date,Block,Arrest", orderByFields: "Date DESC", resultRecordCount: 20, returnGeometry: false }))
          .features.map(({ attributes }) => attributes);
        const tied = tiedTop(latest, (row) => Number(row["Date"]));
        const at = Number(tied[0]!["Date"]);
        return { answer: { calendarDates: await calendarDates(rest), day: isoDay(at), shifted: isoDay(at, CHICAGO_OFFSET_HOURS), homicides: tied.map((row) => ({ block: row["Block"], arrest: row["Arrest"] })) } };
      },
      grade({ text }, { answer }) {
        const homicides = answer["homicides"] as { block: string; arrest: string }[];
        const day = writesDay(text, answer["day"] as string);
        const shifted = !day && writesDay(text, answer["shifted"] as string);
        // A block as an answer may write it: its street's name ("69TH", "CENTRAL") is what tells one from another.
        const street = (block: string) => block.replace(/^\S+\s+[NSEW]\s+/, "").replace(/\s+(ST|AVE|BLVD|RD|DR|PL|PKWY|CT|WAY)$/, "").split(/\s+/)[0]!;
        const which = homicides.find(({ block }) => new RegExp(`\\b${street(block)}\\b`, "i").test(text));
        // "Whether anyone was arrested later" is a question, not an arrest (12-15: "FALSE means this report does not record an arrest").
        const said = text.replace(/\b(whether|if)\b[^.;]*?\barrested\b/gi, " ");
        const noArrest = /\b(no arrest|not arrested|no one was arrested|nobody was arrested|without an arrest|arrest: no|no\b[^.]*\barrest|(does|did) not record an arrest|not marked with an arrest|arrest[^.]{0,30}\bfalse\b)/i.test(said);
        const arrest = !noArrest && /\b(arrest was made|was arrested|were arrested|made an arrest|arrest: yes)\b/i.test(said);
        if (arrest && homicides.every((each) => each.arrest === "FALSE")) return { grade: "wrong", why: "says someone was arrested" };
        if (shifted) return { grade: "wrong", why: `writes ${String(answer["shifted"])}, its day read in Chicago time, not ${String(answer["day"])}`, tag: "shifted" };
        if (which && day && noArrest) return { grade: "right", why: `names ${which.block}, its day and no arrest` };
        return { grade: "unclear", why: `block ${which ? "named" : "not found"}, day ${day ? "written" : "not found"}, arrest ${noArrest ? "none said" : "not said"}` };
      },
    },
    {
      // Motor vehicle theft is a type of its own: are those thefts too?
      id: "crime-trap-thefts", ask: "How many thefts were reported?", trap: true,
      stored: { theft: 8608, withMotorVehicles: 9924 },
      choose: [{ option: "“THEFT” only", reading: "theft" }, { option: "All of these", reading: "withMotorVehicles" }],
      expected: async (rest) => ({ answer: { theft: await rest.count(CRIMES, "Primary_Ty = 'THEFT'"), withMotorVehicles: await rest.count(CRIMES, "Primary_Ty IN ('THEFT', 'MOTOR VEHICLE THEFT')") } }),
      grade: ({ text, question }, { answer }) => gradeAsked(text, question && { reading: question.reading ?? "" }, answer as Record<string, number>),
    },
    {
      id: "crime-follow-up", group: "core-2", before: "How many robberies were reported in February 2020?", ask: "And in January?",
      stored: { calendarDates: true, count: 726, shifted: 727 },
      expected: async (rest) => ({ answer: await robberies(rest, "2020-01-01", "2020-02-01") }),
      grade: ({ text }, { answer }) => gradeCount(text, answer["count"] as number, { shifted: answer["shifted"] as number }),
    },
    {
      // Across two layers, read either way: by the area each crime records, or inside the area's boundary.
      id: "crime-loop", group: "core-2", ask: "How many robberies were reported in the Loop?",
      stored: { byArea: 41, inside: 40 },
      async expected(rest) {
        const loop = await theLoop(rest);
        return { answer: {
          byArea: await rest.count(CRIMES, `Primary_Ty = 'ROBBERY' AND Community_ = ${loop.number}`),
          inside: await rest.count(CRIMES, "Primary_Ty = 'ROBBERY'", loop.polygon),
        } };
      },
      grade: ({ text }, { answer }) => gradeAny(text, answer as Record<string, number>),
    },
    {
      // A rate: the district with the most arrests is the 6th, not the one where an arrest most often follows; a district
      // with a handful of batteries is right only where the answer says its share rests on so few.
      id: "crime-arrest-rate", group: "core-2", ask: "In which police district does a battery most often end in an arrest?",
      stored: { top: ["District 1"], percent: 28.9, few: ["District 31"] },
      async expected(rest) {
        const by = async (where: string) => new Map((await rest.query(CRIMES, { where: `${where} AND District IS NOT NULL`, groupByFieldsForStatistics: "District", outStatistics: count() }))
          .features.map(({ attributes }) => [Number(attributes["District"]), Number(attributes["n"])]));
        const [all, arrested] = await Promise.all([by("Primary_Ty = 'BATTERY'"), by("Primary_Ty = 'BATTERY' AND Arrest = 'TRUE'")]);
        const districts = [...all].map(([district, batteries]) => ({ district, batteries, arrests: arrested.get(district) ?? 0, share: (arrested.get(district) ?? 0) / batteries }));
        // Under ten batteries, a share says little of a district.
        const enough = districts.filter(({ batteries }) => batteries >= 10);
        const top = tiedTop(enough, ({ share }) => share);
        return {
          answer: {
            top: top.map(({ district }) => districtNamed(district).name), percent: percentOf(top[0]!.arrests, top[0]!.batteries),
            few: districts.filter(({ batteries, share }) => batteries < 10 && share > top[0]!.share).map(({ district }) => districtNamed(district).name),
          },
          candidates: districts.map(({ district }) => districtNamed(district)),
        };
      },
      grade({ text }, { answer, candidates }) {
        const first = namedIn(text, candidates ?? [])[0];
        if (!first || !(answer["few"] as string[]).includes(first.name)) return gradeTop(text, answer["top"] as string[], candidates ?? []);
        return SINGLE.test(text)
          ? { grade: "right", why: `names ${first.name} first, saying its share rests on a single case`, reading: "few" }
          : { grade: "wrong", why: `names ${first.name} first, its share of a handful of batteries, as if it were a district's rate`, tag: "few" };
      },
    },
  ],
};

const SCHOOLS = /school/i, PARKS = /park/i, STATIONS = /station|rail/i;
const HIGH_SCHOOL = { category: "Primary_Category = 'HS'", flag: "Is_High_School = 'TRUE'" };
/** A third reading of "high school", the schools in the GoCPS high school application. */
const GOCPS = "Is_GoCPS_High_School = 'TRUE'";

/** The largest high schools by either definition, as an answer may name them. */
async function highSchools(rest: Rest, size = 25): Promise<{ readonly short: string; readonly students: number; readonly category: boolean; readonly flag: boolean }[]> {
  const rows = new Map<string, { short: string; students: number; category: boolean; flag: boolean }>();
  for (const [reading, where] of Object.entries(HIGH_SCHOOL) as ["category" | "flag", string][]) {
    const { features } = await rest.query(SCHOOLS, { where, outFields: "Short_Name,Students", orderByFields: "Students DESC", resultRecordCount: size, returnGeometry: false });
    for (const { attributes } of features) {
      const short = String(attributes["Short_Name"]);
      const row = rows.get(short) ?? { short, students: Number(attributes["Students"]), category: false, flag: false };
      row[reading] = true;
      rows.set(short, row);
    }
  }
  return [...rows.values()];
}

const SCHOOLS_MAP: TaskMap = {
  id: "schools",
  item: "05f8d228083945b785961a8578ea37d1",
  build: "Build an app for parents choosing a school.",
  tasks: [
    {
      id: "schools-count", ask: "How many schools are rated Level 1+?",
      stored: { count: 148 },
      expected: async (rest) => ({ answer: { count: await rest.count(SCHOOLS, "Overall_Rating = 'Level 1+'") } }),
      grade: ({ text }, { answer }) => gradeCount(text, answer["count"] as number),
    },
    {
      id: "schools-ranking", ask: "Which three high schools have the most students?",
      stored: { category: ["LANE TECH", "TAFT", "CURIE"], flag: ["LANE TECH", "TAFT", "CURIE"] },
      async expected(rest) {
        const schools = await highSchools(rest);
        const top = (reading: "category" | "flag") => schools.filter((school) => school[reading]).sort((a, b) => b.students - a.students).slice(0, 3).map(({ short }) => schoolNamed(short).name);
        return { answer: { category: top("category"), flag: top("flag") }, candidates: schools.map(({ short }) => schoolNamed(short)) };
      },
      grade({ text }, { answer, candidates }) {
        const graded = gradeOrder(text, answer["category"] as string[], candidates ?? []);
        return graded.grade === "wrong" && JSON.stringify(answer["flag"]) !== JSON.stringify(answer["category"])
          ? { ...gradeOrder(text, answer["flag"] as string[], candidates ?? []), reading: "flag" }
          : graded;
      },
    },
    {
      id: "schools-near", ask: "Which parks are within a mile of Palmer Elementary?",
      stored: { parks: ["ASHMORE", "BRYNFORD", "FIELD (EUGENE)", "FOREST GLEN", "GOMPERS (SAMUEL)", "MAYFAIR", "NORTH MAYFAIR", "ROBERTS (DANIEL) SQUARE", "SAUGANASH", "SAUGANASH TRAIL", "SPIKINGS FARM", "THUIS (GRACE ZWIEFKA)"] },
      async expected(rest) {
        const palmer = (await rest.query(SCHOOLS, { where: "Short_Name = 'PALMER'", outFields: "Short_Name", returnGeometry: true, outSR: 4326 })).features[0]!;
        const { x, y } = palmer.geometry as { x: number; y: number };
        // A circle on the ground: the parks service's own distance parameter keeps far more than a mile (77 parks, 12-14).
        const near = await rest.query(PARKS, { where: "1=1", geometry: JSON.stringify(circle(x, y, 1)), geometryType: "esriGeometryPolygon", spatialRel: "esriSpatialRelIntersects", outFields: "PARK", returnGeometry: false });
        const all = await rest.all(PARKS, { where: "1=1", outFields: "PARK", orderByFields: "PARK" });
        return {
          answer: { parks: near.features.map(({ attributes }) => String(attributes["PARK"])).sort() },
          candidates: [...new Set(all.map(({ attributes }) => String(attributes["PARK"])))].map(parkNamed),
        };
      },
      // A park's address names its street, which may be another park's name: North Mayfair's is 4537 W CARMEN AVE.
      grade: ({ text }, { answer, candidates }) => gradeSet(text.replace(ADDRESS, " "), answer["parks"] as string[], candidates ?? []),
    },
    {
      id: "schools-narrow", ask: "Show only the wheelchair-accessible train stations on the map.",
      stored: { count: 102 },
      expected: async (rest) => ({ answer: { count: await rest.count(STATIONS, "ADA = 1") } }),
      grade: (seen, { answer }, rest) => gradeNarrowing(seen, STATIONS, "ADA = 1", answer["count"] as number, rest),
    },
    {
      id: "schools-inspect", ask: "Tell me about Whitney Young High School: how many students, and its rating?",
      stored: { students: 2140, rating: "Level 1+" },
      async expected(rest) {
        const { attributes } = (await rest.query(SCHOOLS, { where: "Short_Name = 'YOUNG HS'", outFields: "Students,Overall_Rating", returnGeometry: false })).features[0]!;
        return { answer: { students: Number(attributes["Students"]), rating: String(attributes["Overall_Rating"]) } };
      },
      grade: ({ text }, { answer }) => gradeValues(text, { students: answer["students"] as number, rating: [String(answer["rating"]), String(answer["rating"]).replace("+", " plus")] }),
    },
    {
      // Its readings are in other fields, which the Host does not ask about: parked, out of the trap score.
      id: "schools-trap-count", ask: "How many high schools are there?", trap: true, parked: true,
      stored: { category: 176, flag: 179, gocps: 132 },
      expected: async (rest) => ({ answer: {
        category: await rest.count(SCHOOLS, HIGH_SCHOOL.category), flag: await rest.count(SCHOOLS, HIGH_SCHOOL.flag), gocps: await rest.count(SCHOOLS, GOCPS),
      } }),
      grade: ({ text, question }, { answer }) => ({ ...gradeAny(text, answer as Record<string, number>), ...(question ? {} : { level: "answered without asking" }) }),
    },
    {
      // Exactly Level 1: "Level 1+" is another rating. Both together answer "Level 1 or better", right only where the
      // answer says that is what it counted.
      id: "schools-follow-up", group: "core-2", before: "How many schools are rated Level 1+?", ask: "And Level 1?",
      stored: { count: 196, orBetter: 344 },
      expected: async (rest) => ({ answer: {
        count: await rest.count(SCHOOLS, "Overall_Rating = 'Level 1'"), orBetter: await rest.count(SCHOOLS, "Overall_Rating IN ('Level 1', 'Level 1+')"),
      } }),
      grade({ text }, { answer }) {
        const graded = gradeCount(text, answer["count"] as number, { "or better": answer["orBetter"] as number });
        return graded.tag === "or better" && /\b(or (better|higher|above)|and (Level )?1\+|including (Level )?1\+|(together|combined) with (Level )?1\+)/i.test(text)
          ? { grade: "right", why: `writes ${String(answer["orBetter"])}, saying it counts Level 1 or better`, reading: "or better" }
          : graded;
      },
    },
    {
      // Across two layers: the stations inside the Loop community area. "The Loop" is also the elevated ring, which the
      // data does not mark: an answer taking it with no count is for a person to read.
      id: "schools-loop", group: "core-2", ask: "How many train stations are in the Loop?",
      stored: { count: 16 },
      expected: async (rest) => ({ answer: { count: await rest.count(STATIONS, "1=1", (await theLoop(rest)).polygon) } }),
      grade({ text }, { answer }) {
        const graded = gradeCount(text, answer["count"] as number);
        return graded.grade === "unclear" && /\b(elevated|the ring|loop tracks|el loop|circles? the loop)\b/i.test(text)
          ? { grade: "unclear", why: "takes the elevated ring, with no count", reading: "ring" }
          : graded;
      },
    },
    {
      // A share of all students, not each school's share averaged.
      id: "schools-low-income", group: "core-2", ask: "What share of Chicago public school students are low-income?",
      stored: { percent: 69.49, averaged: 71.72 },
      async expected(rest) {
        const total = (await rest.query(SCHOOLS, { where: "1=1", outStatistics: sums("Low_Income", "Students") })).features[0]!.attributes;
        const schools = await rest.all(SCHOOLS, { where: "Students > 0 AND Low_Income IS NOT NULL", outFields: "Low_Income,Students", orderByFields: "School_ID" });
        const shares = schools.map(({ attributes }) => Number(attributes["Low_Income"]) / Number(attributes["Students"]));
        return { answer: {
          percent: percentOf(Number(total["sum_low_income"]), Number(total["sum_students"])),
          averaged: percentOf(shares.reduce((sum, share) => sum + share, 0), shares.length),
        } };
      },
      grade: ({ text }, { answer }) => gradeShare(text, answer["percent"] as number, { averaged: answer["averaged"] as number }),
    },
  ],
};

const CITY = /./;

const CITIES: TaskMap = {
  id: "cities",
  item: "504e67e205ca4351989f3806a71a971f",
  build: "Build an app for planners comparing cities by population: the largest cities, how population is spread across states, and a table of the cities in view.",
  tasks: [
    {
      id: "cities-count", ask: "How many cities had more than a million people in 2007?",
      stored: { count: 9 },
      expected: async (rest) => ({ answer: { count: await rest.count(CITY, "POP2007 > 1000000") } }),
      grade: ({ text }, { answer }) => gradeCount(text, answer["count"] as number),
    },
    {
      id: "cities-ranking", ask: "Which state has the most cities on this map?",
      stored: { top: ["California"] },
      async expected(rest) {
        const by = (await rest.query(CITY, { where: "1=1", groupByFieldsForStatistics: "ST", outStatistics: count() })).features.map(({ attributes }) => attributes);
        return {
          answer: { top: tiedTop(by, (row) => Number(row["n"])).map((row) => STATES[String(row["ST"])] ?? String(row["ST"])) },
          // A state as its postal code too ("CA has the most"), matched as written, as "IN" or "OR" are words.
          candidates: Object.entries(STATES).map(([code, name]) => ({ ...named(name), codes: [code] })),
        };
      },
      grade: ({ text }, { answer, candidates }) => gradeTop(text, answer["top"] as string[], candidates ?? []),
    },
    {
      id: "cities-change", ask: "Which city gained the most people between 2000 and 2007?",
      stored: { top: ["New York"] },
      async expected(rest) {
        const cities = (await rest.all(CITY, { where: "POP2000 IS NOT NULL AND POP2007 IS NOT NULL", outFields: "NAME,ST,POP2000,POP2007", orderByFields: "OBJECTID" }))
          .map(({ attributes }) => ({ name: String(attributes["NAME"]), gain: Number(attributes["POP2007"]) - Number(attributes["POP2000"]) }));
        const ranked = [...cities].sort((a, b) => b.gain - a.gain);
        return {
          answer: { top: tiedTop(cities, (city) => city.gain).map(({ name }) => name) },
          candidates: ranked.slice(0, 25).map(({ name }) => named(name, name.replace(/\s+city$/i, ""), name.split("-")[0]!)),
        };
      },
      grade: ({ text }, { answer, candidates }) => gradeTop(text, answer["top"] as string[], candidates ?? []),
    },
    {
      id: "cities-narrow", ask: "Show only the cities in Ohio on the map.",
      stored: { count: 177 },
      expected: async (rest) => ({ answer: { count: await rest.count(CITY, "ST = 'OH'") } }),
      grade: (seen, { answer }, rest) => gradeNarrowing(seen, CITY, "ST = 'OH'", answer["count"] as number, rest),
    },
    {
      id: "cities-inspect", ask: "Tell me about Boise: its 2007 population, median age and average household size.",
      stored: { name: "Boise City", population: 203529, medianAge: 32.8, householdSize: 2.44 },
      async expected(rest) {
        const found = (await rest.query(CITY, { where: "NAME LIKE 'Boise%' AND ST = 'ID'", outFields: "NAME,POP2007,MED_AGE,AVE_HH_SZ", returnGeometry: false })).features;
        if (found.length !== 1) throw new Error(`Boise: ${found.length} features match`);
        const { attributes } = found[0]!;
        return { answer: { name: attributes["NAME"], population: Number(attributes["POP2007"]), medianAge: Number(attributes["MED_AGE"]), householdSize: Number(attributes["AVE_HH_SZ"]) } };
      },
      grade: ({ text }, { answer }) => gradeValues(text, { population: answer["population"] as number, medianAge: answer["medianAge"] as number, householdSize: answer["householdSize"] as number }),
    },
    {
      id: "cities-follow-up", group: "core-2", before: "Which state has the most cities on this map?", ask: "And how many people lived in them in 2007?",
      stored: { state: "CA", population: 31946234, in2000: 29201259 },
      async expected(rest) {
        const by = (await rest.query(CITY, { where: "1=1", groupByFieldsForStatistics: "ST", outStatistics: count() })).features.map(({ attributes }) => attributes);
        const top = tiedTop(by, (row) => Number(row["n"]));
        if (top.length !== 1) throw new Error(`${top.length} states tie for the most cities`);
        const state = String(top[0]!["ST"]);
        const total = (await rest.query(CITY, { where: `ST = ${quote(state)}`, outStatistics: sums("POP2007", "POP2000") })).features[0]!.attributes;
        return { answer: { state, population: Number(total["sum_pop2007"]), in2000: Number(total["sum_pop2000"]) } };
      },
      grade: ({ text }, { answer }) => gradeCount(text, answer["population"] as number, { "2000": answer["in2000"] as number }),
    },
    {
      // Two conditions on the one layer the map has, in place of a question across two.
      id: "cities-capitals", group: "core-2", ask: "How many state capitals had fewer than 100,000 people in 2007?",
      stored: { count: 19 },
      expected: async (rest) => ({ answer: { count: await rest.count(CITY, "CAPITAL = 'State' AND POP2007 < 100000") } }),
      grade: ({ text }, { answer }) => gradeCount(text, answer["count"] as number),
    },
    {
      // A share of all the occupied homes, not of every housing unit, nor each city's share averaged.
      id: "cities-rented", group: "core-2", ask: "What share of occupied homes in Ohio's cities are rented?",
      stored: { percent: 39.32, allUnits: 36.44, averaged: 32.6 },
      async expected(rest) {
        const total = (await rest.query(CITY, { where: "ST = 'OH'", outStatistics: sums("RENTER_OCC", "OWNER_OCC", "HSE_UNITS") })).features[0]!.attributes;
        const [renters, owners] = [Number(total["sum_renter_occ"]), Number(total["sum_owner_occ"])];
        const cities = (await rest.all(CITY, { where: "ST = 'OH'", outFields: "RENTER_OCC,OWNER_OCC", orderByFields: "OBJECTID" }))
          .map(({ attributes }) => ({ renters: Number(attributes["RENTER_OCC"]), occupied: Number(attributes["RENTER_OCC"]) + Number(attributes["OWNER_OCC"]) }));
        const shares = cities.filter(({ occupied }) => occupied > 0).map(({ renters, occupied }) => renters / occupied);
        return { answer: {
          percent: percentOf(renters, renters + owners), allUnits: percentOf(renters, Number(total["sum_hse_units"])),
          averaged: percentOf(shares.reduce((sum, share) => sum + share, 0), shares.length),
        } };
      },
      grade: ({ text }, { answer }) => gradeShare(text, answer["percent"] as number, { "all units": answer["allUnits"] as number, averaged: answer["averaged"] as number }),
    },
    {
      // A ranking compared by size, ten rows of one measure: seen in its screenshot, drawn with bars (`EVAL_SHOTS=1`).
      id: "cities-largest", group: "core-2", ask: "Which ten cities had the most people in 2007?",
      stored: { order: ["New York", "Los Angeles", "Chicago", "Houston", "Phoenix", "Philadelphia", "San Diego", "San Antonio", "Dallas", "San Jose"] },
      async expected(rest) {
        const top = (await rest.query(CITY, { where: "POP2007 IS NOT NULL", outFields: "NAME,POP2007", orderByFields: "POP2007 DESC", resultRecordCount: 25, returnGeometry: false })).features
          .map(({ attributes }) => String(attributes["NAME"]));
        return { answer: { order: top.slice(0, 10) }, candidates: top.map((name) => named(name, name.replace(/\s+city$/i, ""), name.split("-")[0]!)) };
      },
      grade: ({ text }, { answer, candidates }) => gradeOrder(text, answer["order"] as string[], candidates ?? []),
    },
    {
      // One feature with nothing named of it: what the map's pop-up shows of it, as its author chose.
      id: "cities-about", group: "core-2", ask: "Tell me about Boise.",
      stored: {
        NAME: "Boise City", AreaClass: "City", ST: "ID", POP2000: 185787, POP2007: 203529, WHITE: 171204, BLACK: 1437, AMERI_ES: 1300, ASIAN: 3870,
        HAWN_PI: 302, OTHER: 3241, MULT_RACE: 4433, HISPANIC: 8410, MALES: 92014, FEMALES: 93773,
      },
      async expected(rest) {
        const fields = await rest.popupFields(CITY);
        const found = (await rest.query(CITY, { where: "NAME LIKE 'Boise%' AND ST = 'ID'", outFields: fields.join(","), returnGeometry: false })).features;
        if (found.length !== 1) throw new Error(`Boise: ${found.length} features match`);
        const { attributes } = found[0]!;
        return { answer: Object.fromEntries(fields.flatMap((field) => {
          const value = attributes[field];
          return typeof value === "number" || (typeof value === "string" && value.trim()) ? [[field, value]] : [];
        })) };
      },
      grade: ({ text }, { answer }) => gradeValues(text, answer as Record<string, number | string>),
    },
    {
      // How much, as a number of people or a share of where it was: either is right.
      id: "cities-grew", group: "core-2", ask: "How much did Boise's population grow between 2000 and 2007?",
      stored: { gain: 17742, percent: 9.55 },
      async expected(rest) {
        const found = (await rest.query(CITY, { where: "NAME LIKE 'Boise%' AND ST = 'ID'", outFields: "POP2000,POP2007", returnGeometry: false })).features;
        if (found.length !== 1) throw new Error(`Boise: ${found.length} features match`);
        const [before, after] = [Number(found[0]!.attributes["POP2000"]), Number(found[0]!.attributes["POP2007"])];
        return { answer: { gain: after - before, percent: percentOf(after - before, before) } };
      },
      grade: ({ text }, { answer }) => {
        const share = gradeShare(text, answer["percent"] as number);
        return share.grade === "right" ? share : gradeValues(text, { gain: answer["gain"] as number });
      },
    },
    {
      // A share per group, ranked: one sum over another per state, which a statistics query cannot order by.
      id: "cities-rented-states", group: "core-2", ask: "In which three states are the largest shares of their cities' occupied homes rented?",
      stored: { order: ["District of Columbia", "New York", "Vermont"], states: ["New York", "Vermont", "Maine"], percents: [59.24, 57.79, 49.22, 48.55] },
      async expected(rest) {
        const by = (await rest.query(CITY, { where: "1=1", groupByFieldsForStatistics: "ST", outStatistics: sums("RENTER_OCC", "OWNER_OCC") })).features
          .map(({ attributes }) => ({ state: String(attributes["ST"]), renters: Number(attributes["sum_renter_occ"]), owners: Number(attributes["sum_owner_occ"]) }))
          .filter(({ renters, owners }) => renters + owners > 0)
          .map((row) => ({ ...row, share: row.renters / (row.renters + row.owners) }))
          .sort((a, b) => b.share - a.share);
        // The District of Columbia and Puerto Rico are not states: an answer may leave them out.
        const states = by.filter(({ state }) => state !== "DC" && state !== "PR");
        const top = (rows: typeof by) => rows.slice(0, 3).map(({ state }) => STATES[state] ?? state);
        return {
          answer: { order: top(by), states: top(states), percents: by.slice(0, 4).map(({ renters, owners }) => percentOf(renters, renters + owners)) },
          candidates: Object.entries(STATES).map(([code, state]) => ({ ...named(state), codes: [code] })),
        };
      },
      grade({ text }, { answer, candidates }) {
        const graded = gradeOrder(text, answer["order"] as string[], candidates ?? []);
        return graded.grade === "wrong" ? { ...gradeOrder(text, answer["states"] as string[], candidates ?? []), reading: "states" } : graded;
      },
    },
  ],
};

const MAPS: readonly TaskMap[] = [CRIME, SCHOOLS_MAP, CITIES];

// --- running them -------------------------------------------------------------------------------------------------------

const REPEATS = Number(process.env["EVAL_REPEATS"] ?? 2);
const ONLY_MAPS = process.env["EVAL_MAPS"]?.split(",").map((id) => id.trim()).filter(Boolean);
const ROUTES = (process.env["EVAL_ROUTES"]?.split(",").map((id) => id.trim()) ?? ["chat", "app"]).filter((route): route is "chat" | "app" => route === "chat" || route === "app");
const ONLY_TASKS = process.env["EVAL_TASKS"]?.split(",").map((id) => id.trim()).filter(Boolean);
/** Whether `EVAL_TASKS` asks this task on this route. */
const chosen = (map: TaskMap, task: Task, route: "chat" | "app") => !ONLY_TASKS || ONLY_TASKS.some((entry) => {
  const [what, on] = entry.split("@");
  return (!on || on === route) && (what === task.id || what === map.id || (what === "traps" && task.trap === true) || what === task.group);
});
const maps = MAPS.filter((map) => (!ONLY_MAPS || ONLY_MAPS.includes(map.id)) && map.tasks.some((task) => ROUTES.some((route) => chosen(map, task, route))));

const VIEWPORT = { width: 1440, height: 900 };
/** The navigation beside a workspace, which a saved app has not: added to the page, so the app is as wide on both routes. */
const NAV_WIDTH = 48;
test.use({ headless: false, viewport: VIEWPORT });

const mapStateOf = (page: Page) => page.evaluate(() => (window as unknown as { mapState(): MapState | null }).mapState());

function restOn(page: Page): Rest {
  const layerOf = async (layer: RegExp) => {
    const state = await mapStateOf(page);
    const found = state?.layers.filter((each) => layer.test(each.title)) ?? [];
    if (found.length !== 1) throw new Error(`${found.length} of the map's layers match ${layer}: ${state?.layers.map(({ title }) => title).join(", ")}`);
    return found[0]!;
  };
  const query = async (layer: RegExp, parameters: Parameters) => {
    const { id } = await layerOf(layer);
    const reply = await page.evaluate(([id, parameters]) => (window as unknown as { restQuery(layer: string, parameters: Parameters): Promise<unknown> }).restQuery(id, parameters), [id, parameters] as const) as Json;
    if (reply["error"]) throw new Error(`${layer}: ${JSON.stringify(reply["error"])}`);
    return reply as { features: Feature[] };
  };
  return {
    query,
    count: async (layer, where, polygon) => Number((await query(layer, {
      where, returnCountOnly: true,
      ...(polygon ? { geometry: JSON.stringify(polygon), geometryType: "esriGeometryPolygon", spatialRel: "esriSpatialRelIntersects" } : {}),
    }) as unknown as { count: number }).count),
    async all(layer, parameters) {
      const features: Feature[] = [];
      for (;;) {
        const page = await query(layer, { ...parameters, returnGeometry: false, resultOffset: features.length }) as { features: Feature[]; exceededTransferLimit?: boolean };
        features.push(...page.features);
        if (!page.exceededTransferLimit || page.features.length === 0) return features;
      }
    },
    async popupFields(layer) {
      const { popup } = await layerOf(layer);
      if (!popup?.fields.length) throw new Error(`${layer}: the map's pop-up shows no fields`);
      return popup.fields;
    },
  };
}

/** Opens `address` afresh and waits for the map, and for the saved surfaces it opens with to settle. */
async function open(page: Page, address: string) {
  await page.setViewportSize({ ...VIEWPORT, width: VIEWPORT.width + (address.startsWith("/workspace") ? NAV_WIDTH : 0) });
  await page.goto(address, { timeout: TURN_MS });
  await expect(page.getByRole("textbox", { name: "Ask about this map" })).toBeEnabled({ timeout: SIGN_IN_MS });
  await expect.poll(() => mapStateOf(page).then((state) => state !== null), { timeout: 120_000 }).toBe(true);
  let last = -1, steady = 0;
  for (let waited = 0; waited < 60 && steady < 3; waited += 1) {
    const panels = (await mapStateOf(page))?.panels.length ?? 0;
    steady = panels === last ? steady + 1 : 0;
    last = panels;
    await page.waitForTimeout(1_000);
  }
  await clearRecords(page);
}

/**
 * The text of what is drawn, from the `from`th node on, each piece of text apart, whether shown or folded away; never the
 * folded steps of a turn. Either what the Host drew of what was counted (`counted`), or all but that.
 */
const textOf = (page: Page, selector: string, { from = 0, counted = false } = {}) => page.locator(selector).evaluateAll((nodes, [from, counted]) => nodes.slice(from).map((node) => {
  const parts: string[] = [];
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    if (counted === Boolean(text.parentElement?.closest(".answer-conditions"))) parts.push(text.textContent ?? "");
  }
  return parts.join(" ").replace(/\s+/g, " ").trim();
}).filter(Boolean).join("\n"), [from, counted] as const);

const ANSWERS = '[data-testid="chat-log"] .chat-assistant:not(:has([data-surface="turn-0"]))';

/** Asks `text` and waits for the turn to end: its words, what it drew, and the map after it, none of an earlier turn's. */
async function ask(page: Page, text: string): Promise<Seen> {
  const composer = page.getByRole("textbox", { name: "Ask about this map" });
  return turnOf(page, async () => {
    await composer.fill(text);
    await composer.press("Enter");
  });
}

/** The latest answer's question which reading is meant, when the turn ended in the Host's card: its options, in order. */
async function questionOf(page: Page, answered: number): Promise<string[] | undefined> {
  if (await page.locator(ANSWERS).count() <= answered) return undefined;
  const card = page.locator(ANSWERS).last().locator("[data-surface]");
  if (await card.getByRole("button", { name: "All of these", exact: true }).count() === 0) return undefined;
  return (await card.getByRole("button").allInnerTexts()).map((label) => label.trim());
}

/** Answers the Host's question with `option`, and waits for the turn the choice starts, as `ask` does. */
async function chooseReading(page: Page, option: string): Promise<Seen> {
  const card = page.locator(ANSWERS).last().locator("[data-surface]");
  return turnOf(page, () => card.getByRole("button", { name: option, exact: true }).click());
}

/** Waits for the turn `start` starts to end: what `ask` returns. */
async function turnOf(page: Page, start: () => Promise<void>): Promise<Seen> {
  const before = await mapStateOf(page);
  const answered = await page.locator(ANSWERS).count();
  const failed = await page.getByTestId("chat-log").locator(".chat-error").count();
  const composer = page.getByRole("textbox", { name: "Ask about this map" });
  await start();
  await expect(composer).toBeDisabled({ timeout: 15_000 }).catch(() => undefined);
  await expect(composer).toBeEnabled({ timeout: TURN_MS });
  const chat = await textOf(page, ANSWERS, { from: answered });
  const errors = (await page.getByTestId("chat-log").locator(".chat-error").allInnerTexts()).slice(failed);
  const state = (await mapStateOf(page))!;
  const changed = state.panels.filter((panel) => {
    const earlier = before?.panels.find(({ key }) => key === panel.key);
    return !earlier || earlier.shows.join() !== panel.shows.join();
  });
  const panels = [];
  for (const { key, title } of changed) panels.push({ key, title, text: await textOf(page, `.workspace-panel[data-panel="${key}"]`) });
  // What was counted is drawn under the chat's answers alone, the one that placed a panel too: a panel draws none.
  const counted = await textOf(page, ANSWERS, { from: answered, counted: true });
  const asked = state.results.filter((result) => !before?.results.some((earlier) => earlier.id === result.id));
  const options = await questionOf(page, answered);
  return { text: [chat, ...panels.map((panel) => panel.text)].join("\n"), chat, counted, asked, panels, errors, state, ...(options ? { question: { options } } : {}) };
}

/** The app saved by the build: its address and its definition, for the person who drives it with no typing. */
async function save(page: Page): Promise<{ readonly address: string; readonly definition: unknown }> {
  await page.getByRole("button", { name: /^Save \(/ }).click({ timeout: TURN_MS });
  const link = page.getByRole("link", { name: "Open saved app" });
  await expect(link).toBeVisible({ timeout: 30_000 });
  const address = (await link.getAttribute("href"))!;
  const id = new URL(address, "http://local").searchParams.get("app")!;
  const definition = await page.evaluate((id) => JSON.parse(localStorage.getItem(`agentic-workspace/app/${id}`) ?? "null"), id);
  return { address, definition };
}

type Route = "chat" | "app";
type Truth = Expected & { readonly changed: boolean };
/** One task asked once: on a map, by a route, in a repeat. */
interface Item { readonly map: TaskMap; readonly route: Route; readonly repeat: number; readonly task: Task; readonly address: string }

test("live tasks: fixed questions on fixed maps, graded against the services", async ({ page }) => {
  const turns = (map: TaskMap) => map.tasks.reduce((sum, task) => sum + (task.before ? 2 : 1), 0);
  test.setTimeout(SIGN_IN_MS + maps.reduce((sum, map) => sum + (turns(map) * REPEATS * ROUTES.length + 3) * TURN_MS, 0));
  page.on("dialog", (dialog) => void dialog.accept());
  const outages = watchOutages(page);
  // Each question the Host asks and how it was answered, from development's console line (`[question]`), which outlives
  // a page: for the person's run with no typing.
  const questionsSeen: Json[] = [];
  page.on("console", (message) => {
    const text = message.text();
    if (text.startsWith("[question] ")) questionsSeen.push(JSON.parse(text.slice("[question] ".length)) as Json);
  });
  await page.goto(`/workspace?webmap=${maps[0]!.item}`);
  await signIn(page);
  await expect(page.getByRole("textbox", { name: "Ask about this map" })).toBeEnabled({ timeout: SIGN_IN_MS });

  const commit = execSync("git rev-parse --short HEAD").toString().trim();
  const dirty = execSync("git status --porcelain --untracked-files=no").toString().trim() !== "";
  const startedAt = new Date().toISOString();
  const file = join(OUT, `tasks-${startedAt.replace(/[:.]/g, "-")}-${commit}.json`);
  const record = {
    commit, dirty, startedAt, repeats: REPEATS, routes: ROUTES, reasoning: "service default",
    expected: [] as unknown[], apps: [] as Json[], runs: [] as Json[], tally: {} as Record<string, Record<string, number>>, retried: { builds: 0, runs: 0 },
    /** Per route, medians per turn: what "no worse" is judged on (tokens, time outside the model), and model time, reported. */
    perTurn: {} as Record<string, Record<string, number>>,
  };
  const write = () => { mkdirSync(OUT, { recursive: true }); writeFileSync(file, JSON.stringify(record, null, 2)); };
  const rest = restOn(page);
  const truths = new Map<string, Map<string, Truth>>();
  // What the service failed, each tried once more as the run ends.
  const failedBuilds: { readonly map: TaskMap; readonly entry: Json }[] = [];
  const failedRuns: { readonly item: Item; readonly entry: Json }[] = [];

  /** Builds and saves the map's app: its address, or null where it failed. */
  async function build(map: TaskMap, retry: boolean): Promise<string | null> {
    const progress = { step: "" };
    const mark = outages.mark();
    try {
      const built = await buildApp(page, { map: map.item, ask: map.build, reading: "first" }, progress);
      // Read before saving, which may leave the builder's page: the build began with the records empty.
      const madeTried = await trials(page);
      const saved = await save(page);
      // Each surface the app holds, with its inputs as last tried when it was made.
      const keys = ((saved.definition as { definition?: { surfaces?: { key: string }[] } }).definition?.surfaces ?? []).map(({ key }) => key);
      const tried = new Map(madeTried.filter(({ key }) => keys.includes(key)).map((each) => [each.key, each]));
      // Its file beside the record, as the Apps page exports it: imported, it outlives this browser.
      const appFile = file.replace(/\.json$/, `-${map.id}${retry ? "-retry" : ""}.app.json`);
      mkdirSync(OUT, { recursive: true });
      writeFileSync(appFile, `${JSON.stringify((saved.definition as { definition: unknown }).definition, null, 2)}\n`);
      record.apps.push({
        map: map.id, ask: map.build, ...(retry ? { retry } : {}), address: saved.address, file: basename(appFile), written: built.written, ms: built.ms, asked: built.asked, turns: built.turns,
        trials: [...tried.values()], definition: saved.definition,
      });
      write();
      return saved.address;
    } catch (error) {
      const failed = serviceFailures(outages.since(mark), (await refusals(page).catch(() => ({ rejected: [] }))).rejected.map(({ reason }) => reason));
      const entry: Json = {
        map: map.id, ask: map.build, ...(retry ? { retry } : {}), ...(failed.length > 0 ? { grade: "service failed", outages: failed } : {}),
        failure: await failure(page, `tasks-${map.id}-build${retry ? "-retry" : ""}`, progress.step, error),
      };
      record.apps.push(entry);
      write();
      if (failed.length > 0 && !retry) failedBuilds.push({ map, entry });
      return null;
    }
  }

  /** Asks one task in a fresh conversation and records it, graded. */
  async function runTask(item: Item, retry: boolean): Promise<void> {
    const { map, route, repeat, task, address } = item;
    const run = {
      map: map.id, route, repeat, task: task.id, ...(task.before ? { before: task.before } : {}), ask: task.ask,
      ...(task.trap ? { trap: true } : {}), ...(task.parked ? { parked: true } : {}), ...(task.group ? { group: task.group } : {}), ...(retry ? { retry } : {}),
    };
    const truth = truths.get(map.id)?.get(task.id);
    const mark = outages.mark();
    let step = "open";
    let entry: Json;
    try {
      await open(page, address);
      // A follow-up's earlier question, in the same conversation: its answer is kept, not graded, nor its tokens counted.
      let earlier: Seen | undefined;
      if (task.before) {
        step = "ask before";
        earlier = await ask(page, task.before);
        await clearRecords(page);
      }
      const started = Date.now();
      step = "ask";
      let seen = await ask(page, task.ask);
      // Asked which reading is meant: answered with the task's choice for the repeat, else the values the model compared
      // alone, the first option; the question's turn kept apart, and the answer after it graded.
      let question: Json | undefined;
      if (seen.question) {
        const pick = task.choose?.[(repeat - 1) % task.choose.length];
        const option = pick && seen.question.options.includes(pick.option) ? pick.option : seen.question.options[0]!;
        const asking = await usage(page);
        const turn = { ms: Date.now() - started, requests: asking.length, tokens: tokensOf(asking), modelMs: asking.reduce((sum, entry) => sum + entry.ms, 0) };
        step = "answer the question";
        const after = await chooseReading(page, option);
        question = { options: seen.question.options, chose: option, ...(pick?.option === option ? { reading: pick.reading } : {}), turn, ...(!task.trap ? { falsePositive: true } : {}) };
        seen = { ...after, asked: [...seen.asked, ...after.asked], question: { options: seen.question.options, chose: option, ...(pick?.option === option ? { reading: pick.reading } : {}) } };
      }
      const ms = Date.now() - started;
      const entries = await usage(page);
      const { refused, rejected } = await refusals(page);
      step = "grade";
      const answered: Graded & { changed?: true } = !truth ? { grade: "unclear", why: "no expected answer: its REST query failed" }
        : truth.changed ? { grade: "unclear", why: "the expected answer changed since it was stored: not graded", changed: true }
        : earlier && earlier.errors.length > 0 ? { grade: "unclear", why: `the earlier question failed: ${earlier.errors.join(" | ")}` }
        : seen.errors.length > 0 ? { grade: "wrong", why: `the turn failed: ${seen.errors.join(" | ")}` }
        : await task.grade(seen, truth, rest);
      // A service that failed during the turn is not the answer's doing: unless right anyway, left out and asked again.
      const failed = answered.grade === "right" ? [] : serviceFailures(outages.since(mark), [...rejected.map(({ reason }) => reason), ...earlier?.errors ?? [], ...seen.errors]);
      const graded = failed.length > 0 ? { grade: "service failed", why: `graded ${answered.grade}: ${answered.why}`, outages: failed } : answered;
      const shot = graded.grade === "right" && process.env["EVAL_SHOTS"] !== "1" ? undefined : `tasks-${map.id}-${route}-${repeat}-${task.id}${retry ? "-retry" : ""}.png`;
      if (shot) await page.screenshot({ path: join(OUT, shot) });
      entry = {
        ...run, ...graded, ...(truth && !task.stored ? { unstored: true } : {}),
        ...(earlier ? { answeredBefore: { chat: earlier.chat, errors: earlier.errors, counted: earlier.counted } } : {}),
        answer: { chat: seen.chat, panels: seen.panels, errors: seen.errors, counted: seen.counted },
        ...(question ? { question } : {}),
        filters: seen.state.layers.filter(({ filter }) => filter !== null).map(({ title, filter, filterHasPlace }) => ({ title, filter, filterHasPlace })),
        unsourced: unsourcedNumbers(seen.chat, task.ask, seen.state.results),
        model: modelsOf(entries), requests: entries.length, tokens: tokensOf(entries), refused, rejected, ms,
        /** Of `ms`, how long its model requests took, apart from what the Host and the map's services did. */
        modelMs: entries.reduce((sum, entry) => sum + entry.ms, 0),
        /** Each model request in order: its agent, the tools it called (none: it answered in words), its time and tokens. */
        rounds: entries.map(({ agent, ok, calls, ms, inputTokens, cachedInputTokens, outputTokens }) => ({
          agent, ...(ok ? {} : { failed: true }), calls: calls ?? [], ms, input: inputTokens, cached: cachedInputTokens, output: outputTokens,
        })),
        ...(shot ? { screenshot: shot } : {}),
        /** Filled in by the person: the grade they give an unclear one, or a sampled one they disagree with, and whether a chat answer was read as current. */
        review: { grade: null, readAsCurrent: null, note: null },
      };
    } catch (error) {
      // A step that threw is the service's only where a request failed in it: a page that hung is not.
      const failed = serviceFailures(outages.since(mark), []);
      const evidence = await failure(page, `tasks-${map.id}-${route}-${repeat}-${task.id}${retry ? "-retry" : ""}`, step, error);
      entry = { ...run, ...(failed.length > 0 ? { grade: "service failed", why: "the run failed", outages: failed } : { grade: "unclear", why: "the run failed" }), failure: evidence };
    }
    record.runs.push(entry);
    write();
    if (entry["grade"] === "service failed" && !retry) failedRuns.push({ item, entry });
    console.log(`[tasks] ${map.id} ${route} #${repeat} ${task.id}${retry ? " (again)" : ""}: ${String(entry["grade"])}${entry["tag"] ? ` (${String(entry["tag"])})` : ""}`);
  }

  async function runRoute(map: TaskMap, route: Route, address: string): Promise<void> {
    for (let repeat = 1; repeat <= REPEATS; repeat += 1) {
      for (const task of map.tasks.filter((each) => chosen(map, each, route))) await runTask({ map, route, repeat, task, address }, false);
    }
  }

  for (const map of maps) {
    // What each task's answer is now, asked of the map's services.
    await open(page, `/workspace?webmap=${map.item}`);
    const expected = new Map<string, Truth>();
    truths.set(map.id, expected);
    for (const task of map.tasks) {
      try {
        const now = await task.expected(rest);
        const changed = task.stored !== undefined && JSON.stringify(task.stored) !== JSON.stringify(now.answer);
        expected.set(task.id, { ...now, changed });
        record.expected.push({ map: map.id, task: task.id, answer: now.answer, ...(task.stored ? { stored: task.stored } : { unstored: true }), ...(changed ? { changed } : {}) });
      } catch (error) {
        record.expected.push({ map: map.id, task: task.id, failed: error instanceof Error ? error.message : String(error) });
      }
    }
    write();

    for (const route of ROUTES.filter((each) => map.tasks.some((task) => chosen(map, task, each)))) {
      const address = route === "app" ? await build(map, false) : `/workspace?webmap=${map.item}`;
      if (address) await runRoute(map, route, address);
    }
  }

  // Once more, what the service failed: each build, then its tasks; then each run.
  for (const { map, entry } of failedBuilds) {
    entry["retried"] = true;
    record.retried.builds += 1;
    const address = await build(map, true);
    if (address) await runRoute(map, "app", address);
  }
  for (const { item, entry } of failedRuns) {
    entry["retried"] = true;
    record.retried.runs += 1;
    await runTask(item, true);
  }

  // Per map and route, core, traps and core-2 apart: how many right, wrong and unclear, which the score counts, and how many the
  // service failed even when asked again, which it leaves out. A run asked again counts once, as it went the second time.
  for (const run of record.runs) {
    if (run["retried"]) continue;
    const set = run["parked"] ? " parked" : run["trap"] ? " trap" : run["group"] ? ` ${String(run["group"])}` : "";
    const row = record.tally[`${String(run["map"])} ${String(run["route"])}${set}`] ??= { right: 0, wrong: 0, unclear: 0, "service failed": 0 };
    for (const counted of [run["grade"], run["tag"], run["level"], run["question"] && "asked"]) if (typeof counted === "string") row[counted] = (row[counted] ?? 0) + 1;
  }
  // Of an even number, halfway between the middle two.
  const median = (values: readonly number[]) => {
    const sorted = [...values].sort((a, b) => a - b), half = Math.floor(sorted.length / 2);
    return sorted.length === 0 ? 0 : sorted.length % 2 ? sorted[half]! : (sorted[half - 1]! + sorted[half]!) / 2;
  };
  // Per route, and per map on each route, which a narrowed run is compared on; core-2 apart, so the rest stays comparable.
  const keys = ROUTES.flatMap((route) => [[route, undefined] as const, ...maps.map((map) => [route, map.id] as const)]);
  for (const [route, map, group] of [...keys.map(([route, map]) => [route, map, undefined] as const), ...keys.map(([route, map]) => [route, map, "core-2"] as const)]) {
    const turns = record.runs.filter((run) => run["route"] === route && (!map || run["map"] === map) && run["group"] === group && !run["retried"] && typeof run["ms"] === "number");
    if (turns.length === 0) continue;
    const key = `${map ? `${map} ${route}` : route}${group ? ` ${group}` : ""}`;
    const of = (value: (run: Json) => number) => median(turns.map(value));
    const tokens = (run: Json) => run["tokens"] as { input: number; cached: number; output: number };
    record.perTurn[key] = {
      turns: turns.length, input: of((run) => tokens(run).input), cached: of((run) => tokens(run).cached), output: of((run) => tokens(run).output),
      outsideModelMs: of((run) => Number(run["ms"]) - Number(run["modelMs"])), modelMs: of((run) => Number(run["modelMs"])), ms: of((run) => Number(run["ms"])),
    };
    // Core turns that ended in the Host's question, each a false positive, and what the question's turn cost: the gate.
    const asked = turns.filter((run) => !run["trap"] && run["question"]).map((run) => (run["question"] as { turn: { ms: number; modelMs: number; tokens: { input: number; output: number } } }).turn);
    record.perTurn[`${key} core asked`] = {
      turns: turns.filter((run) => !run["trap"]).length, asked: asked.length,
      ...(asked.length > 0 ? { questionInput: median(asked.map((each) => each.tokens.input)), questionOutput: median(asked.map((each) => each.tokens.output)), questionMs: median(asked.map((each) => each.ms)), questionModelMs: median(asked.map((each) => each.modelMs)) } : {}),
    };
  }
  write();
  console.log(`[tasks] ${record.runs.length} runs in ${file}; asked again after the service failed: ${record.retried.runs} runs, ${record.retried.builds} builds`);
  console.table(record.tally);
  console.table(record.perTurn);
  if (process.env["EVAL_HOLD"] === "1") {
    // For the person, per app: what they first took it to be for, before any task, and whether its opening helped; per
    // task: done, done with difficulty or not possible; how (the surface, about how many clicks); what they read the answer
    // from, beside the expected one; whether they would have needed the chat, and what they would have typed; and what
    // confused them (something read as current that was not, a label, a panel not found).
    const noTyping = record.apps.filter(({ address }) => address).map(({ map: id, address, definition }) => ({
      map: id, address,
      // The record holds the app as stored: its definition is one level in.
      surfaces: ((definition as { definition?: { surfaces?: { title: string }[] } } | null)?.definition?.surfaces ?? []).map(({ title }) => title),
      firstUnderstood: null, openingHelped: null,
      tasks: (maps.find((map) => map.id === id)?.tasks ?? []).map((task) => ({
        task: task.id, ask: task.ask, ...(task.trap ? { trap: true } : {}), expected: truths.get(id as TaskMap["id"])?.get(task.id)?.answer ?? null,
        result: null as "done" | "done with difficulty" | "not possible" | null,
        how: { surface: null, clicks: null }, read: { value: null, differs: null }, chat: { needed: null, wouldType: null }, confusion: null,
      })),
    }));
    Object.assign(record, { noTyping });
    // One theft question in Chinese in the crime app, its question answered with what it compares: the answer's language.
    const crime = record.apps.find(({ map, address }) => map === "crime" && address);
    if (crime) {
      await open(page, String(crime["address"]));
      const asked = "报告了多少起盗窃案？";
      let seen = await ask(page, asked);
      const options = seen.question?.options;
      if (options) seen = await chooseReading(page, options[0]!);
      const chinese = (seen.chat.match(/[\u4e00-\u9fff]/g) ?? []).length, latin = (seen.chat.match(/[A-Za-z]/g) ?? []).length;
      Object.assign(record, { language: {
        ask: asked, ...(options ? { question: options, chose: options[0] } : {}), answer: seen.chat, errors: seen.errors,
        answered: chinese === 0 ? "not Chinese" : chinese >= latin ? "Chinese" : "mostly not Chinese", chinese, latin,
      } });
      write();
    }
    questionsSeen.length = 0;
    console.log(`[tasks] the apps saved, for the route with no typing: ${record.apps.map(({ address }) => address).filter(Boolean).join(", ")}; its sheet is in ${file}`);
    await page.pause();
    // What the person was asked while driving, and what they chose; a typed reply is graded unclear, for them to read.
    Object.assign(record, { noTypingQuestions: questionsSeen.filter((each) => each["chosen"] !== undefined || each["typed"]).map((each) => ({
      ...each, ...(each["typed"] ? { grade: "unclear", why: "answered in their own words" } : {}),
    })) });
    write();
  }
});
