import { useLayoutEffect, useRef, useState } from "react";
import { cx } from "./cx";

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
}

export interface SegmentedProps<T extends string> {
  label: string;
  options: ReadonlyArray<SegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  className?: string;
}

interface Thumb {
  x: number;
  width: number;
}

/** daisyUI `join` of pill buttons acting as a single-choice switch. */
export const Segmented = <T extends string>({
  label,
  options,
  value,
  onChange,
  className,
}: SegmentedProps<T>) => {
  const wrapRef = useRef<HTMLDivElement>(null);
  const btnRefs = useRef(new Map<T, HTMLButtonElement>());
  const [thumb, setThumb] = useState<Thumb | null>(null);

  // The thumb is measured from the active button so it slides between
  // differently-sized labels. Re-measure on value/option changes and whenever
  // the control resizes (fonts, viewport).
  useLayoutEffect(() => {
    const measure = () => {
      const wrap = wrapRef.current;
      const btn = btnRefs.current.get(value);
      if (!wrap || !btn) return;
      setThumb({ x: btn.offsetLeft, width: btn.offsetWidth });
    };
    measure();
    const wrap = wrapRef.current;
    if (!wrap || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [value, options]);

  return (
    <div ref={wrapRef} className={cx("segmented relative inline-flex", className)}>
      <span
        aria-hidden="true"
        className="segmented-thumb"
        style={
          thumb
            ? { transform: `translateX(${thumb.x}px)`, width: thumb.width, opacity: 1 }
            : { opacity: 0 }
        }
      />
      <div className="join" role="radiogroup" aria-label={label}>
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={o.value === value}
            ref={(el) => {
              if (el) btnRefs.current.set(o.value, el);
              else btnRefs.current.delete(o.value);
            }}
            className={cx(
              "btn btn-sm join-item relative",
              o.value === value ? "btn-neutral" : "btn-ghost-line",
            )}
            onClick={() => onChange(o.value)}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
};
