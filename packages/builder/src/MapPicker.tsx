/**
 * Choosing the app's web map: the author's own web maps on the signed-in
 * portal, newest first, with a keyword search, and an item id for anything
 * else (a colleague's map, a public one).
 */

import { useEffect, useRef, useState } from "react";

import type { ModelConnection } from "@agentic-workspace/web/model/ModelConnection.js";
import { searchMyWebMaps, type WebMapSummary } from "@agentic-workspace/web/portal/web-maps.js";

const ITEM_ID = /^[0-9a-f]{32}$/i;

type Listing =
  | { readonly phase: "loading" }
  | { readonly phase: "ready"; readonly maps: readonly WebMapSummary[] }
  | { readonly phase: "failed"; readonly error: string };

export interface MapPickerProps {
  readonly connection: ModelConnection;
  readonly current: string | null;
  onChoose(itemId: string): void;
  onClose(): void;
}

export function MapPicker({ connection, current, onChoose, onClose }: MapPickerProps) {
  const [keyword, setKeyword] = useState("");
  const [searched, setSearched] = useState("");
  const [listing, setListing] = useState<Listing>({ phase: "loading" });
  const [itemId, setItemId] = useState("");
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const settings = connection.read();
    if (!settings || !connection.portal) {
      setListing({ phase: "failed", error: "There is no sign-in to search with." });
      return;
    }
    const abort = new AbortController();
    setListing({ phase: "loading" });
    searchMyWebMaps({ portal: connection.portal, token: settings.token, keyword: searched, signal: abort.signal })
      .then((maps) => setListing({ phase: "ready", maps }))
      .catch((error: unknown) => {
        if (!abort.signal.aborted) setListing({ phase: "failed", error: error instanceof Error ? error.message : String(error) });
      });
    return () => abort.abort();
  }, [searched, connection.portal]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    const onPointer = (event: PointerEvent) => {
      if (panel.current && !panel.current.contains(event.target as Node)) onClose();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onPointer);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onPointer);
    };
  }, [onClose]);

  return (
    <div ref={panel} className="map-picker" role="dialog" aria-label="Choose a web map">
      <form className="map-picker-search" onSubmit={(event) => { event.preventDefault(); setSearched(keyword.trim()); }}>
        <input type="search" aria-label="Search your web maps" placeholder="Search your web maps" value={keyword} onChange={(event) => setKeyword(event.target.value)} autoFocus />
        <button type="submit" className="secondary-button">Search</button>
      </form>
      {listing.phase === "loading" && <p className="subtle">Loading your web maps…</p>}
      {listing.phase === "failed" && <p className="dialogue-error" role="alert">{listing.error}</p>}
      {listing.phase === "ready" && (listing.maps.length === 0
        ? <p className="subtle">{searched ? `None of your web maps match "${searched}".` : "You have no web maps on this portal."}</p>
        : (
          <ul className="map-picker-list">
            {listing.maps.map((map) => (
              <li key={map.id}>
                <button type="button" aria-current={map.id === current ? "true" : undefined} onClick={() => onChoose(map.id)}>
                  <strong>{map.title}</strong>
                  <span className="subtle">
                    {map.modified ? new Date(map.modified).toLocaleDateString() : ""}
                    {map.access !== "public" && ` · ${map.access}`}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ))}
      <p className="subtle">The web map uses your sign-in. Layer services must allow public access.</p>
      <form
        className="map-picker-id"
        onSubmit={(event) => {
          event.preventDefault();
          if (ITEM_ID.test(itemId.trim())) onChoose(itemId.trim().toLowerCase());
        }}
      >
        <input
          type="text"
          aria-label="Web map item id"
          placeholder="…or a web map's item id"
          spellCheck={false}
          autoComplete="off"
          value={itemId}
          onChange={(event) => setItemId(event.target.value)}
        />
        <button type="submit" className="secondary-button" disabled={!ITEM_ID.test(itemId.trim())}>Open</button>
      </form>
    </div>
  );
}
