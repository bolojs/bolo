import { useCallback, useEffect, useRef, useState } from "react";
import { BrandMark } from "../../../../shared/components/site/BrandMark";

type Beat = 1 | 2 | 3;

const BEATS: ReadonlyArray<{ beat: Beat; title: string; body: string }> = [
  { beat: 1, title: "Files load into the tab", body: "Your project lives in the tab's own filesystem. Nothing uploads." },
  { beat: 2, title: "Node APIs run in the browser", body: "http, fs, crypto and npm packages, shimmed onto Web APIs." },
  { beat: 3, title: "localhost answers", body: "The server responds in the same tab. No backend, no container." },
];

const FILES = [
  { name: "server.js", size: "1 KB" },
  { name: "package.json", size: "412 B" },
  { name: "node_modules/", size: "in tab" },
];

const APIS = ["node:http", "node:fs", "node:crypto", "npm"];

const BEAT_MS = 2800;

export interface HowStageProps {
  /** First beat shown before JS runs (and the still frame without motion). */
  initialBeat?: Beat;
}

/**
 * "Node.js without a backend": a deterministic three-beat stage with a
 * narrated caption rail. Cycles only while visible; pressing a caption jumps
 * to that beat. Reduced motion renders the final beat as a still frame.
 */
export const HowStage = ({ initialBeat = 2 }: HowStageProps) => {
  const [beat, setBeat] = useState<Beat>(initialBeat);
  const [tick, setTick] = useState(0);
  const [still, setStill] = useState(false);
  // Bumped on a manual jump so the auto-advance timer restarts from there.
  const [manual, setManual] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const visible = useRef(true);

  const go = useCallback((next: Beat) => {
    setBeat(next);
    setTick((t) => t + 1);
    setManual((m) => m + 1);
  }, []);

  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setStill(true);
      setBeat(3);
      return;
    }
    const el = root.current;
    const io = el
      ? new IntersectionObserver(([entry]) => {
          visible.current = entry?.isIntersecting ?? true;
        })
      : null;
    if (el && io) io.observe(el);
    const timer = setInterval(() => {
      if (!visible.current) return;
      setBeat((b) => ((b % 3) + 1) as Beat);
      setTick((t) => t + 1);
    }, BEAT_MS);
    return () => {
      clearInterval(timer);
      io?.disconnect();
    };
  }, [manual]);

  return (
    <div ref={root} className={`how${still ? " is-still" : ""}`} data-beat={beat}>
      <div
        className="how-stage"
        role="img"
        aria-label="Your project files load into the browser tab, Node.js runs them there, and the server answers on a virtual localhost in the same tab."
      >
        <div className="how-col how-c1" key={`c1-${beat === 1 ? tick : "x"}`}>
          <div className="how-title">
            <span className="how-n">1</span>Your project
          </div>
          <div className="how-chips">
            {FILES.map((f) => (
              <div className="how-chip" key={f.name}>
                {f.name}
                <small>{f.size}</small>
              </div>
            ))}
          </div>
        </div>
        <div className="how-wire how-w1">
          <div className="how-lit" />
          <div className="how-pkt" key={`p1-${beat === 2 ? tick : "x"}`} />
        </div>
        <div className="how-col how-c2">
          <div className="how-title">
            <span className="how-n">2</span>
            <BrandMark className="how-mark" />
            Node.js in this tab
          </div>
          <div className="how-apis">
            {APIS.map((a) => (
              <span className="how-api" key={a}>
                {a}
              </span>
            ))}
          </div>
          <div className="how-proc">
            <b>›</b> node server.js
          </div>
        </div>
        <div className="how-wire how-w2">
          <div className="how-lit" />
          <div className="how-pkt" key={`p2-${beat === 3 ? tick : "x"}`} />
        </div>
        <div className="how-col how-c3">
          <div className="how-title">
            <span className="how-n">3</span>localhost:3000
          </div>
          <div className="how-resp">
            <span className="how-wait">waiting for a request…</span>
            <b>hello from this tab</b>
            <small>200 · served from the tab</small>
          </div>
        </div>
      </div>
      <div className="how-rail">
        {BEATS.map((b) => (
          <button
            type="button"
            className="how-beat"
            key={`${b.beat}-${beat === b.beat ? tick : "x"}`}
            aria-pressed={beat === b.beat}
            onClick={() => go(b.beat)}
          >
            <b>{b.title}</b>
            {b.body}
          </button>
        ))}
      </div>
    </div>
  );
};
