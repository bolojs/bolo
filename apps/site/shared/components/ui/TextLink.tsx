import type { ComponentPropsWithoutRef } from "react";
import IconArrowRight from "~icons/lucide/arrow-right";
import { cx } from "./cx";

/** Quiet secondary action: accent-ink text with a sliding arrow. */
export const TextLink = ({ className, children, ...props }: ComponentPropsWithoutRef<"a">) => (
  <a className={cx("text-link group", className)} {...props}>
    <span>{children}</span>
    <IconArrowRight className="text-link-arrow" aria-hidden="true" />
  </a>
);
