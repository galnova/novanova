// Like milestones: every 100 up to 500, every 500 up to 10,000, then every 1,000.
// Returns the highest milestone at or below `count` (0 if none yet). Likes
// arrive in batches, so callers compare this against the last one announced
// instead of checking for an exact hit.
export function milestoneAtOrBelow(count) {
  if (count < 100) return 0;
  if (count <= 500) return Math.floor(count / 100) * 100;
  if (count < 10000) return Math.floor(count / 500) * 500;
  return Math.floor(count / 1000) * 1000;
}
