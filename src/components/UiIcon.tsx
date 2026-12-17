import type { JSX } from "@solidjs/web";
import "./uiIcon.css";

export type UiIconName =
  | "pause"
  | "volume"
  | "volume-mute"
  | "repeat"
  | "repeat-one"
  | "pip"
  | "mini-bar"
  | "expand"
  | "list"
  | "rewind-15"
  | "forward-15"
  | "tuck-left"
  | "tuck-right"
  | "split"
  | "merge"
  | "chevron-left"
  | "branch"
  | "worktree"
  | "globe"
  | "video"
  | "audio"
  | "markdown"
  | "file-html"
  | "wrap"
  | "eye"
  | "eye-off"
  | "zoom-in"
  | "zoom-out"
  | "arrow-up"
  | "arrow-down"
  | "settings";

function iconPaths(name: UiIconName): JSX.Element {
  switch (name) {
    case "pause":
      return <>
        <rect x="6" y="4.5" width="4.2" height="15" fill="currentColor" stroke="none" />
        <rect x="13.8" y="4.5" width="4.2" height="15" fill="currentColor" stroke="none" />
      </>;
    case "volume":
      return <>
        <path d="M4.5 9.5H8.5L13.5 5.5V18.5L8.5 14.5H4.5Z" />
        <path d="M16.5 9.2A4.2 4.2 0 0 1 16.5 14.8" />
        <path d="M19 6.8A7.5 7.5 0 0 1 19 17.2" />
      </>;
    case "volume-mute":
      return <>
        <path d="M4.5 9.5H8.5L13.5 5.5V18.5L8.5 14.5H4.5Z" />
        <path d="M16.5 9.5L21 14.5M21 9.5L16.5 14.5" />
      </>;
    case "repeat":
      return <>
        <path d="M17 4.5L20 7.5L17 10.5" />
        <path d="M4.5 11.5V9.5A2 2 0 0 1 6.5 7.5H20" />
        <path d="M7 19.5L4 16.5L7 13.5" />
        <path d="M19.5 12.5V14.5A2 2 0 0 1 17.5 16.5H4" />
      </>;
    case "repeat-one":
      return <>
        <path d="M17 4.5L20 7.5L17 10.5" />
        <path d="M4.5 11.5V9.5A2 2 0 0 1 6.5 7.5H20" />
        <path d="M7 19.5L4 16.5L7 13.5" />
        <path d="M19.5 12.5V14.5A2 2 0 0 1 17.5 16.5H4" />
        <path d="M11.2 10.5L12.4 9.5V14.5" stroke-width="1.8" />
      </>;
    case "pip":
      return <>
        <rect x="3.5" y="5" width="17" height="14" />
        <rect x="11.5" y="11" width="6.5" height="5.5" fill="currentColor" stroke="none" />
      </>;
    case "mini-bar":
      return <>
        <rect x="3.5" y="5" width="17" height="14" stroke-opacity="0.45" />
        <rect x="3.5" y="14" width="17" height="5" fill="currentColor" stroke="none" />
      </>;
    case "expand":
      return <>
        <path d="M14.5 4.5H19.5V9.5M19.5 4.5L13.5 10.5" />
        <path d="M9.5 19.5H4.5V14.5M4.5 19.5L10.5 13.5" />
      </>;
    case "list":
      return <>
        <path d="M4.5 7H19.5M4.5 12H15.5M4.5 17H13.5" />
        <path d="M17.5 14L20.5 16L17.5 18Z" fill="currentColor" stroke="none" />
      </>;
    case "rewind-15":
      return <>
        <path d="M8.5 5.5L5 8.5L8.5 11.5" />
        <path d="M5.5 8.5H13A5.5 5.5 0 1 1 7.8 15.8" />
        <text x="12.2" y="16" text-anchor="middle" font-size="6.4" font-weight="800" font-family="var(--mono-font)" fill="currentColor" stroke="none">15</text>
      </>;
    case "forward-15":
      return <>
        <path d="M15.5 5.5L19 8.5L15.5 11.5" />
        <path d="M18.5 8.5H11A5.5 5.5 0 1 0 16.2 15.8" />
        <text x="11.8" y="16" text-anchor="middle" font-size="6.4" font-weight="800" font-family="var(--mono-font)" fill="currentColor" stroke="none">15</text>
      </>;
    case "tuck-left":
      return <>
        <path d="M5 4.5V19.5" />
        <path d="M19 12H9.5M13.5 8L9.5 12L13.5 16" />
      </>;
    case "tuck-right":
      return <>
        <path d="M19 4.5V19.5" />
        <path d="M5 12H14.5M10.5 8L14.5 12L10.5 16" />
      </>;
    case "split":
      return <>
        <rect x="4" y="4.5" width="16" height="6" />
        <rect x="4" y="13.5" width="16" height="6" />
      </>;
    case "merge":
      return <>
        <path d="M4.5 6.5H19.5V17.5H4.5Z" />
        <path d="M9 12H15M12 9V15" />
      </>;
    case "chevron-left":
      return <path d="M15 5.5L8.5 12L15 18.5" />;
    case "branch":
      return <>
        <circle cx="7" cy="6.5" r="2.2" />
        <circle cx="7" cy="17.5" r="2.2" />
        <circle cx="17" cy="9.5" r="2.2" />
        <path d="M7 8.7V15.3M17 11.7V12.5A4 4 0 0 1 13 16.5H9.2" />
      </>;
    case "worktree":
      return <>
        <path d="M4.5 5.5H11L13 8H19.5V18.5H4.5Z" />
        <path d="M9 13.5H15M12 10.5V16.5" />
      </>;
    case "globe":
      return <>
        <circle cx="12" cy="12" r="8" />
        <ellipse cx="12" cy="12" rx="3.8" ry="8" />
        <path d="M4.3 12H19.7" />
      </>;
    case "video":
      return <>
        <rect x="3.5" y="6" width="17" height="12" />
        <path d="M10 9.2L15.2 12L10 14.8Z" fill="currentColor" stroke="none" />
      </>;
    case "audio":
      return <>
        <path d="M5 10V14M9 7V17M13 5V19M17 8.5V15.5M20.5 10.5V13.5" />
      </>;
    case "markdown":
      return <>
        <rect x="3.5" y="5.5" width="17" height="13" />
        <path d="M6.5 15V9L9.2 12L12 9V15" />
        <path d="M16 9V14.5M14 12.5L16 14.5L18 12.5" />
      </>;
    case "file-html":
      return <>
        <path d="M8.5 7.5L4 12L8.5 16.5" />
        <path d="M15.5 7.5L20 12L15.5 16.5" />
        <path d="M13.5 6L10.5 18" />
      </>;
    case "wrap":
      return <>
        <path d="M4.5 6.5H19.5" />
        <path d="M4.5 12H16.5A2.5 2.5 0 0 1 16.5 17H11.5" />
        <path d="M13.5 15L11.5 17L13.5 19" />
        <path d="M4.5 17H8" />
      </>;
    case "eye":
      return <>
        <path d="M3 12C5.2 8 8.3 6 12 6C15.7 6 18.8 8 21 12C18.8 16 15.7 18 12 18C8.3 18 5.2 16 3 12Z" />
        <circle cx="12" cy="12" r="2.6" />
      </>;
    case "eye-off":
      return <>
        <path d="M4 4L20 20" />
        <path d="M9.9 6.3A9.5 9.5 0 0 1 12 6C15.7 6 18.8 8 21 12A13.5 13.5 0 0 1 17.8 15.8" />
        <path d="M6.2 8.2A13.5 13.5 0 0 0 3 12C5.2 16 8.3 18 12 18A9.5 9.5 0 0 0 14.2 17.7" />
      </>;
    case "zoom-in":
      return <>
        <circle cx="10.8" cy="10.8" r="6" />
        <path d="M15.3 15.3L19.8 19.8" />
        <path d="M10.8 8.2V13.4M8.2 10.8H13.4" />
      </>;
    case "zoom-out":
      return <>
        <circle cx="10.8" cy="10.8" r="6" />
        <path d="M15.3 15.3L19.8 19.8" />
        <path d="M8.2 10.8H13.4" />
      </>;
    case "arrow-up":
      return <path d="M12 19V5.5M6.5 11L12 5.5L17.5 11" />;
    case "arrow-down":
      return <path d="M12 5V18.5M6.5 13L12 18.5L17.5 13" />;
    case "settings":
      return <>
        <circle cx="12" cy="12" r="3" />
        <circle cx="12" cy="12" r="6.2" />
        <path d="M12 3.5V5.8M12 18.2V20.5M3.5 12H5.8M18.2 12H20.5M6 6L7.6 7.6M16.4 16.4L18 18M18 6L16.4 7.6M7.6 16.4L6 18" />
      </>;
  }
}

export function UiIcon(props: { name: UiIconName; size?: number; class?: string }) {
  const size = () => props.size ?? 18;
  return (
    <svg
      aria-hidden="true"
      class={props.class ? `ui-icon ${props.class}` : "ui-icon"}
      width={size()}
      height={size()}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.9"
      stroke-linecap="square"
      stroke-linejoin="miter"
    >
      {iconPaths(props.name)}
    </svg>
  );
}

export function WaveMeter(props: { active: boolean; class?: string }) {
  return (
    <span aria-hidden="true" class={props.class ? `ui-wave ${props.class}` : "ui-wave"} data-active={props.active ? "true" : undefined}>
      <i /><i /><i /><i />
    </span>
  );
}

export function SignalSpinner(props: { size?: number; class?: string }) {
  return (
    <span
      aria-hidden="true"
      class={props.class ? `ui-spinner ${props.class}` : "ui-spinner"}
      style={{ "--ui-spin-size": `${props.size ?? 20}px` }}
    />
  );
}
