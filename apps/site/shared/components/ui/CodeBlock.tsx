import { highlight } from "./highlight";
import { cx } from "./cx";

export interface CodeBlockProps {
  code: string;
  /** File name shown in the header bar. Omit for a bare block. */
  filename?: string;
  lineNumbers?: boolean;
  size?: "md" | "sm";
  className?: string;
}

/** Static, build-time highlighted code on a surface card. */
export const CodeBlock = ({ code, filename, lineNumbers = true, size = "md", className }: CodeBlockProps) => {
  const lines = highlight(code.replace(/\n$/, ""));
  return (
    <figure className={cx("code-card", size === "sm" && "code-card-sm", className)}>
      {filename && <figcaption className="code-card-head">{filename}</figcaption>}
      <pre className="code-card-body">
        <code>
          {lines.map((tokens, i) => (
            <span className="code-line" key={i}>
              {lineNumbers && (
                <span className="code-ln" aria-hidden="true">
                  {i + 1}
                </span>
              )}
              <span>
                {tokens.map((t, j) =>
                  t.kind === "plain" ? (
                    t.text
                  ) : (
                    <span key={j} className={`tok-${t.kind}`}>
                      {t.text}
                    </span>
                  ),
                )}
                {tokens.length === 0 && "​"}
              </span>
            </span>
          ))}
        </code>
      </pre>
    </figure>
  );
};
