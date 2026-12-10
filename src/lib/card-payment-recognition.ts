const paymentWord = /\b(?:payment|autopay|pmt|epay)\b/i;
const cardWord =
  /\b(?:card|crd|bankcard|visa|mastercard|amex|american express|discover)\b/i;

// Words any bank descriptor may carry, which name no particular card.
const commonWords = new Set([
  "ach",
  "and",
  "automatic",
  "bank",
  "ccd",
  "credit",
  "debit",
  "descr",
  "entry",
  "for",
  "from",
  "name",
  "online",
  "orig",
  "ppd",
  "sec",
  "thank",
  "the",
  "transfer",
  "web",
  "you",
]);

const distinctiveWords = (text: string) =>
  new Set(
    (text.toLowerCase().match(/[a-z]{3,}/g) ?? []).filter(
      (word) =>
        !commonWords.has(word) &&
        !paymentWord.test(word) &&
        !cardWord.test(word),
    ),
  );

export function isCardPaymentOutflow(text: string) {
  return paymentWord.test(text) && cardWord.test(text);
}

/**
 * Whether a checking outflow is the payment a card received. Its own
 * description may say so ("CHASE CREDIT CRD AUTOPAY"), or it may only name a
 * card while the card's payment names the same issuer or purpose: Bilt pulls
 * rent as "BILT CARD HOUSING PPD" and the card shows "Payment - Bilt Housing".
 */
export function paysCard(outflow: string, cardPayment: string) {
  if (isCardPaymentOutflow(outflow)) return true;
  if (!cardWord.test(outflow)) return false;
  const named = distinctiveWords(cardPayment);
  return [...distinctiveWords(outflow)].some((word) => named.has(word));
}
