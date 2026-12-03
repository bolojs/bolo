import React, { useState } from "react";
import { Segmented } from "../../../shared/components/ui/Segmented";
import { HeatCalendar } from "./HeatCalendar";
import { ParityLayer } from "./ParityLayer";

type Layer = "packages" | "runtimes";

type CompatLayersProps = React.ComponentProps<typeof HeatCalendar> &
  Omit<React.ComponentProps<typeof ParityLayer>, "rows" | "columns"> & {
    parityColumns: React.ComponentProps<typeof ParityLayer>["columns"];
    parityRows: React.ComponentProps<typeof ParityLayer>["rows"];
    id?: string;
  };

/**
 * Layer switch above the heatmap: the npm-package matrix (HeatCalendar) and
 * the runtime parity tile grid (ParityLayer) share one visual language.
 */
export const CompatLayers = ({
  id,
  categories,
  rows,
  latest,
  parityColumns,
  parityRows,
  generatedAt,
}: CompatLayersProps) => {
  const [layer, setLayer] = useState<Layer>("packages");

  return (
    <div className="compat-layers" id={id}>
      <Segmented<Layer>
        label="Comparison layer"
        value={layer}
        onChange={setLayer}
        options={[
          { value: "packages", label: "bolo packages" },
          { value: "runtimes", label: "vs. other runtimes" },
        ]}
      />
      {layer === "packages" ? (
        <HeatCalendar categories={categories} rows={rows} latest={latest} />
      ) : (
        <ParityLayer columns={parityColumns} rows={parityRows} generatedAt={generatedAt} />
      )}
    </div>
  );
};
