import { BrandMark } from "./BrandMark";

const LINKS = [
  { href: "/docs/api/", label: "API reference" },
  { href: "/docs/llms.txt", label: "llms.txt" },
  { href: "https://github.com/bolojs/bolo/releases", label: "Changelog" },
];

/** Footer: license and reference links only. Primary nav lives in NavPill. */
export const SiteFooter = () => (
  <footer className="site-footer">
    <div className="site-wrap site-footer-inner">
      <span className="site-footer-brand">
        <BrandMark />
        Apache 2.0
      </span>
      <nav aria-label="Reference">
        {LINKS.map((l) => (
          <a key={l.href} href={l.href}>
            {l.label}
          </a>
        ))}
      </nav>
    </div>
  </footer>
);
