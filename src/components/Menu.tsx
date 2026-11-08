import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "./Icon.tsx";
import { clampMenuPosition, nextEnabledIndex, type Point } from "./menuLogic.ts";

export interface MenuEntry {
  id: string;
  label: string;
  icon?: IconName;
  /** Present on toggles: they render as checkable items. */
  checked?: boolean;
  disabled?: boolean;
  /** Draws a divider above this item. */
  separated?: boolean;
  onSelect: () => void;
}

interface Props {
  /** Pointer or button position, in viewport coordinates. */
  at: Point;
  label: string;
  items: MenuEntry[];
  onClose: () => void;
  /** The button that opens the menu: it toggles it, so pressing it is not a click outside. */
  anchor?: { current: HTMLElement | null };
  /** "end": `at` is where the menu's right edge goes, for a button at the end of a bar. */
  align?: "start" | "end";
}

/**
 * Popup menu used by the player's gear button and the library's right click.
 * Rendered on document.body so no panel can clip it, above Webamp's windows.
 * Keyboard: arrows, Home, End, Enter, Space and Escape; Tab closes it.
 */
export function Menu({ at, label, items, onClose, anchor, align = "start" }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<Point | null>(null);
  const disabled = items.map((i) => Boolean(i.disabled));

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const start = align === "end" ? { x: at.x - r.width, y: at.y } : at;
    setPos(clampMenuPosition(start, { width: r.width, height: r.height }, { width: window.innerWidth, height: window.innerHeight }));
  }, [at, align]);

  // The first enabled item takes the focus, so the keyboard works from the start.
  useEffect(() => {
    const first = nextEnabledIndex(disabled, -1, 1);
    if (first >= 0) ref.current?.querySelectorAll<HTMLElement>("[role^=menuitem]")[first]?.focus();
    // Solo al abrir.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!ref.current?.contains(target) && !anchor?.current?.contains(target)) onClose();
    };
    const dismiss = () => onClose();
    // On the document too: Escape must work even if the focus never reached the menu.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
    };
  }, [onClose, anchor]);

  function onKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
    const nodes = Array.from(ref.current?.querySelectorAll<HTMLElement>("[role^=menuitem]") ?? []);
    const current = nodes.indexOf(document.activeElement as HTMLElement);
    const focus = (i: number) => {
      if (i >= 0) nodes[i]?.focus();
    };
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        focus(nextEnabledIndex(disabled, current, 1));
        break;
      case "ArrowUp":
        e.preventDefault();
        focus(nextEnabledIndex(disabled, current < 0 ? 0 : current, -1));
        break;
      case "Home":
        e.preventDefault();
        focus(nextEnabledIndex(disabled, -1, 1));
        break;
      case "End":
        e.preventDefault();
        focus(nextEnabledIndex(disabled, 0, -1));
        break;
      case "Escape":
        e.preventDefault();
        e.stopPropagation();
        onClose();
        break;
      case "Tab":
        onClose();
        break;
    }
    // Space and Enter must not reach the player's shortcuts (play/pause).
    e.stopPropagation();
  }

  return createPortal(
    <div
      ref={ref}
      className="menu"
      role="menu"
      aria-label={label}
      style={pos ? { left: pos.x, top: pos.y } : { left: at.x, top: at.y, visibility: "hidden" }}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          className={"menu-item" + (item.separated ? " separated" : "")}
          role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"}
          aria-checked={item.checked}
          disabled={item.disabled}
          onClick={() => {
            onClose();
            item.onSelect();
          }}
        >
          <span className="menu-icon">{item.icon ? <Icon name={item.icon} size={16} /> : null}</span>
          <span className="grow">{item.label}</span>
          {item.checked ? <Icon name="check" size={14} /> : null}
        </button>
      ))}
    </div>,
    document.body,
  );
}
