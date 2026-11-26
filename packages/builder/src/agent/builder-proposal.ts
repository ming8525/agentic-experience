/**
 * An app proposed whole, before it is written: the first shape an app takes
 * goes through the author.
 *
 * The model proposes (`proposeApp`); the Host checks the proposal with the
 * checks a saved definition is held to, keeps it as a handle (`p1`, `p2`…),
 * and draws it as a card — fixed Express, the proposal put in as its data
 * model, so nothing the model wrote is spliced into Express. The card's Apply
 * carries only the handle; a click writes the draft from what the Host kept,
 * with no model in between, so what is applied is what was shown.
 *
 * Until a draft has an intent written for the open map, the tools that write
 * one field at a time refuse (`builder-agent.ts`): an app is first seen whole,
 * and seen again whole when its map changes. After that, small changes are
 * written directly, and a whole new shape may still be proposed.
 *
 * A proposal is made for the map that was open; on another map its Apply is
 * disabled and refused. Apply is also disabled while a turn runs, so what the
 * author applies is not changing under them. The card's button follows the
 * Host's state (`proposalStates`), never the model's.
 */

import type { ComponentApi, ComposedCatalog } from "@agentic-workspace/a2ui/catalog.js";
import { createSendUi, type AgentToRendererMessage } from "@agentic-workspace/a2ui/express.js";
import { changedParts, readParts, sameParts, shownParts, type ChangeTarget, type DraftParts } from "./builder-changes.js";
import { checkCatalogs, checkGuidance, checkIntent, checkStarters, checkTitle, type AppCatalogName } from "@agentic-workspace/definition/app-definition.js";

/** The card's button; the builder answers it, not the model. */
export const APPLY_PROPOSAL_ACTION = "applyProposal";

export interface AppProposal {
  readonly title: string;
  readonly intent: string;
  readonly guidance: string;
  readonly catalogs: readonly AppCatalogName[];
  readonly starters: readonly string[];
}

/** A proposal as the Host keeps it: each part held to the saved definition's checks. */
export function checkProposal(value: unknown): AppProposal {
  const args = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const title = checkTitle(args["title"]);
  if (!title) throw new Error("title is empty; give the app a few words.");
  return {
    title,
    intent: checkIntent(args["intent"]),
    guidance: checkGuidance(args["guidance"]),
    catalogs: checkCatalogs(args["catalogs"] ?? []),
    starters: checkStarters(args["starters"] ?? []),
  };
}

/** What the draft is written through when a proposal is applied. */
export interface ProposalTarget {
  /** The map open now. */
  map(): { readonly itemId: string } | null;
  setTitle(title: string): void;
  setIntent(intent: string): void;
  setGuidance(next: string): void;
  setCatalogs(catalogs: readonly AppCatalogName[]): void;
  setStarters(starters: readonly string[]): void;
  /** Records the map the intent was written for. */
  setWrittenFor(itemId: string | null): void;
}

/** Where a proposal's card stands, for its button. */
export interface ProposalState {
  readonly surfaceId: string;
  readonly applied: boolean;
  /** Made for the map open now. */
  readonly here: boolean;
  readonly current: boolean;
  readonly opensPreview: boolean;
}

export interface Proposals {
  /** Keeps a checked proposal made for map `itemId`, drawn on `surfaceId`; returns its handle. */
  add(proposal: AppProposal, surfaceId: string, itemId: string, beforeReview?: DraftParts): string;
  /** The last one, while it is not applied and made for map `itemId`: what the author is looking at. */
  pending(itemId: string | undefined): { readonly id: string; readonly proposal: AppProposal } | undefined;
  /** Every card, against the map open now. */
  states(itemId: string | undefined, parts: DraftParts): readonly ProposalState[];
  /** Writes the proposal `context.id` names into `target`; says what happened, and which proposal it was. */
  apply(context: Readonly<Record<string, unknown>>, target: ProposalTarget & ChangeTarget): { readonly ok: boolean; readonly text: string; readonly applied?: { readonly id: string; readonly title: string } };
  /** An applied proposal can be applied again: its apply was undone. */
  reopen(id: string): void;
}

export function createProposals(): Proposals {
  const kept = new Map<string, { proposal: AppProposal; surfaceId: string; itemId: string; applied: boolean; beforeReview?: DraftParts }>();
  let last: string | undefined;
  return {
    add(proposal, surfaceId, itemId, beforeReview) {
      const id = `p${kept.size + 1}`;
      kept.set(id, { proposal, surfaceId, itemId, beforeReview, applied: false });
      last = id;
      return id;
    },
    pending(itemId) {
      const entry = last === undefined ? undefined : kept.get(last);
      return entry && !entry.applied && entry.itemId === itemId ? { id: last!, proposal: entry.proposal } : undefined;
    },
    states(itemId, parts) {
      const opensPreview = !parts.intent || parts.writtenFor !== itemId;
      return [...kept.values()].map(({ surfaceId, applied, itemId: madeFor, beforeReview }) => ({ surfaceId, applied, here: madeFor === itemId, current: !beforeReview || sameParts(parts, beforeReview), opensPreview }));
    },
    apply(context, target) {
      const id = context["id"];
      const entry = typeof id === "string" ? kept.get(id) : undefined;
      if (!entry) return { ok: false, text: "That proposal is no longer here." };
      if (entry.applied) return { ok: false, text: "That proposal is already applied." };
      if (entry.itemId !== target.map()?.itemId) return { ok: false, text: "That proposal was made for another map. Ask the builder for one for this map." };
      if (entry.beforeReview && !sameParts(readParts(target), entry.beforeReview)) return { ok: false, text: "The draft has changed since this suggestion." };
      const { proposal } = entry;
      // Written whole for another map: its widgets were made on the one before.
      if (target.writtenFor() !== entry.itemId && target.widgets().length > 0) target.setWidgets([], undefined);
      target.setTitle(proposal.title);
      target.setIntent(proposal.intent);
      target.setGuidance(proposal.guidance);
      target.setCatalogs(proposal.catalogs);
      target.setStarters(proposal.starters);
      target.setWrittenFor(entry.itemId);
      entry.applied = true;
      return { ok: true, text: `Applied: ${proposal.title}. Try it in the preview, then Save.`, applied: { id: id as string, title: proposal.title } };
    },
    reopen(id) {
      const entry = kept.get(id);
      if (entry) entry.applied = false;
    },
  };
}

const FRAME = `apply = Button(Text($/apply/label), "primary", checks=[{condition: $/apply/fresh, message: "This proposal is applied."}, {condition: $/apply/current, message: "The draft has changed since this suggestion."}, {condition: $/apply/here, message: "This proposal was made for another map."}, {condition: $/apply/idle, message: "Wait for the builder to finish."}], action=Event("${APPLY_PROPOSAL_ACTION}", {id: $/proposal/id}))
root = ActionCard(body, apply)`;

const card = (hasGuidance: boolean) => `label = Text("Proposed app", "caption")
title = Heading($/proposal/title, 2)
purpose = Field("What it is for", $/proposal/intent)
${hasGuidance ? 'preference = Field("Answer preference", $/proposal/guidance)' : ""}
answers = Field("Answers can also use", $/proposal/catalogs)
opens = Field("Opens with", $/proposal/starters)
body = Column([label, title, purpose, ${hasGuidance ? "preference, " : ""}answers, opens])
${FRAME}`;

/** The card's button: Apply while it can be, and why not when it cannot. */
const applyState = ({ applied, here, idle, current, opensPreview }: Omit<ProposalState, "surfaceId"> & { idle: boolean }) => ({
  fresh: !applied, current,
  here,
  idle,
  label: applied ? "Applied" : !here ? "For another map" : !current ? "Draft changed" : opensPreview ? "Apply draft" : "Apply",
});

const REVIEW_CARD = `label = Heading("Suggested change", 2)
part = Column([Field($label, $value), Text($was, "caption")])
parts = Column(_template($/parts, part))
body = Column([label, parts])
${FRAME}`;

/** The card for proposal `id`, drawn on `surfaceId`. */
export function proposalCard(catalog: ComposedCatalog<ComponentApi>, id: string, proposal: AppProposal, surfaceId: string, opensPreview: boolean, before?: DraftParts): AgentToRendererMessage[] {
  const dataModel = {
    proposal: { id, ...shownParts(proposal) },
    ...(before ? { parts: changedParts(before, proposal) } : {}),
    apply: applyState({ applied: false, here: true, current: true, idle: true, opensPreview }),
  };
  return createSendUi(catalog.catalog, { macros: catalog.macros }).parse(before ? REVIEW_CARD : card(!!proposal.guidance), surfaceId)
    .map((message) => ("createSurface" in message ? { ...message, createSurface: { ...message.createSurface, dataModel } } : message));
}

/** What a card's button shows, once its proposal is applied, the map changed, or a turn started or ended. */
export function proposalState({ surfaceId, ...state }: ProposalState, idle: boolean): AgentToRendererMessage[] {
  return [{ version: "1.0", updateDataModel: { surfaceId, path: "/apply", value: applyState({ ...state, idle }) } }];
}
