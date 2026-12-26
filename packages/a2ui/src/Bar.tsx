/** A bar as long as `share` of its track, at most all of it, in the theme's colour: a Table's column, a Meter. */
export function Bar({ share }: { readonly share: number }) {
  return (
    <span className="a2ui-bar-track" aria-hidden="true">
      {share > 0 && <span className="a2ui-bar" style={{ width: `${Math.min(share, 1) * 100}%` }} />}
    </span>
  );
}
