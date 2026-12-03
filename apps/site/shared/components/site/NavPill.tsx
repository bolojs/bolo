import IconGithub from "~icons/lucide/github";
import { BrandMark } from "./BrandMark";
import { cx } from "../ui/cx";

export type NavKey = "docs" | "compat" | "examples";

export const NAV_LINKS: ReadonlyArray<{ key: NavKey; href: string; label: string }> = [
  { key: "docs", href: "/docs/", label: "Docs" },
  { key: "compat", href: "/compat/", label: "Compatibility" },
  { key: "examples", href: "/examples/", label: "Examples" },
];

export const REPO_URL = "https://github.com/bolojs/bolo";

export interface NavPillProps {
  current?: NavKey | undefined;
  /** `float` overlays the page top (marketing pages); `bar` sits in flow (tools). */
  placement?: "float" | "bar";
}

/** Primary navigation. The footer never repeats these links. */
export const NavPill = ({ current, placement = "float" }: NavPillProps) => (
  <header className={cx("site-nav", placement === "bar" && "site-nav-bar")}>
    <nav className="nav-pill" aria-label="Primary">
      <a className="nav-brand" href="/" aria-label="bolo home">
        <BrandMark />
        <span>bolo</span>
      </a>
      {NAV_LINKS.map((l) => (
        <a
          key={l.key}
          className={cx("nav-link", current === l.key && "is-current")}
          href={l.href}
          aria-current={current === l.key ? "page" : undefined}
        >
          {l.label}
        </a>
      ))}
      <a className="btn btn-neutral btn-sm nav-cta" href={REPO_URL} target="_blank" rel="noopener noreferrer">
        <IconGithub />
        <span>Open source</span>
      </a>
    </nav>
  </header>
);
