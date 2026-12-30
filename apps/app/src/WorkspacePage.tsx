/**
 * A workspace on the map its address names: the app's own page (`AppPage`) on that map, nothing of it saved. Its title is
 * the map's, and chooses another, which is another workspace. Once its user has asked something, leaving asks first.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { definitionFromAddress, type MapAppDefinition } from "@agentic-workspace/definition/app-definition.js";
import { AppPage, NoAppPage } from "@agentic-workspace/runtime/AppPage.js";
import { DEFAULT_PORTAL } from "@agentic-workspace/web/model/connection-config.js";
import type { ModelConnection } from "@agentic-workspace/web/model/ModelConnection.js";
import { navigate, useLeaveWarning } from "@agentic-workspace/web/navigation.js";
import { MapPicker } from "@agentic-workspace/web/portal/MapPicker.js";

const LEAVING = "Leave this workspace? Its conversation and panels are not saved, and will be lost.";

function bound(search: string, portal: string): { readonly definition: MapAppDefinition | null } | { readonly error: string } {
  try {
    return { definition: definitionFromAddress(search, portal) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

export function WorkspacePage({ search, connection }: { readonly search: string; readonly connection: ModelConnection }) {
  const portal = connection.portal ?? DEFAULT_PORTAL;
  const read = useMemo(() => bound(search, portal), [search, portal]);
  const [asked, setAsked] = useState(false);
  useLeaveWarning(asked ? LEAVING : null);
  const unbound = "definition" in read && read.definition === null;
  useEffect(() => { if (unbound) navigate("/", { replace: true }); }, [unbound]);

  if ("error" in read) return <NoAppPage heading="This address does not bind a map"><p>{read.error}</p></NoAppPage>;
  const { definition } = read;
  if (!definition) return null;
  return (
    <AppPage
      definition={definition}
      connection={connection}
      onAsked={() => setAsked(true)}
      heading={(title) => <MapChip title={title} current={definition.map.itemId} connection={connection} />}
    />
  );
}

function MapChip({ title, current, connection }: { readonly title: string; readonly current: string; readonly connection: ModelConnection }) {
  const [picking, setPicking] = useState(false);
  const chip = useRef<HTMLButtonElement>(null);
  return (
    <span className="a2ui-light">
      <button ref={chip} type="button" className="map-chip" aria-label={`Map: ${title}`} title={`Map: ${title}. Choose another, for a new workspace`} aria-haspopup="dialog" aria-expanded={picking} onClick={() => setPicking(true)}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 3.5l4-1.5 5 1.5 4-1.5v10.5l-4 1.5-5-1.5-4 1.5zM5.5 2v10.5M10.5 3.5V14" /></svg>
        <span>{title}</span>
      </button>
      {picking && (
        <MapPicker
          connection={connection}
          current={current}
          returnFocus={chip}
          onClose={() => setPicking(false)}
          onChoose={(itemId) => {
            setPicking(false);
            if (itemId !== current) navigate(`/workspace?webmap=${itemId}`);
          }}
        />
      )}
    </span>
  );
}
