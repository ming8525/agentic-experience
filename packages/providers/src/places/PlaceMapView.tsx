import type { MapState } from "./place-map.js";

/**
 * The map, drawn from the provider's own state.
 *
 * Not an A2UI component and not generated. It renders what the provider holds
 * and reports a pin click back; it never receives anything through an A2UI
 * message, and nothing it knows — the grid positions, for instance — reaches
 * the model. This is the shape the user's scenario needs: the map provides
 * information and operations through its capabilities, and if a map component
 * ever existed in a catalog its job would be exactly this, rendering, with a
 * handle rather than a payload.
 */
export interface PlaceMapViewProps {
  readonly state: MapState;
  readonly onSelect: (placeId: string) => void;
  readonly busy: boolean;
}

export function PlaceMapView({ state, onSelect, busy }: PlaceMapViewProps) {
  const { shown, focusedId, selectedId } = state;
  const route = state.routes.at(-1);
  const stops = route
    ? route.stops.map((stop) => shown.find((place) => place.id === stop.placeId)).filter(Boolean)
    : [];

  return (
    <figure className="place-map" data-testid="map">
      <svg viewBox="0 0 100 100" role="img" aria-label="Map of nearby places">
        <rect className="place-map-bg" x="0" y="0" width="100" height="100" />
        {[20, 40, 60, 80].map((at) => (
          <g key={at} className="place-map-grid">
            <line x1={at} y1="0" x2={at} y2="100" />
            <line x1="0" y1={at} x2="100" y2={at} />
          </g>
        ))}
        {stops.length > 1 && (
          <polyline
            className="place-map-route"
            points={stops.map((place) => `${place!.x},${place!.y}`).join(" ")}
          />
        )}
        {shown.map((place) => {
          const kind = place.id === selectedId ? "selected" : place.id === focusedId ? "focused" : "plain";
          return (
            <g key={place.id} className={`place-pin place-pin-${kind}`}>
              {kind !== "plain" && <circle cx={place.x} cy={place.y} r="5.2" className="place-pin-halo" />}
              <circle
                cx={place.x}
                cy={place.y}
                r="2.6"
                role="button"
                tabIndex={0}
                aria-label={`Select ${place.name}`}
                aria-pressed={place.id === selectedId}
                onClick={() => !busy && onSelect(place.id)}
                onKeyDown={(event) => {
                  if (!busy && (event.key === "Enter" || event.key === " ")) onSelect(place.id);
                }}
              />
              <text x={place.x + 4} y={place.y + 1.4}>{place.name}</text>
            </g>
          );
        })}
      </svg>
      <figcaption>
        {shown.length === 0
          ? "No pins yet."
          : "Click a pin to select it. Selection belongs to the map — no capability can set it, so the agent cannot choose for you."}
      </figcaption>
    </figure>
  );
}
