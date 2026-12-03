import React, { useEffect, useState } from "react";
import { Segmented } from "../../../shared/components/ui/Segmented";
import { HeatCalendar } from "./HeatCalendar";
import { RuntimeHeatmap } from "./RuntimeHeatmap";

type View = "bolo" | "runtimes";

type CompatLayersProps = React.ComponentProps<typeof HeatCalendar> & {
  parityColumns: React.ComponentProps<typeof RuntimeHeatmap>["columns"];
  parityRows: React.ComponentProps<typeof RuntimeHeatmap>["rows"];
  lastUpdatedBolo: string | null;
  lastUpdatedRuntimes: string | null;
  id?: string;
};

// The island is SSR'd, so the server cannot see ?view=. Always hydrate as
// "bolo" and adopt the URL selection after mount to avoid a mismatch.
const viewFromUrl = (): View => {
  const param = new URLSearchParams(window.location.search).get("view");
  return param === "runtimes" ? "runtimes" : "bolo";
};

/**
 * Top-level view switch: "bolo" is the per-package/API heatmap,
 * "other runtimes" is the runtime-wide parity battery. The selection is
 * kept in the URL (?view=bolo|runtimes).
 */
export const CompatLayers = ({
  id,
  categories,
  rows,
  latest,
  parityColumns,
  parityRows,
  lastUpdatedBolo,
  lastUpdatedRuntimes,
}: CompatLayersProps) => {
  const [view, setView] = useState<View>("bolo");

  useEffect(() => {
    const fromUrl = viewFromUrl();
    if (fromUrl !== "bolo") setView(fromUrl);
  }, []);

  const select = (next: View) => {
    setView(next);
    const url = new URL(window.location.href);
    url.searchParams.set("view", next);
    window.history.replaceState(null, "", url);
  };

  return (
    <div className="compat-layers" id={id}>
      <Segmented<View>
        label="View"
        value={view}
        onChange={select}
        options={[
          { value: "bolo", label: "bolo" },
          { value: "runtimes", label: "other runtimes" },
        ]}
      />
      {view === "bolo" ? (
        <HeatCalendar categories={categories} rows={rows} latest={latest} />
      ) : (
        <RuntimeHeatmap columns={parityColumns} rows={parityRows} />
      )}
      {(view === "bolo" ? lastUpdatedBolo : lastUpdatedRuntimes) && (
        <p className="compat-last-updated">
          Last updated: {view === "bolo" ? lastUpdatedBolo : lastUpdatedRuntimes}
        </p>
      )}
    </div>
  );
};
