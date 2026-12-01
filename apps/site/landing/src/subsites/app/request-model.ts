export interface KeyValueRow {
  key: string;
  value: string;
  enabled: boolean;
}

export type BodyType = "none" | "json" | "text";

export interface RequestDraft {
  id: string;
  file?: string;
  name: string;
  method: string;
  path: string;
  params: KeyValueRow[];
  headers: KeyValueRow[];
  bodyType: BodyType;
  body: string;
}

export interface ResponseView {
  status: number;
  statusText: string;
  headers: [string, string][];
  body: string;
  durationMs: number;
  sizeBytes: number;
  contract: { checked: boolean; ok: boolean; issue?: string };
}

export const emptyResponse: ResponseView = {
  status: 0,
  statusText: "",
  headers: [],
  body: "",
  durationMs: 0,
  sizeBytes: 0,
  contract: { checked: false, ok: false },
};

export const row = (key = "", value = "", enabled = true): KeyValueRow => ({
  key,
  value,
  enabled,
});

export const rowsWithTrailingEmpty = (rows: KeyValueRow[]): KeyValueRow[] => {
  const last = rows[rows.length - 1];
  return last && !last.key && !last.value ? rows : [...rows, row()];
};

export const enabledRows = (rows: KeyValueRow[]): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const item of rows) {
    if (item.enabled && item.key.trim()) out[item.key.trim()] = item.value;
  }
  return out;
};

export const pathWithParams = (path: string, params: KeyValueRow[]): string => {
  const [base = "", existing = ""] = path.split("?", 2);
  const query = new URLSearchParams(existing);
  for (const item of params) {
    if (item.enabled && item.key.trim()) query.set(item.key.trim(), item.value);
  }
  const text = query.toString();
  return text ? `${base}?${text}` : base;
};

export const paramsFromPath = (path: string): KeyValueRow[] => {
  const query = path.split("?", 2)[1] ?? "";
  return rowsWithTrailingEmpty(
    [...new URLSearchParams(query).entries()].map(([key, value]) => row(key, value)),
  );
};

export const methodTone = (method: string): string => {
  switch (method) {
    case "GET":
      return "text-[#4ec9b0] bg-[rgba(78,201,176,0.12)]";
    case "POST":
      return "text-[#dcdcaa] bg-[rgba(220,220,170,0.12)]";
    case "PUT":
    case "PATCH":
      return "text-[#569cd6] bg-[rgba(86,156,214,0.14)]";
    case "DELETE":
      return "text-[#f14c4c] bg-[rgba(241,76,76,0.12)]";
    default:
      return "text-muted bg-[color-mix(in_srgb,var(--fg)_8%,transparent)]";
  }
};
