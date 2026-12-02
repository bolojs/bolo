import type { ComponentPropsWithoutRef, ReactNode } from "react";
import IconArrowRight from "~icons/lucide/arrow-right";
import { cx } from "./cx";

export type ButtonVariant = "primary" | "ghost" | "dark";
export type ButtonSize = "md" | "sm";

export interface ButtonProps extends ComponentPropsWithoutRef<"a"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Trailing arrow orb. Use on the single primary action of a section. */
  arrow?: boolean;
  icon?: ReactNode;
}

const VARIANT: Record<ButtonVariant, string> = {
  primary: "btn-primary",
  ghost: "btn-ghost-line",
  dark: "btn-neutral",
};

/** daisyUI `btn` rendered as a link. All site CTAs are navigations. */
export const Button = ({
  variant = "primary",
  size = "md",
  arrow = false,
  icon,
  className,
  children,
  ...props
}: ButtonProps) => (
  <a className={cx("btn group", VARIANT[variant], size === "sm" && "btn-sm", className)} {...props}>
    {icon}
    <span>{children}</span>
    {arrow && (
      <span className="btn-orb" aria-hidden="true">
        <IconArrowRight />
      </span>
    )}
  </a>
);
