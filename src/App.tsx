import { useState } from "react";
import { FoodSpike } from "./FoodSpike.js";
import { PlaceSpike } from "./places/PlaceSpike.js";
import { BuilderSpike } from "./builder/BuilderSpike.js";
import { ModelConnection, useModelConnection } from "./ModelConnection.js";

const DEMOS = {
  food: {
    label: "Food ordering",
    eyebrow: "An in-memory provider, three capabilities, turns that may be hand-written or generated",
    blurb: "Every name, price and total on screen is bound to a path the Host wrote; placing the order"
      + " must be triggered by a click, and the Host reprices it from its own menu alone.",
  },
  places: {
    label: "Place finder",
    eyebrow: "A stateful client-side provider — the same mechanism, nothing remote",
    blurb: "The map is not a component and is never generated: it renders from the provider's own state"
      + " and answers through capabilities. Selection belongs to the map, so the agent can move the"
      + " camera but cannot choose for you.",
  },
  builder: {
    label: "Builder",
    eyebrow: "The other half: a conversation whose product is an app",
    blurb: "Say what the app is for. What comes back is a scope over the capabilities this build already"
      + " provides — and then it runs, in the same runner the two example apps use, because a scope is"
      + " the app.",
  },
} as const;

type DemoName = keyof typeof DEMOS;

export function App() {
  const connection = useModelConnection(() => {});
  const [demo, setDemo] = useState<DemoName>("food");
  const { eyebrow, blurb } = DEMOS[demo];

  return (
    <main className="app-shell">
      <header className="masthead">
        <a className="wordmark" href="#main-heading"><span className="brand-mark" aria-hidden="true">a</span>Agentic Workspace</a>
        <span className="stage-label">spike / scoped service app</span>
      </header>
      <section className="intro">
        <div>
          <p className="eyebrow">{eyebrow}</p>
          <h1 id="main-heading" tabIndex={-1}>The interface is generated per turn, not frozen at build time.</h1>
          <p>{blurb}</p>
          <nav className="demo-switch" aria-label="Example apps">
            {(Object.keys(DEMOS) as DemoName[]).map((name) => (
              <button
                key={name}
                type="button"
                aria-pressed={demo === name}
                className={demo === name ? "is-current" : undefined}
                onClick={() => setDemo(name)}
              >
                {DEMOS[name].label}
              </button>
            ))}
          </nav>
        </div>
      </section>
      {/* Each demo keeps its own provider state, so remounting on switch is
          deliberate: a half-finished order is not carried into the other app. */}
      {demo === "food" && <FoodSpike readConnection={connection.read} connectionReady={connection.ready} />}
      {demo === "places" && <PlaceSpike readConnection={connection.read} connectionReady={connection.ready} />}
      {demo === "builder" && <BuilderSpike readConnection={connection.read} connectionReady={connection.ready} />}
      <ModelConnection connection={connection} />
      <footer>
        The two walkthroughs run hand-written turns with no model at all; generated turns and the builder
        need a signed-in model.
      </footer>
    </main>
  );
}
