import { test } from "node:test";
import assert from "node:assert/strict";
import helpers from "../helpers.cjs";
import { milestoneAtOrBelow } from "../src/milestone.js";

const {
  safePsString,
  buildTtsSegments,
  parseTiktokCookies,
  createShareSpamCheck,
  createBlocklist,
  giftSoundKey,
  giftPhrase,
  retryDelayMs,
} = helpers;

test("safePsString strips emoji, quotes and extra spaces", () => {
  assert.equal(safePsString("  hi 🔥  it's   me "), "hi its me");
  assert.equal(safePsString(undefined), "");
});

test("buildTtsSegments forces the broadcast pronunciation of 'live'", () => {
  assert.deepEqual(buildTtsSegments("Going Live now"), [
    { t: "Going " },
    { t: "Live", p: "laɪv" },
    { t: " now" },
  ]);
  assert.deepEqual(buildTtsSegments("lively olive"), [{ t: "lively olive" }]);
});

test("parseTiktokCookies reads sessionid and tt-target-idc", () => {
  assert.deepEqual(
    parseTiktokCookies('"foo=1; sessionid=abc=; tt-target-idc=useast; bad"'),
    { sessionId: "abc=", ttTargetIdc: "useast" }
  );
  assert.deepEqual(parseTiktokCookies(""), { sessionId: "", ttTargetIdc: "" });
});

test("share spam kicks in after the threshold and resets after a gap", () => {
  const isSpam = createShareSpamCheck({ threshold: 2, resetMs: 1000 });
  assert.equal(isSpam("a", 0), false);
  assert.equal(isSpam("a", 10), false);
  assert.equal(isSpam("a", 20), true);
  assert.equal(isSpam("b", 20), false);
  assert.equal(isSpam("a", 5000), false);
});

test("milestoneAtOrBelow catches milestones that a batch of likes jumps over", () => {
  assert.equal(milestoneAtOrBelow(95), 0);
  assert.equal(milestoneAtOrBelow(110), 100);
  assert.equal(milestoneAtOrBelow(500), 500);
  assert.equal(milestoneAtOrBelow(999), 500);
  assert.equal(milestoneAtOrBelow(1000), 1000);
  assert.equal(milestoneAtOrBelow(9999), 9500);
  assert.equal(milestoneAtOrBelow(10750), 10000);
});

test("blocklist matches whole words and phrases, any case", () => {
  const b = createBlocklist({ words: "ass\nbad phrase, Spoiler", users: "" });
  assert.equal(b.hasBlockedWord("what an ASS"), true);
  assert.equal(b.hasBlockedWord("first class"), false);
  assert.equal(b.hasBlockedWord("such a bad phrase!"), true);
  assert.equal(b.hasBlockedWord("spoiler: he dies"), true);
  assert.equal(b.hasBlockedWord(""), false);
  assert.equal(createBlocklist().hasBlockedWord("anything"), false);
});

test("blocklist matches users by handle or nickname, with or without @", () => {
  const b = createBlocklist({ users: "@TrollGuy\nMean Nick" });
  assert.equal(b.isBlockedUser({ uniqueId: "trollguy", nickname: "x" }), true);
  assert.equal(b.isBlockedUser({ uniqueId: "someone", nickname: "mean nick" }), true);
  assert.equal(b.isBlockedUser({ uniqueId: "friend", nickname: "Friend" }), false);
});

test("gift tiers follow total diamond value", () => {
  assert.equal(giftSoundKey(1, 1), "smallGift"); // one Rose
  assert.equal(giftSoundKey(10, 1), "multiGift"); // Rose combo
  assert.equal(giftSoundKey(1, 100), "multiGift"); // Hand Hearts
  assert.equal(giftSoundKey(1, 29999), "bigGift"); // Lion
  assert.equal(giftSoundKey(100, 1), "multiGift"); // 100 Roses is not a big gift
  assert.equal(giftSoundKey(100, undefined), "bigGift"); // no value: count decides
});

test("giftPhrase reads naturally", () => {
  assert.equal(giftPhrase(1, "Rose"), "the Rose");
  assert.equal(giftPhrase(5, "Rose"), "5 Roses");
  assert.equal(giftPhrase(3, "Hand Hearts"), "3 Hand Hearts");
  assert.equal(giftPhrase(1, ""), "the gift");
  assert.equal(giftPhrase(4, undefined), "4 gifts");
});

test("retry delays back off to 30 seconds", () => {
  assert.deepEqual([1, 2, 3, 4, 9].map(retryDelayMs), [5000, 10000, 20000, 30000, 30000]);
});
