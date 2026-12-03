import IconArrowRight from "~icons/lucide/arrow-right";
import { Button } from "./Button";

export default {
  Primary: <Button href="/docs/" arrow>Read the docs</Button>,
  Ghost: <Button variant="ghost" href="/compat/" icon={<IconArrowRight />}>
    See compatibility
  </Button>,
  Small: <Button variant="dark" size="sm" href="https://github.com/bolojs/bolo">
    Open source
  </Button>,
};
