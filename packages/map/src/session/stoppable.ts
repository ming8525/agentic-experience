/** The map as a session asks and moves it. */

import type { MapPort } from "../port.js";
import { askedColumns, rowsAsAsked } from "../columns.js";
import { askedTwiceIfTransient } from "../transient.js";
import { Refusal } from "./args.js";

/** What a session may do to the map. */
type MapMoves = Pick<MapPort, "setFilter" | "setVisible" | "select" | "goTo" | "openPopup" | "showPlace" | "setViewpoint" | "setMarks" | "setShown">;

/** What the service was sent, by the error it failed with: a rejected query is reported with it (`refusals.ts`). */
export const sentBy = new WeakMap<object, Record<string, unknown>>();

/**
 * The map as a session moves it: once the session is let go (`stopped`), what it would still do is dropped, and what it
 * started is counted until it settles. What it asks is read under the names it asked by (`rowsAsAsked`).
 */
export function stoppablePort(port: MapPort, stopped: () => boolean, moving: Set<Promise<unknown>>): MapPort {
  // A service failing for a moment is asked once more; what it refuses, or fails again, is the session's to say.
  const sending = <T>(sent: Record<string, unknown>, ask: () => Promise<T>): Promise<T> => askedTwiceIfTransient(ask).catch((error: unknown) => {
    if (error && typeof error === "object") sentBy.set(error, sent);
    throw error;
  });
  const track = (move: () => Promise<void>): Promise<void> => {
    if (stopped()) return Promise.resolve();
    const running = move().finally(() => moving.delete(running));
    moving.add(running);
    return running;
  };
  const moves: MapMoves = {
    setFilter: (layerId, filter) => track(() => port.setFilter(layerId, filter)),
    setVisible: (layerId, visible) => { if (!stopped()) port.setVisible(layerId, visible); },
    select: (selection) => track(() => port.select(selection)),
    goTo: (layerId, target, options) => track(() => port.goTo(layerId, target, options)),
    openPopup: async (layerId, objectId) => {
      let opened = false;
      await track(async () => { opened = await port.openPopup(layerId, objectId); });
      return opened;
    },
    showPlace: (place, options) => track(() => port.showPlace(place, options)),
    setViewpoint: (viewpoint) => track(() => port.setViewpoint(viewpoint)),
    setMarks: (marks) => track(() => port.setMarks(marks)),
    setShown: (sets) => track(() => port.setShown(sets)),
  };
  const asks: Pick<MapPort, "query" | "count"> = {
    // Every answer read under the names its query asked by, or refused where it cannot be: a column drawn blank says nothing.
    query: (layerId, query) => sending({ call: "query", layerId, ...query }, () => port.query(layerId, query)).then((rows) => {
      const read = rowsAsAsked(askedColumns(query, port.layers.find((layer) => layer.id === layerId)?.objectIdField), rows);
      if ("problem" in read) throw new Refusal(`layer "${layerId}" cannot be read as asked: ${read.problem}.`);
      return read.rows;
    }),
    count: (layerId, where, spatial) => sending({ call: "count", layerId, where, ...(spatial ? { spatial } : {}) }, () => port.count(layerId, where, spatial)),
  };
  const own: Record<string, unknown> = { ...moves, ...asks };
  return new Proxy(port, { get: (target, key) => (typeof key === "string" && key in own ? own[key] : Reflect.get(target, key)) });
}
