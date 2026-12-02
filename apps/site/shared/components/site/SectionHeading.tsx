import type { ReactNode } from "react";

export interface SectionHeadingProps {
  id?: string;
  title: ReactNode;
  /** One sentence. No eyebrow, no second subtitle. */
  lead?: ReactNode;
}

/** Section title with an optional single lead sentence on the right. */
export const SectionHeading = ({ id, title, lead }: SectionHeadingProps) => (
  <div className="section-heading">
    <h2 id={id}>{title}</h2>
    {lead && <p>{lead}</p>}
  </div>
);
