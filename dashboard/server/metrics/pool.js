const DAY = 86400000;

// UTC day boundaries, matching the usage panel's daily buckets.
export function tokenTotals(store, now = Date.now()) {
  const startOfDay = Math.floor(now / DAY) * DAY;
  return {
    today: store.tokensBetween(startOfDay, now),
    week: store.tokensBetween(now - 7 * DAY, now),
    month: store.tokensBetween(now - 30 * DAY, now),
  };
}
