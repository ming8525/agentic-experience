/** A model's query, or one asked again with no model, as a result: checked, asked of the service, and said. */

import { reportRefusal } from "@agentic-workspace/core/model/refusals.js";
import { arcadeColumnsOf, withArcadeColumns } from "../arcade-columns.js";
import { cutWords, whereWords } from "../conditions.js";
import type { FieldInfo, LayerInfo, PortQuery, Row } from "../port.js";
import { columnFormats } from "../columns.js";
import { resultPath } from "../data-model.js";
import { MAX_RESULT_ROWS, NO_FILTER, type Cut, type MapResult, type RowCondition } from "../results.js";
import type { MapSessionHooks, UserInputs } from "../session.js";
import { MAX_GROUPS, SELECT_FOUND, toolContracts } from "../session-tools.js";
import { optionalBoolean, optionalChoice, optionalString, optionalStrings, optionalWhere, quoteList, record, Refusal, requiredString } from "./args.js";
import type { Filters } from "./filters.js";
import { setOf, type Inputs } from "./inputs.js";
import { conditionText, placed, type Named } from "./named.js";
import { NO_READINGS, questionText, type Neighbours } from "./readings.js";
import { formatDate, sampleOf } from "./replies.js";
import type { Recall } from "./recall.js";
import type { Selection } from "./selection.js";
import type { Earlier, Outcome, SessionContext } from "./context.js";
import { sentBy } from "./stoppable.js";
import { groupClause, groupLabel, groupsOf, orderTerm, outFieldsOf, present, statisticsOf, topOf } from "./terms.js";
import type { Values } from "./values.js";
import { and, splitOrderTerm } from "./where.js";

/** What a group of features with no value is shown as: no words, so no language. */
export const NO_VALUE = "—";
/** Queries a per-group run keeps in flight at once. */
const PARALLEL = 6;

/** Sorts rows the session assembled itself, which no service ordered. Missing values last. */
function sortRows(rows: readonly Row[], orderBy: readonly string[] | undefined): Row[] {
  if (!orderBy) return [...rows];
  const terms = orderBy.map(splitOrderTerm);
  return [...rows].sort((a, b) => {
    for (const { name, direction } of terms) {
      const x = a[name] as number | string | null | undefined;
      const y = b[name] as number | string | null | undefined;
      if (x === y) continue;
      if (x === null || x === undefined) return 1;
      if (y === null || y === undefined) return -1;
      const order = x < y ? -1 : 1;
      return direction === "DESC" ? -order : order;
    }
    return 0;
  });
}

/** What of a query's arguments is how it is asked, past its layer, where and place: what a copy of it keeps. */
const DEFINED = ["groupByFieldsForStatistics", "outStatistics", "orderByFields", "num", "topFilter", "ignoreFilter"] as const;

/** What queryFeatures takes, as its schema says: an argument past them is refused, never left out unsaid. */
const ARGUMENTS = Object.keys(record(record(toolContracts(true, true).find((tool) => tool.name === "queryFeatures")!.schema)["properties"]));

/** Runs one query per item, a few at a time, keeping the items' order. */
async function eachLimited<T, R>(items: readonly T[], run: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      out[index] = await run(items[index]!);
    }
  }));
  return out;
}

export function createQuery(
  s: SessionContext,
  { selection, filters, named, values, neighbours, inputs, recall }: {
    readonly selection: Selection; readonly filters: Filters; readonly named: Named; readonly values: Values; readonly neighbours: Neighbours; readonly inputs: Inputs;
    readonly recall: Recall;
  },
) {
  const { port, results, options } = s;
  /** What each result was asked with, to ask it again. */
  const askedWith = new Map<string, Readonly<Record<string, unknown>>>();
  /** How each result was asked, to be copied: its own arguments with what its inputs were set to (`definitionOf`). */
  const definitions = new Map<string, Readonly<Record<string, unknown>>>();
  const { select, selectedOf } = selection;
  const { layerNamed, spatialOf, filterText, within, keptFrom, keptText, hiddenNote } = named;
  const { unseenValues, refuseUnheld } = values;
  const { neighboursOf, asking } = neighbours;
  const { inputsOf, refuseUnheldStarts, inputsReply } = inputs;

  /**
   * `again`: the result this asks again, keeping what it kept and what its user set for its inputs, unless `given` sets
   * others; `still`: the map is left alone, as it is by `again`; `as`: the id a saved workspace's panel showed it under,
   * which it takes again, unless an answer in the chat holds what it held then.
   */
  async function query(
    called: Record<string, unknown>, hooks: MapSessionHooks, earlier: Earlier, again?: MapResult, still = !!again, given: UserInputs = new Map(), as?: string,
  ): Promise<Outcome> {
    const layer = layerNamed(requiredString(called, "layer"));
    if (called["groupByArea"] !== undefined) {
      throw new Refusal('"groupByArea" is gone: group by this layer\'s field naming the area (groupByFieldsForStatistics), its names read from the area layer where the field holds a number or code; or count one area with spatial { layer, where }');
    }
    if (called["base"] !== undefined) {
      throw new Refusal('"base" is gone: a query names no earlier result. For "these", copy the earlier result\'s definition (the map state'
        + " gives each) and add your condition; for features a cut list kept, or the user picked, ask on the selection (selection: true, or spatial { selection })");
    }
    if (called["typed"] !== undefined) throw new Refusal(`"typed" is gone: a text a user types is an input, inputs: { <name>: { field, operator: "contains" } }, with AttributeInput(name)`);
    const unknown = Object.keys(called).filter((key) => !ARGUMENTS.includes(key));
    if (unknown.length > 0) throw new Refusal(`queryFeatures takes no ${quoteList(unknown)}; its arguments, named as the SDK's Query: ${quoteList(ARGUMENTS)}`);
    // What its user set, as it ran unless set again.
    const inputs = await inputsOf(called["inputs"], layer, new Map([...(again?.inputs ?? []).map((input) => [input.name, setOf(input)] as const), ...given]));
    const args = called;
    if (inputs.placing && args["spatial"] !== undefined) {
      throw new Refusal(`inputs.${inputs.placing} is the query's place, so it names no spatial: a query is asked within one place`);
    }
    if (record(args["spatial"])["drawn"] !== undefined) {
      throw new Refusal('a shape a user draws is an input: inputs: { <name>: { spatial: { drawn: true } } }, with Draw(name) and Run, not spatial.drawn');
    }
    const description = requiredString(args, "description");
    const own = optionalWhere(args);
    const asked = inputs.where.length > 0 ? inputs.where.reduce(and, own?.trim() || "1=1") : own;
    const statistics = statisticsOf(layer, args["outStatistics"]);
    const groups = groupsOf(layer, args["groupByFieldsForStatistics"]);
    const groupBy = groups?.names;
    if (groupBy && !statistics) {
      throw new Refusal('"groupByFieldsForStatistics" needs "outStatistics" — to count per group, use outStatistics: [{ statisticType: "count", outStatisticFieldName: "count" }]');
    }
    const top = topOf(layer, args["topFilter"]);
    if (top && statistics) {
      throw new Refusal('"topFilter" lists features; it cannot be combined with "outStatistics". For the largest value per group alone, use outStatistics with groupByFieldsForStatistics.');
    }
    const ignoreFilter = optionalBoolean(args, "ignoreFilter") ?? false;
    const filter = port.filterOf(layer.id);
    const onSelection = optionalBoolean(args, "selection") ?? false;
    // A model's own clause, never what a panel's user chose or typed, nor one the app asks again with no model.
    if (!still) await refuseUnheld(layer, own, "query");
    if (!still) await refuseUnheldStarts(inputs.starts, own, !ignoreFilter);
    const askedPlace = inputs.placing ? inputs.place : await spatialOf(args["spatial"], true);
    if (onSelection && askedPlace?.selection) throw new Refusal('give "selection" or spatial "selection", not both');
    const scope = ignoreFilter ? { where: asked?.trim() || "1=1", ...(askedPlace ? { place: askedPlace } : {}) } : within(layer.id, asked, askedPlace);
    // On the selection, what it holds now; holding nothing, the query matches nothing, so it follows the selection still.
    const ranOn = onSelection ? { layerId: layer.id, objectIds: selectedOf(layer.id) } : askedPlace?.selection;
    const none = ranOn !== undefined && ranOn.objectIds.length === 0;
    const where = none ? "1=0" : onSelection ? and(scope.where, `${layer.objectIdField} IN (${ranOn!.objectIds.join(", ")})`) : scope.where;
    const spatial = none ? undefined : scope.place;
    const columns = statistics && [...(groupBy ?? []), ...statistics.map((stat) => stat.outStatisticFieldName)];
    const features = !statistics;
    if (features && args["arcade"] !== undefined) {
      throw new Refusal('"arcade" works out a value from each row of a statistics result, between its columns; a value per feature is the'
        + " service's: an outFields expression where the schema allows one, else a statistic over the expression");
    }
    const arcadeAsked = features ? undefined : await arcadeColumnsOf(args["arcade"], columns!, port.compileArcade);
    if (arcadeAsked && "problems" in arcadeAsked) throw new Refusal(arcadeAsked.problems.join("; "));
    const arcade = arcadeAsked?.columns ?? [];
    const rowColumns = columns && [...columns, ...arcade.map((column) => column.as)];
    // The id travels as every row's `objectId`; asked for again it would be a
    // second column holding the same value, and a duplicate field in a query.
    const askedOut = features ? optionalStrings(args, "outFields") : undefined;
    const { fields: askedFields, calculated } = askedOut ? outFieldsOf(layer, askedOut) : { fields: undefined, calculated: groups?.calculated ?? [] };
    const orderBy = optionalStrings(args, "orderByFields")?.map((term) => orderTerm(layer, term, rowColumns, calculated));
    // An order by an Arcade column is the session's: the service is asked for every group, which are then ordered and cut.
    const arcadeOrder = arcade.length > 0 && groupBy !== undefined && !!orderBy?.some((term) => arcade.some((column) => column.as === splitOrderTerm(term).name));
    // What ranks within each group; the query's own order is its rows', group by group unless given.
    const ranked = top?.orderByFields.map((term) => orderTerm(layer, term, undefined, calculated));
    // What runs on the selection never changes it: it would be asked again on its own change.
    const selecting = still || options.still || ranOn ? "none" : optionalChoice(args, "select", SELECT_FOUND) ?? "replace";
    const zoom = !still && !options.still && (optionalBoolean(args, "zoom") ?? true);
    const limitValue = args["num"];
    if (limitValue !== undefined && (typeof limitValue !== "number" || !Number.isInteger(limitValue) || limitValue < 1)) {
      throw new Refusal('"num" must be a positive integer');
    }
    const limit = Math.min(typeof limitValue === "number" ? limitValue : MAX_RESULT_ROWS, MAX_RESULT_ROWS);
    const filtered = !ignoreFilter && filter !== null;

    const outFields = features
      ? [...new Set([...(askedFields?.filter((name) => name !== layer.objectIdField) ?? layer.fields.filter((field) => field.type !== "oid").map((field) => field.name)), ...(top?.groupByFields ?? [])])]
      : [...(groupBy ?? [])].filter((name) => !calculated.some((entry) => entry.as === name));
    const withCalculated = calculated.length > 0 ? { calculated } : {};
    const dateFields = new Set(layer.fields.filter((field) => field.type === "date").map((field) => field.name));
    const dateColumns = new Set([
      ...outFields.filter((name) => dateFields.has(name)),
      ...(statistics ?? []).filter((stat) => dateFields.has(stat.onStatisticField) && (stat.statisticType === "min" || stat.statisticType === "max")).map((stat) => stat.outStatisticFieldName),
    ]);
    // What types a row for its Arcade columns: the fields its groups hold, and a date field's least or greatest as a date;
    // a statistic's column of another name is as it is, whatever field shares its name.
    const arcadeFields: readonly FieldInfo[] = arcade.length === 0 ? [] : [
      ...layer.fields.filter((field) => outFields.includes(field.name) && !statistics!.some((stat) => stat.outStatisticFieldName === field.name)),
      ...statistics!.filter((stat) => dateColumns.has(stat.outStatisticFieldName)).map((stat): FieldInfo => {
        const dateKind = layer.fields.find((field) => field.name === stat.onStatisticField)?.dateKind;
        return { name: stat.outStatisticFieldName, type: "date", ...(dateKind ? { dateKind } : {}) };
      }),
    ];

    // A statistic over the whole selection is one row, and a hosted service
    // refuses it outright ("Unable to perform query") when it also carries a
    // record count — which is what "how many are there in total" looked like.
    const oneRow = statistics !== undefined && groupBy === undefined;
    const statisticsQuery: PortQuery = {
      where,
      outFields,
      // One more than it keeps, to know whether it was cut.
      ...(groupBy ? { groupByFieldsForStatistics: groupBy, num: limit + 1 } : {}),
      ...withCalculated,
      ...(statistics ? { outStatistics: statistics } : {}),
      ...(spatial ? { spatial: spatial.condition } : {}),
    };

    // Other readings of what it compared, in its own scope, asked alongside it so a query with none waits for nothing; never
    // on an empty selection, nor when the app asks it again with no model (a refresh, Run, a choice, a saved surface opened),
    // which asks no one and keeps the reading it was made with. A still session's query is still a model's question: its
    // author is asked instead. Only its own clause: an input's initial is a value its user sees picked, and may pick another.
    const neighbouring = none || still ? Promise.resolve(NO_READINGS) : neighboursOf(layer, own, where, spatial?.condition, groupBy).catch(() => NO_READINGS);

    /** Rows with their Arcade columns: one the model asked that cannot be worked out is refused; asked again, it is blank. */
    const worked = (found: readonly Row[]): Row[] => {
      if (arcade.length === 0) return [...found];
      const done = withArcadeColumns(found, arcade, formatDate, arcadeFields);
      if (done.problems.length > 0 && !still) throw new Refusal(`${done.problems.join("; ")}. Each row's columns: ${quoteList(columns!)}.`);
      return done.rows;
    };

    let rows: readonly Row[];
    let total: number;
    let cut: Cut | undefined;
    let shape = "";
    /** Statistics: what each row stands for. */
    let rowConditions: RowCondition[] | undefined;
    try {
      if (top && layer.topFeatures && calculated.length === 0) {
        // One query where the service answers it, each group's in order of its values as the session's own would be.
        const found = await port.query(layer.id, {
          where, outFields, orderByFields: orderBy ?? [...top.groupByFields, ...ranked!], topFilter: { ...top, orderByFields: ranked! }, num: MAX_RESULT_ROWS + 1, ...(spatial ? { spatial: spatial.condition } : {}),
        });
        if (found.length > MAX_RESULT_ROWS) {
          throw new Refusal(`"topFilter" makes more than the ${MAX_RESULT_ROWS} rows a result keeps; ask for fewer per group or narrow the where clause`);
        }
        rows = found;
        total = rows.length;
        if (await port.count(layer.id, where, spatial?.condition) > rows.length) cut = "query";
        const groups = new Set(rows.map((row) => JSON.stringify(top.groupByFields.map((name) => row[name])))).size;
        shape = `The top ${top.topCount} by ${quoteList(ranked!)} in each of ${groups} group(s) of ${quoteList(top.groupByFields)}.`;
      } else if (top) {
        const groups = await port.query(layer.id, {
          where,
          outFields: top.groupByFields,
          groupByFieldsForStatistics: top.groupByFields,
          outStatistics: [{ statisticType: "count", onStatisticField: layer.objectIdField, outStatisticFieldName: "count" }],
          orderByFields: top.groupByFields,
          num: MAX_GROUPS + 1,
          ...(spatial ? { spatial: spatial.condition } : {}),
        });
        if (groups.length > MAX_GROUPS) {
          throw new Refusal(`"topFilter" would make more than ${MAX_GROUPS} groups of ${quoteList(top.groupByFields)}; narrow the where clause`);
        }
        if (groups.length * top.topCount > MAX_RESULT_ROWS) {
          throw new Refusal(`${groups.length} groups of ${top.topCount} is more than the ${MAX_RESULT_ROWS} rows a result keeps; ask for fewer per group or narrow the where clause`);
        }
        const perGroup = await eachLimited(groups, (group) => port.query(layer.id, {
          where: `(${where}) AND (${groupClause(layer, group, top.groupByFields)})`,
          outFields,
          ...withCalculated,
          orderByFields: ranked!,
          num: top.topCount,
          ...(spatial ? { spatial: spatial.condition } : {}),
        }));
        rows = sortRows(perGroup.flat(), orderBy);
        total = rows.length;
        if (await port.count(layer.id, where, spatial?.condition) > rows.length) cut = "query";
        shape = `The top ${top.topCount} by ${quoteList(ranked!)} in each of ${groups.length} group(s) of ${quoteList(top.groupByFields)}.`;
      } else {
        const portQuery: PortQuery = features
          ? { where, outFields, ...withCalculated, ...(orderBy ? { orderByFields: orderBy } : {}), num: limit, ...(spatial ? { spatial: spatial.condition } : {}) }
          : { ...statisticsQuery, ...(orderBy && !oneRow && !arcadeOrder ? { orderByFields: orderBy } : {}), ...(arcadeOrder ? { num: MAX_RESULT_ROWS + 1 } : {}) };
        const found = await port.query(layer.id, portQuery);
        if (arcadeOrder && found.length > MAX_RESULT_ROWS) {
          throw new Refusal(`an order by an Arcade column needs every group, and there are more than ${MAX_RESULT_ROWS}; narrow the where clause, or order by a statistic`);
        }
        const all = features ? found : worked(arcadeOrder ? found : found.slice(0, limit));
        rows = arcadeOrder ? sortRows(all, orderBy).slice(0, limit) : all;
        total = features ? await port.count(layer.id, where, spatial?.condition) : all.length;
        // Cut by its own count, or only to what a result keeps: copying its definition asks the rows it kept, or every one.
        const over = features ? total > rows.length : (arcadeOrder ? all.length : found.length) > rows.length;
        const ownCount = typeof limitValue === "number" && (features ? total > limitValue : limitValue <= MAX_RESULT_ROWS);
        if (over) cut = ownCount ? "query" : "cap";
        if (!features) {
          rowConditions = rows.map((row) => {
            const group = groupBy && groupClause(layer, row, groupBy, calculated);
            return {
              condition: placed(group ? and(where, group) : where, spatial),
              ...(group ? { label: groupLabel(layer, row, groupBy) } : {}),
              ...(spatial ? { place: spatial.text } : {}),
            };
          });
        }
      }
    } catch (error) {
      if (error instanceof Refusal) throw error;
      const message = error instanceof Error ? error.message : String(error);
      const sent = error && typeof error === "object" ? sentBy.get(error) : undefined;
      if (sent) reportRefusal({ tool: "queryFeatures", reason: `the service rejected it: ${message}`, rejected: JSON.stringify(sent) });
      const asked = typeof sent?.["where"] === "string" && sent["where"] !== "1=1" ? ` The where clause it was sent: ${sent["where"]}` : "";
      throw new Refusal(`the query failed: ${message}. Check the where clause and the field names against the schema, and call again.${asked}`);
    }

    // Asked by the model, or asked again as the app keeps it (`again`, `still`): only the first is a question.
    const before = again ?? (as === undefined ? undefined : results.get(as) ?? results.lapsed(as));
    const opened = before ? before.opened : still;
    const kept = before ? before.kept ?? [] : keptFrom(earlier, args, own, undefined, still ? undefined : hooks.replacing?.());
    const had = as !== undefined && results.lapsed(as) ? as : undefined;
    const id = had ?? results.nextId();
    // A group of features with no value would be a row with no label, which a
    // surface cannot word: a template has no condition. It is shown as NO_VALUE,
    // and the reply says what that means; its ref still stands for those features.
    const groupColumns = features ? [] : groupBy ?? [];
    const blank = groupColumns.filter((column) => rows.some((row) => row[column] === null || row[column] === undefined));
    const presented = present(layer, rows, dateColumns, features)
      .map((row) => (blank.length === 0 ? row : { ...row, ...Object.fromEntries(blank.filter((column) => row[column] === null || row[column] === undefined).map((column) => [column, NO_VALUE])) }))
      .map((row, index) => (features ? row : { ref: `${id}/${index + 1}`, ...row }));
    const unheld = presented.length === 0 && total === 0 && !none ? await unseenValues(layer, asked) : [];
    const readings = await neighbouring;
    // Not answered on one reading: the user is asked which they mean before anything is made, selected or moved.
    if (readings.ask.length > 0 && !options.still) {
      asking(readings.found);
      hooks.onQuestion?.(readings.ask);
      return { text: questionText(readings.ask, "query") };
    }
    const filterSaid = filtered && filter ? [whereWords(filter.where, layer), filter.spatial ? filters.placeWordsOf(layer.id) : undefined].filter(Boolean).join(", ") : "";
    const placeSaid = onSelection ? `on the ${ranOn!.objectIds.length} selected feature${ranOn!.objectIds.length === 1 ? "" : "s"}`
      : askedPlace?.words;
    const ownWords = whereWords(asked, layer);
    const cutSaid = cut !== "query" ? undefined
      : top ? cutWords(layer, top.topCount, ranked, top.groupByFields)
      : cutWords(layer, limitValue as number, orderBy, undefined, features ? "" : "groups");
    const counted = {
      ...(ownWords ? { where: ownWords } : {}),
      ...(groups ? { by: groups.words.join(", ") } : {}),
      ...(filterSaid ? { filter: filterSaid } : {}),
      ...(placeSaid ? { place: placeSaid } : {}),
      ...(cutSaid ? { cut: cutSaid } : {}),
    };
    const formats = columnFormats(layer, { outFields, ...(groupBy ? { groupByFieldsForStatistics: groupBy } : {}), ...(statistics ? { outStatistics: statistics } : {}), calculated });
    const result = results.add({
      layerId: layer.id,
      description,
      kind: features ? "features" : "statistics",
      condition: placed(where, spatial),
      ...(spatial ? { spatial: spatial.text } : {}),
      ...(kept.length > 0 ? { kept } : {}),
      counted,
      ...(opened ? { opened: true as const } : {}),
      ...(rowConditions ? { rowConditions } : {}),
      ...(ignoreFilter ? {} : { layerFilter: filter ? filterText(layer.id, filter) : NO_FILTER }),
      ...(!ignoreFilter && filter && filters.wordsOf(layer.id) !== undefined ? { layerFilterWords: filters.wordsOf(layer.id)! } : {}),
      ...(filtered && filter ? { ranInside: { condition: filter, ...(filter.spatial && filters.placeWordsOf(layer.id) ? { placeWords: filters.placeWordsOf(layer.id)! } : {}) } } : {}),
      ...(askedPlace && "extent" in askedPlace.condition.source ? { view: askedPlace.condition.source.extent } : {}),
      ...(ranOn ? { selection: ranOn } : {}),
      ...(none ? { waitingOn: port.layers.find((each) => each.id === ranOn!.layerId)?.title ?? ranOn!.layerId } : {}),
      ...(inputs.inputs.length > 0 ? { inputs: inputs.inputs } : {}),
      total,
      ...(cut ? { cut } : {}),
      ...(unheld.length > 0 ? { unheld } : {}),
      ...(readings.answered.length > 0 ? { answered: readings.answered } : again?.answered ? { answered: again.answered } : {}),
      ...(readings.ask.length > 0 ? { unasked: readings.ask } : {}),
      columns: features ? ["objectId", ...outFields, ...calculated.map((entry) => entry.as)] : ["ref", ...rowColumns!],
      rows: presented,
      ...(Object.keys(formats).length > 0 ? { formats } : {}),
      ...(features ? { objectIdField: layer.objectIdField } : {}),
    }, had);
    // As it was called: an input by its name, never by what was set for it.
    askedWith.set(result.id, called);
    definitions.set(result.id, definitionOf(args, layer.id, asked, onSelection, inputs));
    if (still) recall.askedForPanel(result.id, { ...(again ? { again: again.id } : {}), ...(as !== undefined ? { as } : {}) });
    hooks.onResult?.(result);

    let mapNote = "";
    // What is selected and zoomed to is the features this result kept; finding none changes neither.
    const ids = features ? presented.map((row) => row["objectId"]).filter((id): id is number => typeof id === "number") : [];
    if (ids.length > 0 && (selecting !== "none" || zoom)) {
      const selected = selecting !== "none" ? await select(selecting, layer.id, ids, `result ${result.id}`) : "The selection was left as it was.";
      // Features found near a place are shown with it, not zoomed away from it.
      const around = spatial && "point" in spatial.condition.source ? spatial.condition.source.point : undefined;
      if (zoom) await port.goTo(layer.id, { objectIds: ids, ...(around ? { around } : {}) });
      mapNote = [zoom ? "The view moved to them." : "The view did not move.", selected, ...hiddenNote(layer)].join(" ");
    }

    const path = resultPath(result.id);
    const text = [
      `Result ${result.id} — ${description}: ${total} ${features ? "feature" : "group"}${total === 1 ? "" : "s"}`
      + (rows.length < total ? `, of which the first ${rows.length} are kept.` : "."),
      ...(shape ? [shape] : []),
      ...(cut ? [cutNote(result)] : []),
      ...(spatial ? [`Only features ${spatial.text}.`] : []),
      ...(ranOn ? [selectionNote(layer, ranOn, onSelection)] : []),
      ...inputsReply(inputs.inputs),
      ...(filtered ? [`It ran inside the layer's active filter, so the condition was: ${conditionText(result.condition, spatial?.text)}`] : []),
      ...keptText(kept, "query"),
      ...(ignoreFilter && filter ? [`It ignored the layer's active filter (${filterText(layer.id, filter)}), which still decides what the map draws.`] : []),
      ...(mapNote ? [mapNote] : []),
      ...(blank.length > 0 ? [`A ${quoteList(blank)} of "${NO_VALUE}" is the group of features with no value there: word it for the user.`] : []),
      `Rows are at ${path}/rows, each with: ${quoteList(result.columns)}.`
      + ` ${path}/total is the count and ${path}/description the description`
      + (result.layerFilter !== undefined ? `; ${path}/filter the layer's filter it ran inside, empty when it had none.` : ".")
      + (features ? "" : " A row's ref names its features: zoomTo and setLayerFilter take { ref }."),
      `Bind these paths to show the values — one row's at ${path}/rows/<n>/<column> — rather than typing them; the words about them are yours.`,
      ...(presented.length > 0
        ? sampleOf(presented)
        : ["No rows.", ...unheld]),
    ].join("\n");
    return { text, referent: { id: result.id, text: description, layerId: layer.id } };
  }

  /**
   * How a result was asked, as queryFeatures arguments a model may copy: its where with what its inputs were set to, and its
   * place, a value picked of another layer's as that layer's where; a shape drawn stays the input it is. Never what only
   * the result says or does (description, columns, select, zoom).
   */
  function definitionOf(args: Record<string, unknown>, layerId: string, asked: string | undefined, onSelection: boolean, inputs: Awaited<ReturnType<Inputs["inputsOf"]>>): Record<string, unknown> {
    const where = asked?.trim();
    const drawn = inputs.placing && !inputs.placeArgs ? { inputs: { [inputs.placing]: record(args["inputs"])[inputs.placing] } } : {};
    const place = inputs.placing ? inputs.placeArgs : args["spatial"];
    return {
      layer: layerId,
      ...(where && where !== "1=1" ? { where } : {}),
      ...(onSelection ? { selection: true } : {}),
      ...(place !== undefined && place !== null ? { spatial: place } : {}),
      ...drawn,
      ...Object.fromEntries(DEFINED.filter((key) => args[key] !== undefined && args[key] !== null).map((key) => [key, args[key]])),
    };
  }

  /** What a model is told of a result cut (`MapResult.cut`): what copying its definition asks, and how to ask the rows it kept. */
  function cutNote(result: MapResult): string {
    const n = result.rows.length;
    if (result.kind === "statistics") {
      return result.cut === "query"
        ? `Its own count kept only its first ${n} groups: copying its definition asks its condition, not these groups; for these, compare their values in where.`
        : `Its definition matches more groups than the ${n} it kept: copying it asks every one.`;
    }
    const ids = result.rows.map((row) => row["objectId"]).filter((id): id is number => typeof id === "number");
    const held = new Set(selectedOf(result.layerId));
    const selected = ids.length > 0 && ids.length === held.size && ids.every((id) => held.has(id));
    return result.cut === "query"
      ? `Its own count kept only these ${n} features: copying its definition asks its condition, not these ${n}. For these, ask on the selection`
        + ` (selection: true, or spatial { selection }), which ${selected ? "holds them now" : "does not hold them now"}.`
      : `Its definition matches all ${result.total}; only the first ${n} were kept, so copying it asks every one${selected ? ", while the selection holds only the kept ones" : ""}.`;
  }

  /** What a reply says of a query on the selection: what it held, and that the query follows it and never changes it. */
  function selectionNote(layer: LayerInfo, ranOn: NonNullable<MapResult["selection"]>, own: boolean): string {
    const title = port.layers.find((each) => each.id === ranOn.layerId)?.title ?? ranOn.layerId;
    const held = ranOn.objectIds.length === 0
      ? `Nothing of "${title}" is selected on the map now, so it has no rows.`
      : own ? `Only the ${ranOn.objectIds.length} feature(s) of "${layer.title}" selected on the map now.` : `The selection held ${ranOn.objectIds.length} feature(s) of "${title}".`;
    return `${held} It ran on the map's selection, so it left the selection as it was; a panel watching the selection (watch ["selection"]) is asked again whenever it changes.`;
  }

  return {
    query,
    /** What a result was asked with, as the model called it. */
    askedOf: (id: string): Readonly<Record<string, unknown>> | undefined => askedWith.get(id),
    /** How a result was asked, for a model to copy (`definitionOf`). */
    definitionOf: (id: string): Readonly<Record<string, unknown>> | undefined => definitions.get(id),
    cutNote,
    /** Takes back how a saved workspace's result was asked. */
    recallAsked(id: string, asked: Readonly<Record<string, unknown>>, definition: Readonly<Record<string, unknown>>): void {
      askedWith.set(id, asked);
      definitions.set(id, definition);
    },
  };
}

export type Queries = ReturnType<typeof createQuery>;
