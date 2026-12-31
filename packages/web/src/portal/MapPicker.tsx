/**
 * Choosing a web map: the user's own web maps on the signed-in portal, newest first, as cards (`MapCards`, which the
 * home page draws a few of), and in a modal (`MapPicker`) with a keyword search, and an item id for anything else (a
 * colleague's map, a public one).
 *
 * A card's thumbnail is fetched with the token in its header and drawn from the
 * image returned, through an object URL; an `<img>` is never given the portal's
 * address, which a private item's thumbnail would need the token in. Without
 * one, the card shows a plain placeholder.
 */

import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";

import type { ModelConnection } from "../model/ModelConnection.js";
import { fetchThumbnail, searchMyWebMaps, type ThumbnailOf, type WebMapSummary } from "./web-maps.js";

const ITEM_ID = /^[0-9a-f]{32}$/i;

export type Listing =
  | { readonly phase: "loading" }
  | { readonly phase: "ready"; readonly maps: readonly WebMapSummary[] }
  | { readonly phase: "failed"; readonly error: string };

interface MapChoiceProps {
  readonly connection: ModelConnection;
  /** The map open now, marked among the cards. */
  readonly current?: string | null;
  onChoose(itemId: string): void;
}

/** The user's web maps matching `searched`, newest first. */
export function useMyWebMaps(connection: ModelConnection, searched = ""): Listing {
  const [listing, setListing] = useState<Listing>({ phase: "loading" });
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
  return listing;
}

/** Web maps as cards, each chosen with a click. */
export function MapCards({ connection, maps, current = null, onChoose }: MapChoiceProps & { readonly maps: readonly WebMapSummary[] }) {
  return (
    <ul className="map-picker-list">
      {maps.map((map) => (
        <li key={map.id}>
          <button type="button" className="map-card" aria-current={map.id === current ? "true" : undefined} onClick={() => onChoose(map.id)}>
            <Thumbnail connection={connection} map={map} />
            <span className="map-card-title">{map.title}</span>
            <span className="map-card-meta">{map.owner}</span>
            <span className="map-card-meta">
              {map.modified ? new Date(map.modified).toLocaleDateString() : ""}
              <span className="map-card-access">{ACCESS[map.access] ?? map.access}</span>
            </span>
            {map.id === current && <span className="map-card-current">Current map</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** The search, the cards and the item id, filling the modal: the cards scroll. */
function MapChoice({ connection, current = null, searchField, onChoose }: MapChoiceProps & { readonly searchField: RefObject<HTMLInputElement | null> }) {
  const [keyword, setKeyword] = useState("");
  const [searched, setSearched] = useState("");
  const listing = useMyWebMaps(connection, searched);
  const [itemId, setItemId] = useState("");

  return (
    <div className="map-choice a2ui-light">
      <form className="map-picker-search" onSubmit={(event) => { event.preventDefault(); setSearched(keyword.trim()); }}>
        <input ref={searchField} type="search" aria-label="Search your web maps" placeholder="Search your web maps" value={keyword} onChange={(event) => setKeyword(event.target.value)} />
        <button type="submit" className="secondary-button">Search</button>
      </form>
      <div className="map-picker-results">
        {listing.phase === "loading" && <p className="subtle">Loading your web maps…</p>}
        {listing.phase === "failed" && <p className="dialogue-error" role="alert">{listing.error}</p>}
        {listing.phase === "ready" && (listing.maps.length === 0
          ? <p className="subtle">{searched ? `None of your web maps match "${searched}".` : "You have no web maps on this portal."}</p>
          : <MapCards connection={connection} maps={listing.maps} current={current} onChoose={onChoose} />)}
      </div>
      <footer className="map-picker-foot">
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
        <p className="subtle">The web map uses your sign-in. Layer services must allow public access.</p>
      </footer>
    </div>
  );
}

export interface MapPickerProps extends MapChoiceProps {
  /** What the map is chosen for, where that needs saying. */
  readonly title?: string;
  /** Where focus goes back to when the modal closes. */
  readonly returnFocus: RefObject<HTMLElement | null>;
  onClose(): void;
}

const FOCUSABLE = "button:not(:disabled), input:not(:disabled), [href], [tabindex]:not([tabindex='-1'])";

export function MapPicker({ title = "Choose a web map", returnFocus, onClose, ...choice }: MapPickerProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);

  // A modal dialog: the page behind is inert, Esc cancels, and focus returns to what opened it.
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const back = returnFocus.current;
    element.showModal();
    search.current?.focus();
    return () => {
      element.close();
      back?.focus();
    };
  }, []);

  /** Tab and Shift+Tab go round the modal's own controls. */
  function trapFocus(event: KeyboardEvent) {
    if (event.key !== "Tab" || !dialog.current) return;
    const stops = [...dialog.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const first = stops[0], last = stops.at(-1);
    if (!first || !last) return;
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }

  return (
    <dialog
      ref={dialog}
      className="map-picker a2ui-light"
      aria-labelledby="map-picker-title"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onKeyDown={trapFocus}
      // The dialog's own box is its backdrop: a click there is outside the content.
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div className="map-picker-content">
        <header className="map-picker-head">
          <h2 id="map-picker-title">{title}</h2>
          <button type="button" className="shell-icon-button" aria-label="Close" title="Close" onClick={onClose}>
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
          </button>
        </header>
        <MapChoice {...choice} searchField={search} />
      </div>
    </dialog>
  );
}

const ACCESS: Record<string, string> = { private: "Private", shared: "Shared", org: "Organization", public: "Public" };

/** The map's thumbnail, from the image fetched with the header; a placeholder until then, or if there is none. */
export function Thumbnail({ connection, map }: { readonly connection: ModelConnection; readonly map: ThumbnailOf }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    const settings = connection.read();
    if (!map.thumbnail || !settings || !connection.portal) return;
    const abort = new AbortController();
    let url: string | null = null;
    fetchThumbnail({ portal: connection.portal, token: settings.token, map, signal: abort.signal })
      .then((image) => {
        if (!image || abort.signal.aborted) return;
        url = URL.createObjectURL(image);
        setSrc(url);
      })
      .catch(() => { /* The placeholder stays. */ });
    return () => {
      abort.abort();
      if (url) URL.revokeObjectURL(url);
      setSrc(null);
    };
  }, [map.id, map.thumbnail, map.modified, connection.portal]);
  return src
    ? <img className="map-card-thumbnail" src={src} alt="" />
    : <span className="map-card-thumbnail is-placeholder" aria-hidden="true" />;
}
