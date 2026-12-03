import { useState } from "react";
import { Segmented } from "./Segmented";

type Layer = "packages" | "runtimes";

const OPTIONS = [
  { value: "packages", label: "bolo packages" },
  { value: "runtimes", label: "vs. other runtimes" },
] as const;

const Demo = () => {
  const [value, setValue] = useState<Layer>("packages");
  return (
    <Segmented
      label="Compatibility layer"
      options={OPTIONS}
      value={value}
      onChange={setValue}
    />
  );
};

export default Demo;
