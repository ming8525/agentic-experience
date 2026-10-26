# Agentic Workspace

An experiment in **scoped service apps with generated UI**:

```
builder  → conversation → a scoped service contract  =  an app
end-user → conversation with that app → the app answers with generated UI
```

An app is a scope, not an interface. The concrete interface is generated per turn at
runtime, constrained by the scope the builder produced. See [`AGENTS.md`](AGENTS.md) for the
architecture decisions and the hard rules that follow from this.

## Current status: stripped, mid-rewrite

The previous slice froze a component tree at build time and let the end-user side only fill
values into it. That is the thing being replaced, so its implementation has been removed.
The full prior implementation remains on the `develop` branch
(`git show develop:src/ui-bridge.ts`, etc.).

**What is here right now**

| Area | State |
| --- | --- |
| Model transport — ArcGIS Responses adapter, protocol handling | Kept, tested |
| Auth — PKCE session, Portal normalisation, OAuth callback | Kept, tested |
| Model connection UI | Kept |
| App shell | Deliberately empty; renders only the connection panel |
| Service contract, Host, generated UI | **Not implemented yet** |

**What was removed:** the build-time definition compiler and its flat-string data schema,
the UI bridge, the record draft layer, both dialogue agents and their panels, the two-route
shell, the demo fixtures, the independent DeepAgents SDK spike, and the unused `vendor/`
tarballs — together with their tests and browser checks.

## Next step

A no-model spike, in this order:

1. An in-memory Host implementing a small food-ordering service (`searchRestaurants`,
   `getMenu`, `createOrder`) against fixture data.
2. Hand-written A2UI messages for three conversation turns, rendered through the real
   runtime and `UIAgentSurface`.

That is enough to clear the technical risk in template rendering, Host-written data,
WYSIWYS, and selection round-trips, before any scope data structure or prompt is designed.

## Run

Node `^20.19.0 || >=22.12.0`.

```sh
npm ci
npm run dev        # http://127.0.0.1:5174 — connection panel only
npm test
npm run typecheck
npm run build
npm run preview    # http://127.0.0.1:4174
```

Servers bind to `127.0.0.1` only and fail on an occupied port rather than choosing another.
No `.env` is required. Nothing currently calls a model; only clicking login starts a request.

## Model connection

Select **GPT-6 Astra** (default) or **GPT-6 Sol**, confirm the Portal URL (defaults to
`https://devext.arcgis.com`), then log in through the popup. Profiles live in
[`src/connection-config.ts`](src/connection-config.ts).

The target Portal must already have the exact callback registered
(`http://127.0.0.1:5174/oauth-callback.html` for dev, `:4174` for preview) and must support
PKCE S256 plus browser token exchange and CORS. This repository does not create or modify
registrations, and there is no fallback to manual token entry, a proxy, or persistent login.

The access token lives only in private runtime memory. It never enters chat, source, env
files, logs, or browser storage; refresh tokens are not kept and tokens are not renewed.
Disconnecting does not end the Portal SSO session.

Requests are fixed to `POST {baseURL}/responses` with `x-Esri-Authorization: Bearer <token>`,
native fetch, `stream:false`, `store:false`, `parallel_tool_calls:false`, and encrypted
reasoning replay. No Chat Completions, proxy, or automatic retry.

## Verification

`npm test` — **111/111 passing** after the strip: Responses protocol, the ArcGIS model
adapter, PKCE session lifecycle, and Portal normalisation. Typecheck passes.

These cover transport and auth only. Browser checks were tied to the removed UI and were
deleted; browser CI is not configured. The user previously reported successful local
validation of Portal login and both model profiles against the live service; that result was
never independently revalidated in a development session, and does not extend to other
models, Portals, or Origins.

## Dependencies

`deepagents` is currently referenced only by the ArcGIS adapter test, which exercises the
adapter against the real SDK's tool middleware. Nothing imports it in the browser bundle, so
the previous build warnings (externalised `node:*` imports, chunks over 500 kB) no longer
appear — the bundle is now ~232 kB. The `process.platform` define and the bare-`path` alias
in [`vite.config.ts`](vite.config.ts) are kept because they become load-bearing again the
moment an in-browser agent layer returns.

Which agent SDK the new architecture uses is an open question; the tool set it needs
(`render_ui`, service invocation) differs from what the removed slice bound. The dependency
audit still reports findings from the `braces`/`micromatch` chain under `deepagents`; not
exposing glob tools is not a fix for them.
