import { createUniqueId } from "solid-js";
import { locale, t } from "../i18n/locale";

export function WoodblockSeal(props: { glyph: "報" | "券"; class: string }) {
  const ink = `woodblock-ink-${createUniqueId()}`;
  const isEn = () => locale() === "en";
  const stampText = () => (props.glyph === "報" ? t("報", "INFO") : t("券", "PASS"));
  return (
    <svg class={`woodblock-seal ${props.class}`} viewBox="0 0 76 76" aria-hidden="true">
      <defs>
        <filter id={ink} x="-10%" y="-10%" width="120%" height="120%">
          <feTurbulence type="fractalNoise" baseFrequency=".76" numOctaves="2" result="grain" />
          <feDisplacementMap in="SourceGraphic" in2="grain" scale="2.6" />
        </filter>
      </defs>
      <g filter={`url(#${ink})`}>
        <circle cx="38" cy="38" r="33" fill="none" stroke="currentColor" stroke-width="3" />
        <text
          x="38"
          y={isEn() ? "44.5" : "53"}
          text-anchor="middle"
          style={isEn() ? { "font-size": "18px", "letter-spacing": "0.04em" } : undefined}
        >{stampText()}</text>
      </g>
    </svg>
  );
}
