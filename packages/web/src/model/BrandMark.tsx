/** The product's mark, "ax" (Agentic Experience) on a hexagon in the Builder's amber: on the sign-in page and at the head of the Builder's pages. */

import { useId } from "react";

export function BrandMark({ className }: { readonly className?: string }) {
  const fill = useId();
  return (
    <svg className={className ? `brand-mark ${className}` : "brand-mark"} viewBox="0 0 100 112" aria-hidden="true">
      <defs>
        <linearGradient id={fill} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" style={{ stopColor: "var(--builder-mark-top)" }} />
          <stop offset="1" style={{ stopColor: "var(--builder-mark-bottom)" }} />
        </linearGradient>
      </defs>
      <path d="M50 3 93 28v56L50 109 7 84V28Z" fill={`url(#${fill})`} />
      <path d="M50 3 93 28 50 53 7 28Z" fill="#fff" opacity=".12" />
      <text x="50" y="71" textAnchor="middle" fill="#fff">ax</text>
    </svg>
  );
}
