/**
 * The browser half of `display.ts`. Values are shown as they are bound: a
 * number is formatted only where the model asks (`formatNumber`), since an id
 * or a code must not become "2,222".
 */

import { createComponentImplementation, type ReactCatalogComponent } from "@a2ui/react";

import { BADGE_TONES, badgeApi, fieldApi, headingApi, statApi } from "./display.js";

const shown = (value: unknown): string => (value == null ? "" : String(value));

export const heading = createComponentImplementation(headingApi, ({ props }) => {
  const level = props.level ?? 1;
  const Tag = (["h3", "h4", "h5"] as const)[level - 1] ?? "h3";
  return <Tag className={`a2ui-heading a2ui-heading-${level}`}>{shown(props.text)}</Tag>;
}) as ReactCatalogComponent;

export const field = createComponentImplementation(fieldApi, ({ props }) => (
  <div className="a2ui-field">
    <span className="a2ui-field-label">{shown(props.label)}</span>
    <span className="a2ui-field-value">{shown(props.value)}</span>
  </div>
)) as ReactCatalogComponent;

export const stat = createComponentImplementation(statApi, ({ props }) => (
  <div className="a2ui-stat">
    <span className="a2ui-stat-value">{shown(props.value)}</span>
    <span className="a2ui-stat-label">{shown(props.label)}</span>
  </div>
)) as ReactCatalogComponent;

export const badge = createComponentImplementation(badgeApi, ({ props }) => {
  const tone = (BADGE_TONES as readonly string[]).includes(String(props.tone)) ? String(props.tone) : "neutral";
  return <span className={`a2ui-badge a2ui-badge-${tone}`}>{shown(props.text)}</span>;
}) as ReactCatalogComponent;

export const DISPLAY_COMPONENTS = [heading, field, stat, badge];
