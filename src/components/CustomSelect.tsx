import { createEffect, createMemo, createSignal, createUniqueId } from "solid-js";
import { For, Portal, Show, type JSX } from "@solidjs/web";
import { t } from "../i18n/locale";
import { ApiIcon, type ApiIconName } from "./ApiIcon";
import { topSheetElement } from "./Sheet";
import "./customSelect.css";

export interface CustomSelectOption {
  value: string;
  label: string;
  detail?: string;
  disabled?: boolean;
}

export interface CustomSelectGroup {
  label: string;
  options: readonly CustomSelectOption[];
}

export interface CustomSelectProps {
  value: string;
  options?: readonly CustomSelectOption[];
  groups?: readonly CustomSelectGroup[];
  placeholder?: string;
  disabled?: boolean;
  locked?: boolean;
  wrapSelected?: boolean;
  ariaLabel?: string;
  class?: string;
  leadingIcon?: ApiIconName;
  leading?: JSX.Element;
  selectedContent?: JSX.Element;
  triggerRef?: (el: HTMLButtonElement) => void;
  onChange: (value: string) => void;
}

export function CustomSelect(props: CustomSelectProps) {
  const baseId = createUniqueId();
  const listboxId = `${baseId}-listbox`;
  const optionId = (index: number) => `${baseId}-opt-${index}`;
  const [open, setOpen] = createSignal(false);
  const [highlighted, setHighlighted] = createSignal(-1);
  const [menuStyle, setMenuStyle] = createSignal<JSX.CSSProperties>({});
  let triggerRef!: HTMLButtonElement;
  let menuRef: HTMLDivElement | undefined;
  let openedHost: HTMLElement | undefined;

  const groupedWithOffsets = createMemo(() => {
    const groups = props.groups ?? [];
    let offset = 0;
    return groups.map(group => {
      const startOffset = offset;
      offset += group.options.length;
      return { group, startOffset };
    });
  });

  const flatOptions = createMemo<CustomSelectOption[]>(() => {
    if (props.groups?.length) {
      return props.groups.flatMap(g => g.options);
    }
    return [...(props.options ?? [])];
  });

  const selectedOption = createMemo(() =>
    flatOptions().find(opt => opt.value === props.value),
  );

  const portalHost = () => topSheetElement() ?? (typeof document !== "undefined" ? document.body : undefined);

  function positionMenu(): boolean {
    if (!triggerRef || typeof window === "undefined") return false;
    const rect = triggerRef.getBoundingClientRect();
    const host = portalHost();
    const vv = window.visualViewport;
    const vpHeight = vv ? vv.height : window.innerHeight;
    const vpTop = vv ? vv.offsetTop : 0;
    const vpBottom = vpTop + vpHeight;
    const hostRect = host && host !== document.body
      ? host.getBoundingClientRect()
      : { left: 0, top: vpTop, width: window.innerWidth, height: vpHeight, bottom: vpBottom };
    const visibleTop = Math.max(hostRect.top, vpTop);
    const visibleBottom = Math.min(hostRect.top + hostRect.height, vpBottom);
    if (rect.bottom < visibleTop || rect.top > visibleBottom) return false;

    const spaceBelow = Math.max(0, visibleBottom - rect.bottom - 10);
    const spaceAbove = Math.max(0, rect.top - visibleTop - 10);
    const openUp = spaceBelow < 180 && spaceAbove > spaceBelow;
    const available = openUp ? spaceAbove : spaceBelow;
    const maxHeight = Math.max(48, Math.min(300, available));
    const clampedWidth = Math.min(Math.max(rect.width, 160), Math.max(120, hostRect.width - 16));
    const maxLeft = hostRect.left + hostRect.width - clampedWidth - 8;
    const left = Math.max(hostRect.left + 8, Math.min(rect.left, maxLeft));

    setMenuStyle({
      position: "fixed",
      left: `${Math.round(left)}px`,
      width: `${Math.round(clampedWidth)}px`,
      "max-height": `${Math.round(maxHeight)}px`,
      ...(openUp
        ? { bottom: `${Math.round(vpBottom - rect.top + 4)}px`, top: "auto" }
        : { top: `${Math.round(rect.bottom + 4)}px`, bottom: "auto" }),
    });
    return true;
  }

  function closeMenu(restoreFocus = false): void {
    openedHost = undefined;
    setOpen(false);
    setHighlighted(-1);
    if (restoreFocus) triggerRef?.focus({ preventScroll: true });
  }

  function openMenu(): void {
    if (props.disabled) return;
    if (!positionMenu()) return;
    openedHost = portalHost();
    const list = flatOptions();
    const idx = list.findIndex(opt => opt.value === props.value && !opt.disabled);
    setHighlighted(idx >= 0 ? idx : list.findIndex(opt => !opt.disabled));
    setOpen(true);
    queueMicrotask(() => {
      const selectedEl = menuRef?.querySelector<HTMLElement>('[aria-selected="true"]');
      selectedEl?.scrollIntoView({ block: "nearest" });
    });
  }

  function selectValue(value: string): void {
    if (value !== props.value) props.onChange(value);
    closeMenu(true);
  }

  function moveHighlight(delta: 1 | -1): void {
    const list = flatOptions();
    if (!list.length) return;
    const current = highlighted();
    let idx = current < 0 ? (delta > 0 ? -1 : 0) : current;
    for (let step = 0; step < list.length; step++) {
      idx = (idx + delta + list.length) % list.length;
      if (!list[idx]?.disabled) {
        setHighlighted(idx);
        const itemEl = menuRef?.querySelector<HTMLElement>(`[data-option-index="${idx}"]`);
        itemEl?.scrollIntoView({ block: "nearest" });
        return;
      }
    }
  }

  // Close immediately if disabled flips true or another sheet opens on top.
  createEffect(() => ({ disabled: Boolean(props.disabled), host: portalHost(), isOpen: open() }), ({ disabled, host, isOpen }) => {
    if (!isOpen) return;
    if (disabled || (openedHost && host !== openedHost)) closeMenu(false);
  });

  createEffect(open, (isOpen) => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeMenu(true);
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        moveHighlight(1);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        moveHighlight(-1);
      } else if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        event.stopPropagation();
        const opt = flatOptions()[highlighted()];
        if (opt && !opt.disabled) selectValue(opt.value);
      } else if (event.key === "Tab") {
        closeMenu(false);
      }
    };
    const onScroll = (event: Event) => {
      const target = event.target as Node | null;
      if (target && menuRef?.contains(target)) return;
      if (!positionMenu()) closeMenu(false);
    };
    const onResize = () => {
      if (!positionMenu()) closeMenu(false);
    };
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onResize);
    window.visualViewport?.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onResize);
      window.visualViewport?.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll, true);
    };
  });

  const renderOption = (opt: CustomSelectOption, index: number) => {
    const isSelected = () => opt.value === props.value;
    const isActive = () => highlighted() === index;
    return (
      <button
        id={optionId(index)}
        type="button"
        role="option"
        tabindex={-1}
        class="custom-select-option"
        data-option-index={index}
        data-highlighted={isActive() ? "true" : undefined}
        aria-selected={isSelected() ? "true" : "false"}
        disabled={opt.disabled}
        onPointerEnter={(event) => {
          if (event.pointerType === "touch" || opt.disabled) return;
          setHighlighted(index);
        }}
        onClick={() => { if (!opt.disabled) selectValue(opt.value); }}
      >
        <span class="custom-select-option-copy">
          <span class="custom-select-option-label">{opt.label}</span>
          <Show when={opt.detail}><small class="custom-select-option-detail">{opt.detail}</small></Show>
        </span>
        <Show when={isSelected()}>
          <ApiIcon name="check" size={14} class="custom-select-option-check" />
        </Show>
      </button>
    );
  };

  return (
    <div
      class={`custom-select ${props.class ?? ""}`.trim()}
      data-open={open() ? "true" : undefined}
      data-wrap={props.wrapSelected ? "true" : undefined}
    >
      <button
        ref={(el) => { triggerRef = el; props.triggerRef?.(el); }}
        type="button"
        role="combobox"
        class="custom-select-trigger"
        disabled={props.disabled}
        aria-label={props.ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open() ? "true" : "false"}
        aria-controls={open() ? listboxId : undefined}
        aria-activedescendant={open() && highlighted() >= 0 ? optionId(highlighted()) : undefined}
        onClick={() => open() ? closeMenu(false) : openMenu()}
        onKeyDown={(event) => {
          if (open()) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            openMenu();
          }
        }}
      >
        <Show when={props.leading}>{props.leading}</Show>
        <Show when={!props.leading && props.leadingIcon}>{icon => <ApiIcon name={icon()} size={16} class="custom-select-leading" />}</Show>
        <span class="custom-select-value">
          <Show when={props.selectedContent} fallback={
            <>
              <span class="custom-select-value-text">{selectedOption()?.label ?? props.placeholder ?? t("選択", "Select")}</span>
              <Show when={selectedOption()?.detail}>{detail => <small class="custom-select-value-detail">{detail()}</small>}</Show>
            </>
          }>
            {props.selectedContent}
          </Show>
        </span>
        <ApiIcon name={props.locked ? "lock" : "chevron-down"} size={14} class="custom-select-chevron" />
      </button>
      <Show when={open() && portalHost()}>
        {host => (
          <Portal mount={host()}>
            <div
              class="custom-select-backdrop"
              aria-hidden="true"
              data-sheet-no-swipe=""
              onPointerDown={(event) => {
                event.preventDefault();
                event.stopPropagation();
                closeMenu(false);
              }}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
              }}
            />
            <div
              id={listboxId}
              ref={menuRef}
              class="custom-select-menu"
              role="listbox"
              aria-label={props.ariaLabel}
              style={menuStyle()}
              data-sheet-no-swipe=""
            >
              <Show when={props.groups?.length} fallback={
                <For each={flatOptions()}>{(opt, idx) => renderOption(opt, idx())}</For>
              }>
                <For each={groupedWithOffsets()}>{entry => (
                  <div class="custom-select-group" role="group" aria-label={entry.group.label}>
                    <div class="custom-select-group-label mono">{entry.group.label}</div>
                    <For each={entry.group.options}>{(opt, idx) => renderOption(opt, entry.startOffset + idx())}</For>
                  </div>
                )}</For>
              </Show>
            </div>
          </Portal>
        )}
      </Show>
    </div>
  );
}
