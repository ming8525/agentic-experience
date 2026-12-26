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
      + " category as a badge, locate at the end, in a Section.",
    express: `zoom = IconButton("locate", formatString("Zoom to \${name}"), Event("zoomTo", {layer: "<layer>", objectId: $objectId}))
item = ListItem(title=$name, subtitle=formatString("\${detail} · \${id}"), badge=$category, trailing=zoom)
root = Section("<what these are>", rows=$/results/r1/rows, item=item)`,
  },
  {
    when: "A ranking or breakdown: one ListItem per group, its figure as the value, a second measure as a badge.",
    express: `zoom = IconButton("locate", formatString("Zoom to \${group}"), Event("zoomTo", {ref: $ref}))
item = ListItem(title=$group, badge=formatString("\${formatNumber(value:\${share}, decimals:1)}%"), value=$count, trailing=zoom)
root = Column([Heading("<what is counted, by what>"), List(_template($/results/r2/rows, item))])`,
  },
  {
    when: "Many rows compared on several values: a Table, numbers aligned to the end, a bar on the measure they are ranked by,"
      + " a row click locating it, in a Section.",
    express: `root = Section("<what these are>", rows=$/results/r1/rows, child=Table(rows=$/results/r1/rows, columns=[{key: "name", label: "<name>"}, {key: "category", label: "<category>"}, {key: "amount", label: "<amount>", align: "end", decimals: 1, bar: true}], action=Event("zoomTo", {layer: "<layer>", objectId: $objectId})))`,
  },
  {
    when: "Several results in one answer: a Section each, whose count the Host draws beside its title where it shows fewer"
      + " than matched, a Table or Stats as its child where a list does not fit.",
    express: `feature = ListItem(title=$name, subtitle=$detail, trailing=IconButton("locate", formatString("Zoom to \${name}"), Event("zoomTo", {layer: "<layer>", objectId: $objectId})))
group = ListItem(title=$group, value=$count)
root = Column([Section("<what the first are>", rows=$/results/r1/rows, item=feature, note="<how chosen>"), Section("<what is counted, by what>", rows=$/results/r2/rows, item=group)])`,
  },
  {
    when: "A few headline figures: Stats side by side, a caption for what they count.",
    express: `root = Column([Heading("<what is counted>"), Row([Stat($/results/r3/rows/0/count, "<first>"), Stat($/results/r3/rows/1/count, "<second>")]), Text("<what the figures mean>", "caption")])`,
  },
  {
    when: "A figure against an earlier one: a Stat of it, before bound to the earlier, since saying when that was, amount where"
      + " how much it changed by is asked, rising where a rise is good or bad.",
    express: `root = Column([Heading("<what changed>"), Row([Stat($/results/r5/rows/0/later, "<what the figure is>", before=$/results/r5/rows/0/earlier, since="<since when>", amount=true)])])`,
  },
  {
    when: "A share of a whole: a Meter of the part against the whole, both bound, a caption of what the whole is.",
    express: `root = Column([Heading("<what share of what>"), Meter("<the part>", $/results/r6/rows/0/count, $/results/r7/rows/0/count), Text("<what the whole is>", "caption")])`,
  },
  {
    when: "One feature in detail: a heading, its state as a badge if it has one, locate beside it; a line of what it is"
      + " under it, with a Glyph before a value only where one fits; then its values as Fields: a few, three or so to a Row;"
      + " more, in Details, each label beside its value. Where the question names none, those its layer's pop-up shows, in its order.",
    express: `head = Row([Heading($/results/r4/rows/0/name, 2), Badge("<its state, in words>", "info"), IconButton("locate", "Zoom to it", Event("zoomTo", {layer: "<layer>", objectId: $/results/r4/rows/0/objectId}))], align="center")
about = Row([Glyph("category"), Text($/results/r4/rows/0/kind, "caption")], align="center")
values = Details([Field("<label>", $/results/r4/rows/0/a), Field("<label>", $/results/r4/rows/0/b), Field("<label>", $/results/r4/rows/0/c), Field("<label>", $/results/r4/rows/0/d)])
root = Column([head, about, Divider(), values])`,
  },
];
