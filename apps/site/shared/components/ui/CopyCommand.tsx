import { useState } from "react";
import IconCheck from "~icons/lucide/check";
import IconCopy from "~icons/lucide/copy";
import { cx } from "./cx";

export interface CopyCommandProps {
  command: string;
  className?: string;
}

/** Copyable install command pill. Hydrate with `client:visible`. */
export const CopyCommand = ({ command, className }: CopyCommandProps) => {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };
  return (
    <button
      type="button"
      className={cx("copy-command", className)}
      onClick={copy}
      aria-label={copied ? "Copied" : `Copy ${command}`}
    >
      <code>{command}</code>
      {copied ? <IconCheck className="text-success" /> : <IconCopy />}
    </button>
  );
};
