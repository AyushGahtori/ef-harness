import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

export interface ThemeSelectOption {
  readonly value: string;
  readonly label: string;
  readonly group?: string;
  readonly disabled?: boolean;
}

export interface ThemeSelectProps {
  readonly value: string;
  readonly options: readonly ThemeSelectOption[];
  readonly onChange: (value: string) => void;
  readonly className?: string;
  readonly style?: React.CSSProperties;
  readonly disabled?: boolean;
  readonly placeholder?: string;
  readonly size?: "sm" | "md";
  readonly "aria-label"?: string;
  readonly "data-testid"?: string;
  readonly "data-field"?: string;
}

interface MenuPosition {
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly maxHeight: number;
  readonly placement: "bottom" | "top";
  readonly light: boolean;
}

function ChevronSvg({ open }: { readonly open: boolean }) {
  return (
    <svg
      className={`ef-cselect-chev ${open ? "open" : ""}`}
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M4.25 6.25L8 10L11.75 6.25"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function CheckSvg() {
  return (
    <svg
      className="ef-cselect-check"
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M3.5 8.25L6.5 11.25L12.5 4.75"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function ThemeSelect({
  value,
  options,
  onChange,
  className = "",
  style,
  disabled = false,
  placeholder = "Select…",
  size = "md",
  "aria-label": ariaLabel,
  "data-testid": dataTestId,
  "data-field": dataField,
}: ThemeSelectProps) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [menuPos, setMenuPos] = useState<MenuPosition | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const typeBufferRef = useRef<{ text: string; at: number }>({ text: "", at: 0 });
  const listboxId = useId();

  const selectedIndex = useMemo(
    () => options.findIndex((option) => option.value === value),
    [options, value],
  );
  const selected = selectedIndex >= 0 ? options[selectedIndex] : undefined;

  const firstEnabledIndex = (): number => options.findIndex((opt) => !opt.disabled);
  const lastEnabledIndex = (): number => {
    for (let i = options.length - 1; i >= 0; i -= 1) {
      if (!options[i]?.disabled) return i;
    }
    return -1;
  };
  const nextEnabledIndex = (from: number, dir: 1 | -1): number => {
    if (options.length === 0) return -1;
    for (let step = 1; step <= options.length; step += 1) {
      const idx = (from + dir * step + options.length) % options.length;
      if (!options[idx]?.disabled) return idx;
    }
    return -1;
  };

  const measure = (): MenuPosition | null => {
    const el = triggerRef.current;
    if (!el || typeof window === "undefined") return null;
    const rect = el.getBoundingClientRect();
    const gap = 6;
    const margin = 10;
    const spaceBelow = window.innerHeight - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    const flipTop = spaceBelow < 180 && spaceAbove > spaceBelow;
    const available = Math.max(120, Math.min(280, flipTop ? spaceAbove - gap : spaceBelow - gap));
    const width = Math.max(rect.width, 160);
    const maxLeft = Math.max(margin, window.innerWidth - width - margin);
    const left = Math.min(Math.max(margin, rect.left), maxLeft);
    const top = flipTop ? rect.top - gap : rect.bottom + gap;
    const light = Boolean(el.closest('[data-theme="light"]'));
    return { top, left, width, maxHeight: available, placement: flipTop ? "top" : "bottom", light };
  };

  const openMenu = () => {
    if (disabled || options.length === 0) return;
    setMenuPos(measure());
    setActiveIndex(selectedIndex >= 0 && !options[selectedIndex]?.disabled ? selectedIndex : firstEnabledIndex());
    setOpen(true);
  };

  const closeMenu = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  };

  const commit = (option: ThemeSelectOption) => {
    if (option.disabled) return;
    closeMenu(true);
    if (option.value !== value) onChange(option.value);
  };

  useEffect(() => {
    if (!open || typeof window === "undefined") return;
    const updatePosition = () => {
      const next = measure();
      if (next) setMenuPos(next);
    };
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      closeMenu(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeMenu(true);
      }
    };
    const onScroll = (event: Event) => {
      if (menuRef.current && event.target instanceof Node && menuRef.current.contains(event.target)) return;
      updatePosition();
    };
    window.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const item = menuRef.current?.querySelector<HTMLElement>(`[data-option-index="${String(activeIndex)}"]`);
    item?.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!open) openMenu();
      else setActiveIndex((prev) => nextEnabledIndex(prev < 0 ? selectedIndex : prev, 1));
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) openMenu();
      else setActiveIndex((prev) => nextEnabledIndex(prev < 0 ? selectedIndex : prev, -1));
      return;
    }
    if (event.key === "Home" && open) {
      event.preventDefault();
      setActiveIndex(firstEnabledIndex());
      return;
    }
    if (event.key === "End" && open) {
      event.preventDefault();
      setActiveIndex(lastEnabledIndex());
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (!open) {
        openMenu();
      } else if (activeIndex >= 0 && options[activeIndex]) {
        commit(options[activeIndex]!);
      } else {
        closeMenu(true);
      }
      return;
    }
    if (event.key === "Tab" && open) {
      closeMenu(false);
      return;
    }
    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const now = Date.now();
      const buf = now - typeBufferRef.current.at < 600 ? typeBufferRef.current.text + event.key.toLowerCase() : event.key.toLowerCase();
      typeBufferRef.current = { text: buf, at: now };
      const match = options.findIndex((opt) => !opt.disabled && opt.label.toLowerCase().startsWith(buf));
      if (match >= 0) {
        if (open) setActiveIndex(match);
        else onChange(options[match]!.value);
      }
    }
  };

  const renderedOptions = useMemo(() => {
    const items: React.ReactNode[] = [];
    let currentGroup: string | undefined = undefined;
    options.forEach((option, index) => {
      if (option.group && option.group !== currentGroup) {
        currentGroup = option.group;
        items.push(
          <div key={`grp:${option.group}:${String(index)}`} className="ef-cselect-group" role="presentation">
            {option.group}
          </div>,
        );
      }
      const isSelected = option.value === value;
      const isActive = index === activeIndex;
      items.push(
        <button
          key={`${option.value}:${String(index)}`}
          type="button"
          role="option"
          aria-selected={isSelected}
          aria-disabled={option.disabled || undefined}
          disabled={option.disabled}
          data-option-index={index}
          data-option-value={option.value}
          className={`ef-cselect-option${isSelected ? " is-selected" : ""}${isActive ? " is-active" : ""}${option.disabled ? " is-disabled" : ""}`}
          onMouseEnter={() => {
            if (!option.disabled) setActiveIndex(index);
          }}
          onMouseDown={(event) => {
            event.preventDefault();
          }}
          onClick={() => commit(option)}
        >
          <span className="ef-cselect-option-label">{option.label}</span>
          {isSelected ? <CheckSvg /> : null}
        </button>,
      );
    });
    return items;
  }, [options, value, activeIndex]);

  const portal =
    open && menuPos && typeof document !== "undefined"
      ? createPortal(
          <div
            ref={menuRef}
            id={listboxId}
            role="listbox"
            aria-label={ariaLabel}
            data-ef-select-menu="true"
            data-theme={menuPos.light ? "light" : undefined}
            className={`ef-cselect-menu is-${menuPos.placement}`}
            style={{
              top: menuPos.top,
              left: menuPos.left,
              width: menuPos.width,
              maxHeight: menuPos.maxHeight,
              transform: menuPos.placement === "top" ? "translateY(-100%)" : undefined,
            }}
          >
            {renderedOptions}
          </div>,
          document.body,
        )
      : null;

  return (
    <span
      className={`ef-cselect-wrap${size === "sm" ? " is-sm" : ""}${className ? ` ${className}` : ""}`}
      data-options={options.map((o) => o.label).join(" | ")}
      style={style}
    >
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-label={ariaLabel}
        data-testid={dataTestId}
        data-field={dataField}
        data-value={value}
        disabled={disabled}
        className={`ef-cselect-trigger${open ? " is-open" : ""}`}
        onClick={() => (open ? closeMenu(true) : openMenu())}
        onKeyDown={handleKeyDown}
      >
        <span className={`ef-cselect-value${!selected ? " is-placeholder" : ""}`}>
          {selected ? selected.label : placeholder}
        </span>
        <ChevronSvg open={open} />
      </button>
      {portal}
    </span>
  );
}
