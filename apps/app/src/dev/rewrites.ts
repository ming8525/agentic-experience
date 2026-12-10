/**
 * Dev only: recorded answers written again with the display primitives and
 * macros, over the recorded data — what an answer could look like, to
 * compare with what the model wrote. Keyed by the recorded turn's index; a
 * rewrite may bind any turn's results.
 */

export const REWRITES: Readonly<Record<number, string | readonly string[]>> = {
  1: `zoom = IconButton("locate", formatString("Locate \${Primary_Ty} cases"), Event("zoomTo", {ref: $ref}))
item = ListItem(title=$Primary_Ty, value=formatNumber($count, 0, true), trailing=zoom)
root = Column([Heading("Cases by type"), Text("The whole layer, most cases first.", "caption"), List(_template($/results/r1/rows, item))])`,

  3: `unarrested = Stat(formatNumber($/results/r3/rows/0/count, 0, true), "No arrest")
arrested = Stat(formatNumber($/results/r3/rows/1/count, 0, true), "Arrested")
root = Column([Heading("Arrests"), Row([unarrested, arrested]), Text("Counted by each record's arrest flag; not convictions.", "caption")])`,

  4: [`zoom = IconButton("locate", formatString("Locate \${Case_Numbe}"), Event("zoomTo", {layer: "ChicagoCr_6172", objectId: $objectId}))
item = ListItem(title=$Descriptio, subtitle=formatString("\${Date} · \${Case_Numbe}"), badge=$Location_D, trailing=zoom)
root = Column([Heading("The 5 most recent robberies"), Text(formatString("Newest first · 5 of \${/results/r4/total}"), "caption"), List(_template($/results/r4/rows, item))])`, `zoom = IconButton("locate", formatString("Locate \${Case_Numbe}"), Event("zoomTo", {layer: "ChicagoCr_6172", objectId: $objectId}))
robbery = ListItem(title=$Descriptio, subtitle=formatString("\${Date} · \${Case_Numbe}"), badge=$Location_D, trailing=zoom)
arrest = ListItem(title=$Arrest, value=formatNumber($count, 0, true))
month = ListItem(title=$Date_month, value=formatNumber($count, 0, true))
root = Column([Section("The most recent robberies", rows=$/results/r4/rows, item=robbery, note="Newest first by case date"), Section("Cases by arrest status", rows=$/results/r3/rows, item=arrest), Section("Cases per month in 2015", rows=$/results/r8/rows, item=month)])`],

  5: `head = Row([Column([Heading($/results/r5/rows/0/Descriptio, 2), Text(formatString("\${/results/r5/rows/0/Primary_Ty} · \${/results/r5/rows/0/Date}"), "caption")], weight=1), Badge("No arrest", "warning"), IconButton("locate", "Locate this case", Event("zoomTo", {layer: "ChicagoCr_6172", objectId: $/results/r5/rows/0/objectId}))], align="center")
when = Row([Glyph("date"), Text($/results/r5/rows/0/Date, "caption"), Glyph("place"), Text($/results/r5/rows/0/Location_D, "caption")], align="center")
r1 = Row([Field("Case number", $/results/r5/rows/0/Case_Numbe), Field("Location", $/results/r5/rows/0/Location_D), Field("IUCR", $/results/r5/rows/0/IUCR)])
r2 = Row([Field("District", $/results/r5/rows/0/District), Field("Beat", $/results/r5/rows/0/Beat), Field("Community area", $/results/r5/rows/0/Community)])
root = Column([head, when, Divider(), r1, r2, Text("The newest of all records by case date; the data has no time of day.", "caption")])`,

  6: `table = Table(rows=$/results/r7/rows, columns=[{key: "District", label: "District"}, {key: "case_count", label: "Cases", align: "end"}, {key: "arrest_count", label: "With an arrest", align: "end"}, {key: "arrest_rate", label: "Arrested %", align: "end", decimals: 1}], action=Event("zoomTo", {ref: $ref}))
root = Column([Heading("District comparison"), Text("All recorded cases, by case count. Arrest rate is the share marked Arrest = TRUE. Click a district to see it.", "caption"), table])`,
};
