# UI package artifacts

This directory holds versioned package tarballs consumed through their public npm exports. It is not a link to another repository's source tree.

Source: the local `agentic-ui-experience` repository, revision `4b97d92366903a99f90f383df9dc36180359f655` (clean tracked working tree when packaging began).

Packaging uses `pnpm pack --pack-destination <this directory>` in each of `packages/ui-core`, `packages/ui-runtime`, and `packages/ui-react`. It packages their existing `dist` output; it does not rebuild or modify the source repository and does not publish to a registry. The source revision is provenance, not a claim that ignored build output was independently reproduced from that revision. Artifact digests and installed dependency integrity will pin the exact consumed bytes.

The source manifests declare version `0.0.1`. Standard packaging converted `workspace:*` dependencies to `0.0.1`, and independent `npm install` succeeded. Digests are recorded in `provenance.json`; dependency versions and integrity are pinned in the root lockfile. Installed APIs and rendering still require consumer tests.

## Security gate

The first root dependency audit reported five critically affected packages tracing to one advisory, [GHSA-72qq-p3r5-f7wq](https://github.com/advisories/GHSA-72qq-p3r5-f7wq): `@a2ui/web_core` permits `javascript:` execution through `openUrl` actions. The audit lists versions `>=0.9.0 <0.10.2` as affected; these UI artifacts pin `0.9.2`. The user chose package-layer remediation assessment, not acceptance of continued vulnerable local testing. Consumer integration remains paused. No dependency overrides or source-package fixes have been applied. This is an audit finding, not an exploit reproduced by this consumer.

### Read-only remediation assessment — 2026-10-13

**Recommendation: validate a coordinated upstream upgrade at the ui-* package layer.** Do not change only the direct core dependency, patch `node_modules`, or add consumer overrides.

| Upstream package | Installed | Proposed validation target |
| --- | --- | --- |
| `@a2ui/web_core` | `0.9.2` | `0.13.0` |
| `@a2ui/react` | `0.9.0` | `0.13.0` |
| `@a2ui/markdown-it` | `0.0.3`, plus nested `0.0.2` | `0.2.1` |

Evidence and compatibility limits:

- Existing npm registry metadata cached on 2026-10-13 at 07:16:51–54 UTC was inspected with offline npm queries. This was not a fresh online registry check. Renderer `0.13.0` declares core `^0.13.0` and Markdown `^0.2.1`; Markdown `0.2.1` peers on core `^0.13.0`. Renderer peers preserve React/ReactDOM `^18.0.0 || ^19.0.0`, matching the current ui-react public support range.
- These versions still advertise `@a2ui/web_core/v0_9`, `@a2ui/web_core/v0_9/basic_catalog`, `@a2ui/react/v0_9`, and the Markdown root entry. Export-map continuity does not establish named-export, type, protocol, or behavioral compatibility. A package-version upgrade is not authorization to change ui-core's v0.9.1-only wire contract.
- Core `0.10.2` is the reported advisory boundary, but an isolated core bump does not repair the dependency graph: the current renderer and Markdown adapters require affected `^0.9.x` core versions. Some early `0.10.x` renderers also retain an old Markdown dependency with a `^0.9.2` core peer.
- A narrower metadata-compatible combination (`web_core@0.10.7`, renderer `0.10.2`, Markdown `0.1.1`) was considered but is not the preferred target: that renderer requires React/ReactDOM `^19.2.7` and declares Markdown `"*"`. A direct Markdown pin does not guarantee that an independent resolver avoids a nested newer Markdown/core combination. Neither candidate has been installed or freshly audited.
- In the installed core, `OpenUrlImplementation` passes the URL directly to `window.open` without a scheme check. The source runtime catalog inherits upstream `BASIC_FUNCTIONS`; the React catalog clones upstream functions, and runtime's public basic-catalog entry also re-exports upstream implementations. Replacing or removing a function in selected catalogs can mitigate those call paths, but does not patch the upstream dependency or all public exposures. A true upstream backport would require its own maintained, distributable patched dependency; a workspace-only patch must not be mistaken for a fix carried by an independently installed ui-* tarball.

Any implementation requires separate authorization to modify the source repository. Expected scope is ui-runtime/ui-react dependency manifests (including runtime's renderer test dependency), lockfile, relevant regression tests, and package versions/documentation. Keep the wire contract and public consumer API stable; do not automatically migrate old apps, add model integration, or rewrite the renderer.

Required gates before resuming this consumer:

1. Inspect the actual patched implementation and public declarations; resolve any API differences without app-layer bypasses.
2. Run package build/type/public-contract regressions, covering catalogs, strict normalization, actions, transaction behavior, and supported React versions. Add browser checks showing valid navigation works and unsafe URL inputs never reach the opening sink, including dynamically resolved arguments and public function exports.
3. Build fresh versioned artifacts from the verified source, install them independently, inspect the full resolved dependency graph, and run a new audit. Verify no nested core version in this advisory's affected range remains; do not infer safety from the direct dependency version alone.
4. Record actual results and new artifact provenance before restoring the stage-one consumer work. Other monorepo consumers are outside this change scope and must not be silently counted as remediated.

The complete advisory fetch and registry WebFetch were blocked by safety verification. Existing offline caches contained the installed old archives, but no checked candidate's patched core/renderer archive. The actual patch and named declarations therefore remain uninspected. No source changes, upgrades, builds, runtime tests, or exploit execution were performed during this assessment; **the vulnerability is not fixed and upgrade compatibility is not yet verified**.

## Licensing

No license is declared in these three source package manifests, and no root LICENSE file was found. No license is inferred or granted by this consumer repository. Preserve the package contents and obtain appropriate terms before redistributing them; stage one only consumes these local artifacts. Third-party notices generated by the application build must also be retained.
