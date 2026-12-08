import assert from "node:assert/strict";
import test from "node:test";
import { parseTrustProxyHops } from "../src/config.js";

test("TRUST_PROXY_HOPS defaults to one hop, the previous behaviour", () => {
  assert.equal(parseTrustProxyHops(undefined), 1);
  assert.equal(parseTrustProxyHops(""), 1);
});

test("TRUST_PROXY_HOPS accepts small whole numbers and rejects anything else", () => {
  assert.equal(parseTrustProxyHops("2"), 2);
  assert.equal(parseTrustProxyHops("0"), 0);
  assert.equal(parseTrustProxyHops("-1"), 1);
  assert.equal(parseTrustProxyHops("1.5"), 1);
  assert.equal(parseTrustProxyHops("99"), 1);
  assert.equal(parseTrustProxyHops("two"), 1);
});
