import { useEffect, useState, type ComponentType, type SVGProps } from "react";
import { cx } from "../../../../shared/components/ui/cx";

export interface RollerWord {
  label: string;
  /** Full-color product mark (unplugin-icons `logos` set). */
  Icon: ComponentType<SVGProps<SVGSVGElement>>;
}

export interface WordRollerProps {
  words: ReadonlyArray<RollerWord>;
  /** Milliseconds each word stays on screen. */
  interval?: number;
}

/**
 * Rotating product name in the hero headline. Server-renders the first word
 * so the headline reads correctly without JS; reduced motion keeps it still.
 */
export const WordRoller = ({ words, interval = 2400 }: WordRollerProps) => {
  const [index, setIndex] = useState(0);
  const [prev, setPrev] = useState<number | null>(null);

  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches || words.length < 2) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    const start = setTimeout(() => {
      const step = () =>
        setIndex((i) => {
          setPrev(i);
          return (i + 1) % words.length;
        });
      step();
      timer = setInterval(step, interval);
    }, 900);
    return () => {
      clearTimeout(start);
      if (timer) clearInterval(timer);
    };
  }, [words.length, interval]);

  return (
    <span className="landing-roller">
      <span className="sr-only">{words[0]?.label}</span>
      {words.map(({ label, Icon }, i) => (
        <span
          key={label}
          className={cx("landing-roller-word", i === index && "is-on", i === prev && "is-out")}
          aria-hidden="true"
        >
          <Icon className="landing-roller-icon" />
          <b data-label={label} />
        </span>
      ))}
    </span>
  );
};
