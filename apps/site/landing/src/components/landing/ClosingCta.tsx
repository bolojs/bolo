import { Button } from "../../../../shared/components/ui/Button";

/** Final call to action. The copy pill is hydrated by the page. */
export const ClosingHeading = () => (
  <h2 className="display-2" id="coda-title">
    Run your first project in this tab.
  </h2>
);

export const RunLiveButton = () => (
  <Button href="/sandbox/" arrow>
    Run it live
  </Button>
);
