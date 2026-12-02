import type { ReactNode } from "react";
import { cx } from "./cx";

export interface IconTileProps {
  children: ReactNode;
  size?: "md" | "sm";
  className?: string;
}

/** Rounded elevated square that frames a single icon. */
export const IconTile = ({ children, size = "md", className }: IconTileProps) => (
  <span className={cx("icon-tile", size === "sm" && "icon-tile-sm", className)} aria-hidden="true">
    {children}
  </span>
);
