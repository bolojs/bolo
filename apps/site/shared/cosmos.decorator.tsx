import type { DecoratorProps } from "react-cosmos/client";
import "./tokens.css";

/** Global decorator: every fixture renders on the bolo theme. */
export default function CosmosDecorator({ children }: DecoratorProps) {
  return <div className="cosmos-stage">{children}</div>;
}
