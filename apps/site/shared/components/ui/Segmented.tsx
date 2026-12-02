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

/** daisyUI `join` of pill buttons acting as a single-choice switch. */
export const Segmented = <T extends string>({ label, options, value, onChange, className }: SegmentedProps<T>) => (
  <div className={cx("join segmented", className)} role="radiogroup" aria-label={label}>
    {options.map((o) => (
      <button
        key={o.value}
        type="button"
        role="radio"
        aria-checked={o.value === value}
        className={cx("btn btn-sm join-item", o.value === value ? "btn-neutral" : "btn-ghost-line")}
        onClick={() => onChange(o.value)}
      >
        {o.label}
      </button>
    ))}
  </div>
);
