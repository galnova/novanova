// Pure helpers for main.cjs, kept separate so test/helpers.test.js can run them.

// Keep text the TTS engine can read: printable ASCII, single spaces.
function safePsString(str = "") {
  return String(str)
    .replace(/[^\x20-\x7E]/g, " ")
    .replace(/'/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// "live" is a heteronym: System.Speech's default guess pronounces it to
// rhyme with "give" (the verb). We always want the broadcast sense, to
// rhyme with "strive" (like "Saturday Night Live"), so force it with an
// explicit IPA pronunciation instead of letting the engine's heuristics
// decide per-sentence. AppendTextWithPronunciation requires true IPA
// characters with no separators (e.g. "ɪ", not ascii "I" or "ih1").
const LIVE_PRONUNCIATION = "laɪv";

function buildTtsSegments(text) {
  return text
    .split(/\b(live)\b/i)
    .filter((part) => part.length > 0)
    .map((part) =>
      /^live$/i.test(part) ? { t: part, p: LIVE_PRONUNCIATION } : { t: part }
    );
}

// Pull sessionid and tt-target-idc out of a browser cookie string.
function parseTiktokCookies(cookieStr = "") {
  let sessionId = "";
  let ttTargetIdc = "";
  for (const pair of cookieStr.replace(/^"|"$/g, "").split(";")) {
    const eqIdx = pair.indexOf("=");
    if (eqIdx < 0) continue;
    const name = pair.slice(0, eqIdx).trim();
    const value = pair.slice(eqIdx + 1).trim();
    if (name === "sessionid") sessionId = value;
    if (name === "tt-target-idc") ttTargetIdc = value;
  }
  return { sessionId, ttTargetIdc };
}

// Returns isShareSpam(userKey): true once a user shares more than
// `threshold` times without a `resetMs` gap.
function createShareSpamCheck({ threshold = 5, resetMs = 60000, maxUsers = 3000 } = {}) {
  const streaks = new Map();
  return function isShareSpam(userKey, now = Date.now()) {
    const streak = streaks.get(userKey) || { count: 0, last: 0 };
    if (now - streak.last > resetMs) streak.count = 0;
    streak.count += 1;
    streak.last = now;
    streaks.set(userKey, streak);
    if (streaks.size > maxUsers) streaks.delete(streaks.keys().next().value);
    return streak.count > threshold;
  };
}

// One entry per line or comma, lowercased, blanks dropped.
function parseList(text = "") {
  return String(text)
    .split(/[\n,]/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

// Words and users that must never be spoken. Words match whole words or
// phrases ("ass" blocks "ass" but not "class"), ignoring case.
function createBlocklist({ words = "", users = "" } = {}) {
  const escaped = parseList(words).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const wordRe = escaped.length
    ? new RegExp(`(^|[^a-z0-9])(${escaped.join("|")})(?=$|[^a-z0-9])`, "i")
    : null;
  const userSet = new Set(parseList(users).map((u) => u.replace(/^@/, "")));
  return {
    hasBlockedWord: (text) => !!wordRe && wordRe.test(String(text || "")),
    isBlockedUser: (data) =>
      userSet.has(String(data.uniqueId || "").toLowerCase()) ||
      userSet.has(String(data.nickname || "").toLowerCase()),
  };
}

// Gift tier by total diamond value, so one Lion outranks 100 Roses.
// Combos of 10+ are at least a multi gift. Without a diamond value
// (older data), fall back to the repeat count alone.
function giftSoundKey(count, diamondsEach) {
  if (!diamondsEach) return count >= 100 ? "bigGift" : count >= 10 ? "multiGift" : "smallGift";
  const total = count * diamondsEach;
  if (total >= 1000) return "bigGift";
  if (total >= 100 || count >= 10) return "multiGift";
  return "smallGift";
}

// "the Rose", "5 Roses", "3 Hand Hearts", "a gift", "5 gifts"
function giftPhrase(count, giftName) {
  const name = String(giftName || "").trim();
  if (count <= 1) return name ? `the ${name}` : "the gift";
  if (!name) return `${count} gifts`;
  return `${count} ${/s$/i.test(name) ? name : name + "s"}`;
}

// Auto-reconnect waits: 5s, 10s, 20s, then every 30s.
function retryDelayMs(attempt) {
  return [5000, 10000, 20000][attempt - 1] ?? 30000;
}

module.exports = {
  safePsString,
  buildTtsSegments,
  parseTiktokCookies,
  createShareSpamCheck,
  createBlocklist,
  giftSoundKey,
  giftPhrase,
  retryDelayMs,
};
