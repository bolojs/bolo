import { SectionHeading } from "../../../../shared/components/site/SectionHeading";

export const FAQ = [
  {
    q: "What is bolo?",
    a: "An open-source JavaScript runtime that runs Node.js code in your browser tab: npm installs, scripts and dev servers, with no server or account.",
  },
  {
    q: "How is this different from WebContainers?",
    a: "bolo is open source under Apache 2.0 and every shim is inspectable. The compatibility page compares both runtimes check by check.",
  },
  {
    q: "What can it run?",
    a: "HTTP servers, npm installs, test suites, worker threads and most of the Node API surface. Each package's status is re-measured every night.",
  },
  {
    q: "Does my code leave the machine?",
    a: "No. Files, installs and execution stay in the browser tab. There is no bolo server to upload to.",
  },
  {
    q: "Which browsers work?",
    a: "Chrome and other Chromium browsers fully. Firefox and Safari run most projects; a few APIs are still catching up.",
  },
];

/** Straight answers. No links: each answer stands on its own. */
export const Faq = () => (
  <section className="landing-sec" aria-labelledby="faq-title">
    <div className="site-wrap">
      <SectionHeading id="faq-title" title="Straight answers." />
      <dl className="landing-faq">
        {FAQ.map(({ q, a }) => (
          <div className="landing-faq-row" key={q}>
            <dt>{q}</dt>
            <dd>{a}</dd>
          </div>
        ))}
      </dl>
    </div>
  </section>
);
