import { useEffect, useRef, useState } from "react";
import { openDefaultBasemap } from "@agentic-workspace/map/arcgis/default-basemap.js";
import overviewUrl from "./assets/world-overview.geojson?url";

export function DefaultMap() {
  const container = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    const map = openDefaultBasemap(container.current!, overviewUrl);
    void map.ready.catch(() => { if (active) setFailed(true); });
    return () => { active = false; map.destroy(); };
  }, []);
  return <div className="map-app-map">
    <div className="map-app-view" ref={container} />
    {failed && <p className="map-app-status">The basemap could not load. You can still choose a web map.</p>}
  </div>;
}
