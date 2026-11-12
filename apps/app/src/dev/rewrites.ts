/**
 * Dev only: recorded answers written again with the display primitives and
 * macros, over the same recorded data — what an answer could look like, to
 * compare with what the model wrote. Keyed by the recorded turn's index.
 */

export const REWRITES: Readonly<Record<number, string>> = {
  1: `zoom = IconButton("locate", formatString("定位 \${Primary_Ty} 案件"), Event("zoomTo", {ref: $ref}))
item = ListItem(title=$Primary_Ty, value=formatNumber($count, 0, true), trailing=zoom)
root = Column([Heading("各类案件数量"), Text("统计范围：整个图层，按记录数从多到少。", "caption"), List(_template($/results/r1/rows, item))])`,

  3: `unarrested = Stat(formatNumber($/results/r3/rows/0/count, 0, true), "未逮捕")
arrested = Stat(formatNumber($/results/r3/rows/1/count, 0, true), "已逮捕")
root = Column([Heading("逮捕情况"), Row([unarrested, arrested]), Text("按记录中的逮捕标记统计，不代表定罪。", "caption")])`,

  4: `zoom = IconButton("locate", formatString("定位 \${Case_Numbe}"), Event("zoomTo", {layer: "ChicagoCr_6172", objectId: $objectId}))
item = ListItem(title=$Descriptio, subtitle=formatString("\${Date} · \${Case_Numbe}"), badge=$Location_D, trailing=zoom)
root = Column([Heading("最近 5 起抢劫案"), Text(formatString("按案发日期倒序 · 共 \${/results/r4/total} 起中的 5 起"), "caption"), List(_template($/results/r4/rows, item))])`,

  5: `head = Row([Column([Heading($/results/r5/rows/0/Descriptio, 2), Text(formatString("\${/results/r5/rows/0/Primary_Ty} · \${/results/r5/rows/0/Date}"), "caption")], weight=1), Badge("未逮捕", "warning"), IconButton("locate", "定位这起案件", Event("zoomTo", {layer: "ChicagoCr_6172", objectId: $/results/r5/rows/0/objectId}))], align="center")
when = Row([Glyph("date"), Text($/results/r5/rows/0/Date, "caption"), Glyph("place"), Text($/results/r5/rows/0/Location_D, "caption")], align="center")
r1 = Row([Field("案件编号", $/results/r5/rows/0/Case_Numbe), Field("场所", $/results/r5/rows/0/Location_D), Field("IUCR", $/results/r5/rows/0/IUCR)])
r2 = Row([Field("警区", $/results/r5/rows/0/District), Field("巡区", $/results/r5/rows/0/Beat), Field("社区", $/results/r5/rows/0/Community)])
root = Column([head, when, Divider(), r1, r2, Text("全部记录中案发日期最近的一起；数据没有具体时刻。", "caption")])`,

  6: `zoom = IconButton("locate", formatString("定位 District \${District}"), Event("zoomTo", {ref: $ref}))
rate = formatString("\${formatNumber(value:\${arrest_rate}, decimals:1)}% arrested")
item = ListItem(title=formatString("District \${District}"), subtitle=formatString("\${arrest_count} with an arrest"), badge=rate, badgeTone="info", value=formatNumber($case_count, 0, true), trailing=zoom)
root = Column([Heading("District comparison"), Text("All recorded cases, by case count. Arrest rate is the share marked Arrest = TRUE.", "caption"), List(_template($/results/r7/rows, item))])`,
};
