/**
 * The place-finder walkthrough: a stateful client-side provider beside a
 * generated panel.
 *
 * Structurally the same as `FoodSpike` — and now literally so: both are
 * `useAppRunner`, over a provider that is a thing in the browser rather than a
 * backend. Two additions remain, and both are the point of the slice: the map
 * renders itself from the provider's own state rather than from the surface,
 * and a pin click enters through `selectPlace` and then runs
 * `describeSelection`, because the map owns the selection and the data model
 * only holds what a capability projected.
 *
 * The pin click is the one thing the runner cannot hold. It is not an A2UI
 * action and not a capability, so there is nothing generic about it: it is this
 * provider's own surface area, and it stays here beside the view that raises it.
 */

import { useCallback, useEffect, useMemo } from "react";

import { AppRunnerView, useAppRunner, type FallbackTurns } from "../AppRunner.js";
import type { ConnectionSettings } from "../agent/dialogue-safety.js";
import { createHostForScope } from "../providers.js";
import { PLACE_SCOPE } from "../scope/place-scope.js";
import { PlaceMapView } from "./PlaceMapView.js";
import {
  PLACE_SURFACE_ID,
  turnFocused,
  turnPlaces,
  turnRouteSaved,
  turnSelection,
} from "../turns/place-turns.js";

const FALLBACK_TURNS: FallbackTurns = {
  findPlaces: turnPlaces,
  focusPlace: turnFocused,
  describeSelection: turnSelection,
  saveRoute: turnRouteSaved,
};

const CATEGORIES = ["cafe", "park", "museum"] as const;

export interface PlaceSpikeProps {
  readonly readConnection: () => ConnectionSettings | null;
  readonly connectionReady: boolean;
}

export function PlaceSpike({ readConnection, connectionReady }: PlaceSpikeProps) {
  const runner = useAppRunner({
    scope: PLACE_SCOPE,
    surfaceId: PLACE_SURFACE_ID,
    createApp: useCallback(() => createHostForScope(PLACE_SCOPE), []),
    fallbackTurns: FALLBACK_TURNS,
    readConnection,
    connectionReady,
  });
  const map = runner.app.map!;

  // The map is not React state. `tick` is what says it has moved.
  const mapState = useMemo(() => map.state(), [map, runner.tick]);

  const search = useCallback((category: string) => {
    runner.run("findPlaces", { category }, { userIntent: `Show me the ${category}s nearby` });
  }, [runner]);

  const restart = useCallback(() => {
    runner.restart();
    search("cafe");
  }, [runner, search]);

  useEffect(() => {
    restart();
    // Only on mount; `restart` is also the button handler and changes with mode.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * A pin click. Not an A2UI action, and not something the agent can do.
   *
   * The map takes the selection, then the app asks the capability that
   * projects it — which is the only way the surface or the model ever learns
   * what the user picked.
   */
  const onSelectPin = useCallback((placeId: string) => {
    if (!runner.app.map!.selectPlace(placeId)) {
      runner.note({ kind: "error", text: `The map has no pin ${placeId}.` });
      return;
    }
    runner.note({ kind: "user", text: `selected ${placeId} on the map (not an A2UI action)` });
    runner.run("describeSelection", {}, {
      origin: "user-action",
      userIntent: "Tell me about the place I just picked on the map",
    });
  }, [runner]);

  return (
    <AppRunnerView
      runner={runner}
      title="Place-finder walkthrough"
      onRestart={restart}
      surfaceTestId="place-surface"
      logTestId="place-log"
      controls={CATEGORIES.map((category) => (
        <button key={category} type="button" onClick={() => search(category)} disabled={runner.busy}>
          {category}s
        </button>
      ))}
      panel={<PlaceMapView state={mapState} onSelect={onSelectPin} busy={runner.busy} />}
    />
  );
}
