import test from "node:test";
import assert from "node:assert/strict";
import { formatCountdown, formatTokens, formatAge } from "../public/scene/format.js";

test("countdown, token, and age formats", () => {
  assert.equal(formatCountdown(2 * 3600e3 + 14 * 60e3), "2h 14m");
  assert.equal(formatCountdown(3 * 86400e3 + 5 * 3600e3 + 7 * 60e3, true), "3d 5h 7m");
  assert.equal(formatCountdown(30e3), "0h 1m", "partial minutes round up");
  assert.equal(formatCountdown(-5), "0h 0m");
  assert.equal(formatCountdown(NaN), null);
  assert.deepEqual([950, 12345, 1840000, 999999, 2.5e9].map(formatTokens), ["950", "12.3K", "1.84M", "1M", "2.5B"]);
  assert.equal(formatAge(125 * 60e3), "2h 5m");
});
