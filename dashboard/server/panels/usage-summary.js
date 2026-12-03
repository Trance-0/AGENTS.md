// Token totals from the local usage store.
export function createUsageSummaryPanel() {
  return { id: "usage-summary", title: "Usage summary", adminOnly: true, icon: "gauge", group: "usage", order: 10, tabTitle: "Summary", description: "Token totals for today, the last week, and the last month." };
}
