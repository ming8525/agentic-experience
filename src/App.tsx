import { FoodSpike } from "./FoodSpike.js";
import { ModelConnection, useModelConnection } from "./ModelConnection.js";

export function App() {
  // Nothing consumes the connection yet; the notice hook stays wired so auth
  // transitions keep a single, observable place to invalidate future state.
  const connection = useModelConnection(() => {});
  return (
    <main className="app-shell">
      <header className="masthead">
        <a className="wordmark" href="#main-heading"><span className="brand-mark" aria-hidden="true">a</span>Agentic Workspace</a>
        <span className="stage-label">spike / scoped service app</span>
      </header>
      <section className="intro">
        <div>
          <p className="eyebrow">In-memory Host plus three hand-written A2UI turns, validating the rendering path</p>
          <h1 id="main-heading" tabIndex={-1}>The interface is generated per turn, not frozen at build time.</h1>
          <p>
            The walkthrough below runs without a model: the three A2UI turns are hand-written and
            the Host is an in-memory implementation. Every name, price and total on screen is bound
            to a path the Host wrote; placing the order must be triggered by a click, and the Host
            reprices it from its own menu alone.
          </p>
        </div>
      </section>
      <FoodSpike readConnection={connection.read} connectionReady={connection.ready} />
      <ModelConnection connection={connection} />
      <footer>Signing in only checks PKCE and Portal connectivity; right now no conversation or business action calls the model.</footer>
    </main>
  );
}
