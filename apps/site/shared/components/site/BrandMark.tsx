import markUrl from "../../assets/mark.svg?url";
import { cx } from "../ui/cx";

/** bolo logomark. Decorative: pair it with visible text or an aria-label. */
export const BrandMark = ({ className }: { className?: string }) => (
  <img className={cx("brand-mark", className)} src={markUrl} width={29} height={29} alt="" aria-hidden="true" />
);
