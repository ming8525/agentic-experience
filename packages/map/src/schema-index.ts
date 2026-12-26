/**
 * Which layers and fields a turn's model gets to see.
 *
 * A web map's schema is the model's input — it cannot query a field it has
 * not been told exists — and a real one may not fit: two layers of 156
 * demographic fields each made 23k characters. Experience Builder answers that
 * with generated field descriptions and embeddings, ranking what is relevant
 * to each question; that needs a service and stored vectors. Here the model
 * looks fields up itself, by words of what they mean (`describeLayer`'s
 * search), so a ranking index could sit behind that later.
 *
 * Each layer is given in the fullest form that fits, the layer taking the most
 * giving up a form first: whole (types, names, descriptions, codes); its fields' names with
 * what they mean; or an outline — how many fields, and the words they are
 * named by — whose fields are found by search. What a field means is never
 * dropped while its name is kept: a name like DP03_0062E alone is a field the
 * model can only guess at. A layer not given whole is described before it is
 * used, which the session enforces. A schema whose outlines do not fit either
 * is refused.
 */
import type { FieldInfo, LayerInfo } from "./port.js";

export interface SchemaIndex {
  /** The schema text for a turn. Sees the question so a ranking index can use it. */
  describe(question: string): Promise<string>;
  /** Layers not given whole: each is described (`describeLayer`) before it is used. */
  readonly describeFirst: readonly string[];
}

/** Characters of schema text a turn will carry inline. */
export const INLINE_SCHEMA_LIMIT = 16_000;

/**
 * Characters one `describeLayer` reply may hold (~1400 tokens): a reply reaches
 * the model whole, so a layer larger than this is described by a search of
 * what its fields mean, not all at once.
 */
export const DESCRIBE_LIMIT = 5_500;

function describeField(field: FieldInfo): string {
  const names = [field.alias, field.label].filter(Boolean).map((name) => `"${name}"`).join(" / ");
  const codes = field.codes?.length
    ? ` — coded: ${field.codes.map((entry) => `${JSON.stringify(entry.code)}=${entry.name}`).join(", ")}`
    : "";
  return `    ${field.name}${names ? ` ${names}` : ""}: ${field.type}${field.description ? ` — ${JSON.stringify(field.description)}` : ""}${codes}`;
}

function layerHeader(layer: LayerInfo): string[] {
  const calculated = layer.outFieldExpressions
    ? "; outFields may also hold SQL expressions"
    : "; outFields holds fields only: a value per feature is a statistic over an expression, grouped by the object id field";
  return [
    `  layer "${layer.id}" — ${layer.title} (${layer.geometryType}; object id field ${layer.objectIdField}${calculated})`,
    // Said so a count is read rightly; every query is already within it.
    ...(layer.scope ? [`    The map keeps only features where ${layer.scope}; every query, count and filter is within them. This is the layer as`
      + " the map defines it, not a filter: mention it only when it explains an answer."] : []),
    ...(layer.popup ? [popupLine(layer.popup)] : []),
    ...(layer.attachments ? ["    Its features may have files attached, such as photos: it holds attachments."] : []),
  ];
}

/** What a map's user sees of a feature, as the map's author chose: the details to show of one where a question names none. */
function popupLine(popup: NonNullable<LayerInfo["popup"]>): string {
  const title = popup.title ? `titles a feature ${JSON.stringify(popup.title)}, each {field} its value, and ` : "";
  const fields = popup.fields.length > 0
    ? `shows these fields, in order: ${popup.fields.join(", ")}. Asked about a feature with nothing named of it, show these, as the map's user sees it`
    : "shows no fields";
  return `    Its pop-up ${title}${fields}.`;
}

const described = (layer: LayerInfo) => layer.fields.filter((field) => field.type !== "oid");

/** A layer with its fields in full, or only those named. */
export function describeLayer(layer: LayerInfo, fields?: readonly FieldInfo[]): string {
  return [...layerHeader(layer), ...(fields ?? described(layer)).map(describeField)].join("\n");
}

/** What a field is called: its name, and what the service and the map name it. */
function namedField(field: FieldInfo): string {
  const names = [field.alias, field.label].filter(Boolean).map((name) => `"${name}"`).join(" / ");
  return names ? `${field.name} ${names}` : field.name;
}

function namesLayer(layer: LayerInfo): string {
  return [...layerHeader(layer), `    fields, by name and what they mean (describe them for types and coded values): ${described(layer).map(namedField).join(", ")}`].join("\n");
}

/** Words too common to say what a field means. */
const COMMON_WORDS = new Set(["a", "an", "and", "as", "at", "by", "for", "from", "in", "of", "on", "or", "the", "to", "with", "per", "all", "total", "number", "count", "estimate"]);
/** Words an outline names, most frequent first. */
const OUTLINE_WORDS = 40;

/** A text's words, in lower case: runs of letters or digits. */
export function wordsOf(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** The words of what a field means — not its name, which a code would fill with noise. */
function meaningWords(field: FieldInfo): string[] {
  return [field.alias, field.label, field.description, ...(field.codes ?? []).map((entry) => entry.name)]
    .flatMap((text) => (text ? wordsOf(text) : []));
}

function outlineLayer(layer: LayerInfo): string {
  const words = fieldWords(layer);
  return [...layerHeader(layer),
    `    ${described(layer).length} fields, too many to list: find the ones a question needs with describeLayer's search, by words of what they mean.`
    + (words.length > 0 ? ` Words its fields are named by: ${words.join(", ")}.` : " Its fields name nothing but themselves: search by name.")].join("\n");
}

type Form = "whole" | "names" | "outline";
const FORMS: Record<Form, (layer: LayerInfo) => string> = { whole: describeLayer, names: namesLayer, outline: outlineLayer };

/**
 * The schema text a turn carries: each layer in the fullest form that fits,
 * the largest given up first; refused when every layer's outline does not fit.
 */
export interface Schema {
  readonly text: string;
  /** Layers not given whole, described before they are used. */
  readonly describeFirst: readonly string[];
  /** Of those, the ones given only as an outline, whose fields are found by search. */
  readonly outlined: readonly string[];
}

export function schemaOf(layers: readonly LayerInfo[], limit = INLINE_SCHEMA_LIMIT): Schema {
  const forms = new Map<LayerInfo, Form>(layers.map((layer) => [layer, "whole"]));
  const rendered = new Map<string, string>();
  const formOf = (layer: LayerInfo) => {
    const form = forms.get(layer)!;
    const key = `${layers.indexOf(layer)}:${form}`;
    if (!rendered.has(key)) rendered.set(key, FORMS[form](layer));
    return rendered.get(key)!;
  };
  const text = () => {
    const partial = [...forms.values()].some((form) => form !== "whole");
    return [
      partial
        ? "Layers in this map. Those given whole can be queried at once. The others are too large to give whole: before a query or"
          + " filter uses one, call describeLayer for it — the fields it needs by name, or a search by words of what they mean."
        : "Layers in this map, with their fields:",
      ...layers.map(formOf),
    ].join("\n");
  };
  const NEXT = { whole: "names", names: "outline" } as const;
  while (text().length > limit) {
    // The layer that takes the most now gives up one form, so a small layer keeps its types while a large one can give.
    const largest = layers.filter((layer) => forms.get(layer) !== "outline").sort((a, b) => formOf(b).length - formOf(a).length)[0];
    if (!largest) break;
    forms.set(largest, NEXT[forms.get(largest) as keyof typeof NEXT]);
  }
  const given = text();
  if (given.length > limit) {
    throw new Error(`this map's ${layers.length} layers, even outlined, take ${given.length} characters, over the ${limit} a turn carries;`
      + " it needs fewer layers");
  }
  const formed = (...kinds: Form[]) => layers.filter((layer) => kinds.includes(forms.get(layer)!)).map((layer) => layer.id);
  return { text: given, describeFirst: formed("names", "outline"), outlined: formed("outline") };
}

export function createSchemaIndex(layers: readonly LayerInfo[], limit = INLINE_SCHEMA_LIMIT): SchemaIndex {
  const { text, describeFirst } = schemaOf(layers, limit);
  return { describe: async () => text, describeFirst };
}

/** Two words for the same thing, as far as spelling tells: equal, one the other's start, or a long start shared ("transit", "transportation"). */
function akin(a: string, b: string): boolean {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length >= 4 && long.startsWith(short)) return true;
  let shared = 0;
  while (shared < short.length && short[shared] === long[shared]) shared++;
  return shared >= 5;
}

/**
 * A layer's fields that a search's words find, best first: by how many of
 * the words a field's name or meaning holds, a word itself counting more
 * than one akin to it; then by how little else it says, so the general field
 * comes before its breakdowns. What the words mean is the model's to choose —
 * it asks again in other words when none match.
 */
export function searchFields(layer: LayerInfo, search: string): FieldInfo[] {
  return scoredFields(layer, search).map((entry) => entry.field);
}

/** `searchFields` with how well each was found: how many of the words it holds, one akin to a word counting half. */
export function scoredFields(layer: LayerInfo, search: string): { readonly field: FieldInfo; readonly score: number }[] {
  const asked = [...new Set(wordsOf(search).filter((word) => !COMMON_WORDS.has(word)))];
  if (asked.length === 0) return [];
  return described(layer)
    .map((field, index) => {
      const words = [...wordsOf(field.name), ...meaningWords(field)];
      const score = asked.reduce((sum, word) => sum + (words.includes(word) ? 1 : words.some((own) => akin(word, own)) ? 0.5 : 0), 0);
      const rest = meaningWords(field).filter((own) => !COMMON_WORDS.has(own) && !/^\d+$/.test(own) && !asked.some((word) => akin(word, own))).length;
      return { field, index, score, rest };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.rest - b.rest || a.index - b.index)
    .map(({ field, score }) => ({ field, score }));
}

/** The fields a search finds best, all tied at the top score: more than one is more than one field for what it asks. */
export function bestFields(layer: LayerInfo, search: string): FieldInfo[] {
  const scored = scoredFields(layer, search);
  return scored.filter((entry) => entry.score === scored[0]?.score).map((entry) => entry.field);
}

/** The words a layer's fields are named by, most frequent first: what a search that found nothing can try. */
export function fieldWords(layer: LayerInfo, count = OUTLINE_WORDS): string[] {
  const counts = new Map<string, number>();
  for (const field of described(layer)) {
    for (const word of new Set(meaningWords(field))) {
      if (!COMMON_WORDS.has(word) && !/^\d+$/.test(word) && word.length > 1) counts.set(word, (counts.get(word) ?? 0) + 1);
    }
  }
  return [...counts].sort((a, b) => b[1] - a[1]).slice(0, count).map(([word]) => word);
}
