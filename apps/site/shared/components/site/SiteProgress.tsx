/** Thin top loading bar. Visibility is pure CSS: it shows while any
 *  client-only `astro-island` on the page is still `:empty` (JS not yet
 *  hydrated) and hides itself once every island has rendered content.
 *  Render once per page; static, no client directive needed. */
export const SiteProgress = () => <div className="site-progress" aria-hidden="true" />;
