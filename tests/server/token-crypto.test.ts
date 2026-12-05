import test from "node:test";
import assert from "node:assert/strict";
import {
  encryptBankToken,
  decryptBankToken,
} from "../../src/server/token-crypto";

void test("bank tokens are authenticated, randomized and bound to their owner", () => {
  process.env.BANK_TOKEN_ENCRYPTION_KEY = "a1".repeat(32);
  const one = encryptBankToken("secret-access-token", "alice");
  const two = encryptBankToken("secret-access-token", "alice");
  assert.notEqual(one, two);
  assert.ok(!one.includes("secret-access-token"));
  assert.equal(decryptBankToken(one, "alice"), "secret-access-token");
  assert.throws(() => decryptBankToken(one, "bob"));
  const parts = one.split(".");
  parts[3] = Buffer.from("tampered").toString("base64url");
  assert.throws(() => decryptBankToken(parts.join("."), "alice"));
  delete process.env.BANK_TOKEN_ENCRYPTION_KEY;
  assert.throws(() => encryptBankToken("x", "alice"));
});

void test("a bank token stored by an earlier deploy still decrypts", (t) => {
  const original = process.env.BANK_TOKEN_ENCRYPTION_KEY;
  t.after(() => {
    if (original === undefined) delete process.env.BANK_TOKEN_ENCRYPTION_KEY;
    else process.env.BANK_TOKEN_ENCRYPTION_KEY = original;
  });
  process.env.BANK_TOKEN_ENCRYPTION_KEY = "0f".repeat(32);
  // Encrypted once with the v1 format; every stored token must keep opening.
  const stored =
    "v1.QtJf4YlDNHODjBFY.yuGX-4lp0U-qA1VFhckjLQ.TtxaL-gkWU5oJXkebMrwqNerWWh6_n4Trw";
  assert.equal(
    decryptBankToken(stored, "user_2abcStoredOwner"),
    "access-sandbox-0123456789",
  );
});
