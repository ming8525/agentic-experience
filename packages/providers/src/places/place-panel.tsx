/**
 * The map, as the place provider hands it to any app that chose a map
 * capability.
 *
 * This used to be wired by hand in `PlaceSpike` — a panel prop, a `tick`
 * dependency and a pin handler, written beside one app that happened to use a
 * map. There is no such app any more: every scope comes out of a builder
 * conversation, and the runner that mounts it has never heard of a map. So the
 * wiring moves here, where the knowledge already was.
 *
 * The pin click is the whole reason this is a panel rather than a component.
 * It is not an A2UI action and not a capability: the map takes the selection,
 * and the app then asks the capability that *projects* it, which is the only
 * way the surface or the model ever learns what the user picked.
 */

import type { ProviderPanel } from "@agentic-workspace/core/capability/panel.js";
import { PlaceMapView } from "./PlaceMapView.js";
import type { PlaceMapHost } from "./place-map.js";

export function createPlaceMapPanel(map: PlaceMapHost): ProviderPanel {
  const describes = map.methods.some((method) => method.name === "describeSelection");

  return {
    provider: "place-map",
    render: ({ tick, busy, run, note }) => (
      <PlaceMapView
        // `tick` is not read — reading the state here is. It is in the
        // signature so React re-renders when the provider has moved.
        key={tick}
        state={map.state()}
        busy={busy}
        onSelect={(placeId) => {
          if (!map.selectPlace(placeId)) {
            note(`The map has no pin ${placeId}.`, "error");
            return;
          }
          note(`selected ${placeId} on the map (not an A2UI action)`);
          // A scope may take the map without taking the capability that
          // projects a selection. The pin still moves — the selection belongs
          // to the user either way — but nothing reaches the surface, and
          // saying so is better than a click that looks broken.
          if (!describes) {
            note("This app cannot say anything about a selection: it did not take describeSelection.", "error");
            return;
          }
          run("describeSelection", {}, {
            userIntent: "Tell me about the place I just picked on the map",
          });
        }}
      />
    ),
  };
}
