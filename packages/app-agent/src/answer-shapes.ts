/**
 * Shapes of a map app's answer that read well, as Express a model can start
 * from — not templates: an answer takes what fits and composes the rest from
 * the primitives. Column names and ids are placeholders; nothing here names a
 * map. They are the examples of the app's catalog (`answer-catalog.ts`), so
 * they go wherever its components go, and each compiles
 * (`tests/map-turns.test.ts`): the prompt never teaches a surface `send_ui`
 * would refuse. When live runs show a shape done badly again and again, it
 * becomes a macro (`ListItem` is one).
 */

import type { CatalogExample } from "@agentic-workspace/a2ui/catalog.js";

export const MAP_APP_SHAPES: readonly CatalogExample[] = [
  {
    when: "Features, one per row: a ListItem with what tells them apart as the title, a caption of a detail or two, a"
      + " category as a badge, locate at the end. Say above it how they were chosen and, if not all, how many of how many.",
    express: `zoom = IconButton("locate", formatString("Zoom to \${name}"), Event("zoomTo", {layer: "<layer>", objectId: $objectId}))
item = ListItem(title=$name, subtitle=formatString("\${detail} · \${id}"), badge=$category, trailing=zoom)
root = Column([Heading("<what these are>"), Text(formatString("<how chosen> · 5 of \${/results/r1/total}"), "caption"), List(_template($/results/r1/rows, item))])`,
  },
  {
    when: "A ranking or breakdown: one ListItem per group, its figure as the value, a second measure as a badge.",
    express: `zoom = IconButton("locate", formatString("Zoom to \${group}"), Event("zoomTo", {ref: $ref}))
item = ListItem(title=$group, badge=formatString("\${formatNumber(value:\${share}, decimals:1)}%"), value=formatNumber($count, 0, true), trailing=zoom)
root = Column([Heading("<what is counted, by what>"), List(_template($/results/r2/rows, item))])`,
  },
  {
    when: "Many rows compared on several values: a Table, numbers aligned to the end, a row click locating it. Say above it"
      + " what the rows are and, if not all, how many of how many.",
    express: `root = Column([Heading("<what these are>"), Text(formatString("<how chosen> · \${/results/r1/shown} of \${/results/r1/total}"), "caption"), Table(rows=$/results/r1/rows, columns=[{key: "name", label: "<name>"}, {key: "category", label: "<category>"}, {key: "amount", label: "<amount>", align: "end", decimals: 1}], action=Event("zoomTo", {layer: "<layer>", objectId: $objectId}))])`,
  },
  {
    when: "Several results in one answer: a Section each, whose count the Host draws beside its title, a Table or Stats as its"
      + " child where a list does not fit.",
    express: `feature = ListItem(title=$name, subtitle=$detail, trailing=IconButton("locate", formatString("Zoom to \${name}"), Event("zoomTo", {layer: "<layer>", objectId: $objectId})))
group = ListItem(title=$group, value=formatNumber($count, 0, true))
root = Column([Section("<what the first are>", rows=$/results/r1/rows, item=feature, note="<how chosen>"), Section("<what is counted, by what>", rows=$/results/r2/rows, item=group)])`,
  },
  {
    when: "A few headline figures: Stats side by side, a caption for what they count.",
    express: `root = Column([Heading("<what is counted>"), Row([Stat(formatNumber($/results/r3/rows/0/count, 0, true), "<first>"), Stat(formatNumber($/results/r3/rows/1/count, 0, true), "<second>")]), Text("<what the figures mean>", "caption")])`,
  },
  {
    when: "One feature in detail: a heading, its state as a badge if it has one, locate beside it; a line of what it is"
      + " under it, with a Glyph before a value only where one fits; then its values as Fields, three or so to a Row rather"
      + " than one per line.",
    express: `head = Row([Heading($/results/r4/rows/0/name, 2), Badge("<its state, in words>", "info"), IconButton("locate", "Zoom to it", Event("zoomTo", {layer: "<layer>", objectId: $/results/r4/rows/0/objectId}))], align="center")
about = Row([Glyph("category"), Text($/results/r4/rows/0/kind, "caption")], align="center")
first = Row([Field("<label>", $/results/r4/rows/0/a), Field("<label>", $/results/r4/rows/0/b), Field("<label>", $/results/r4/rows/0/c)])
second = Row([Field("<label>", $/results/r4/rows/0/d), Field("<label>", $/results/r4/rows/0/e), Field("<label>", $/results/r4/rows/0/f)])
root = Column([head, about, Divider(), first, second])`,
  },
];
