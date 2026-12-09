import { test } from "node:test";
import assert from "node:assert/strict";
import { firstNameOf, reviewRefusal, shopAverage, shortName } from "../lib/reviews/review";
import { ratings } from "../lib/storefront/view";

test("reviews: the name shown is First L. (same as the database)", () => {
  assert.equal(shortName("  Rania   Khoury "), "Rania K.");
  assert.equal(shortName("rami abi nader"), "rami N.");
  assert.equal(shortName("Rania"), "Rania");
  assert.equal(shortName(""), null);
  assert.equal(shortName(null), null);
});

test("reviews: database refusals → the right message", () => {
  assert.equal(reviewRefusal("review_done: You already reviewed this order"), "done");
  assert.equal(reviewRefusal("review_closed: This order can't be reviewed"), "closed");
  assert.equal(reviewRefusal("review_stars: Please choose 1 to 5 stars"), "chooseStars");
  assert.equal(reviewRefusal("review_text: too long"), "tooLong");
  assert.equal(reviewRefusal("review_photos: Up to 3 photos"), "photoBad");
  assert.equal(reviewRefusal("review_thumbs: not part"), "closed");
  assert.equal(reviewRefusal("some other error"), null);
});

test("reviews: an item's stars count every review that rated it 👍 or 👎", () => {
  const r = ratings([
    { rating: 5, rated: ["a", "b"] }, // 👍 a, 👍 b
    { rating: 2, rated: ["a"] }, // 👎 a still counts for a's stars
    { rating: 1, rated: [] }, // no thumbs → counts for no item
    { rating: 5, rated: ["a", "a"] }, // the same item twice counts once
  ]);
  assert.deepEqual(r.get("a"), { avg: 4, count: 3 });
  assert.deepEqual(r.get("b"), { avg: 5, count: 1 });
  assert.equal(r.get("c"), undefined);
});

test("reviews: the shop's average covers every approved review", () => {
  assert.equal(shopAverage([]), null);
  assert.deepEqual(shopAverage([{ rating: 5 }, { rating: 4 }, { rating: 4 }]), { avg: 4.3, count: 3 });
});

test("reviews: the thank-you greeting uses the first name only", () => {
  assert.equal(firstNameOf("Rana K."), "Rana");
  assert.equal(firstNameOf(null), null);
  assert.equal(firstNameOf("  "), null);
});
