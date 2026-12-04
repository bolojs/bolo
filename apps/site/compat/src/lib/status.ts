// Shared status palette + labels for the heat calendar and the listing.
// "unsupported" is the grey "won't work in browser" state emitted by
// scripts/build-data.js when every remaining failure is platform-bound.

// Colors come from the shared bolo status tokens (apps/site/shared/theme-vars.css).
export const STATUS_COLOR: Record<string, string> = {
  pass: "var(--status-pass)",
  // flaky = passed on the parity harness's automatic retry: exists, but the
  // measurement is not trustworthy. Not green, not red.
  flaky: "var(--status-partial)",
  partial: "var(--status-partial)",
  fail: "var(--status-fail)",
  unsupported: "var(--status-unsupported)",
  pending: "var(--status-unsupported)",
  unknown: "var(--status-unknown)",
};

export const STATUS_LABEL: Record<string, string> = {
  pass: "pass",
  flaky: "flaky — passed on retry",
  partial: "partial",
  fail: "fail",
  unsupported: "unsupported",
  pending: "pending",
  unknown: "unknown",
  none: "not measured",
};

// Order used for the listing's status filter buttons.
// Order used for the listing's status filter buttons. "flaky" is
// deliberately absent: the npm-package matrix never produces it (only the
// parity battery, which has its own legend), so a filter button for it
// would only ever select nothing.
export const STATUS_ORDER = [
  "pass",
  "partial",
  "fail",
  "unsupported",
  "pending",
  "unknown",
] as const;

export const statusLabel = (status: string): string => STATUS_LABEL[status] ?? status;
