import { HowStage } from "../motion/HowStage";
import { TextLink } from "../../../../shared/components/ui/TextLink";
import { SectionHeading } from "../../../../shared/components/site/SectionHeading";

export interface HowItWorksProps {
  passing: number;
  total: number;
}

/** Static frame of the stage; the Astro page hydrates HowStage in place. */
export const HowItWorksProof = ({ passing, total }: HowItWorksProps) => (
  <div className="landing-proof">
    <div className="landing-proof-num">
      {passing}
      <span>/{total}</span>
    </div>
    <p>popular npm packages and Node modules pass, re-measured every night.</p>
    <TextLink href="/compat/">See the matrix</TextLink>
  </div>
);

export const HowItWorksHeading = () => (
  <SectionHeading
    id="how-title"
    title="Node.js without a backend."
    lead="Press run and everything happens where the project already is, inside the browser tab."
  />
);

export { HowStage };
