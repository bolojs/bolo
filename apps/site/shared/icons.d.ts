declare module "~icons/*" {
  import type { ComponentType, SVGProps } from "react";
  const component: ComponentType<SVGProps<SVGSVGElement>>;
  export default component;
}

declare module "*.svg?url" {
  const url: string;
  export default url;
}
