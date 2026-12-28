import { isCalendarDate } from "~/domain/calendar-date";
import { z } from "zod";

export function clerkSigningSecret(value: string | undefined) {
  const secret = value?.trim();
  if (!secret?.startsWith("whsec_")) return;
  const encoded = secret.slice(6);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return;
  const decoded = Buffer.from(encoded, "base64");
  if (
    decoded.length &&
    decoded.toString("base64").replace(/=+$/, "") === encoded.replace(/=+$/, "")
  )
    return secret;
}

export function isCronSecret(value: string | undefined): value is string {
  return value !== undefined && value.length >= 32;
}

export const centsSchema = z.number().int().safe();
export const providerIdSchema = z.string().min(1).max(256);
export const dateSchema = z
  .string()
  .refine(isCalendarDate, "Use a valid calendar date in YYYY-MM-DD format");

export class IntegrationError extends Error {
  constructor(
    public readonly provider: string,
    public readonly code: string,
    message: string,
    /** The provider's id for the failed request, when it answered at all. */
    public readonly requestId: string | null = null,
  ) {
    super(message);
    this.name = "IntegrationError";
  }
}

export async function readBoundedBody(
  source: Request | Response,
  maxBytes: number,
  tooLarge: () => Error,
) {
  if (Number(source.headers.get("content-length")) > maxBytes) throw tooLarge();
  const reader = source.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        throw tooLarge();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, bytes);
}

export async function readJsonResponse(
  response: Response,
  provider: string,
  maxBytes = 8_000_000,
): Promise<unknown> {
  const data = await readBoundedBody(
    response,
    maxBytes,
    () =>
      new IntegrationError(
        provider,
        "RESPONSE_TOO_LARGE",
        `${provider} returned too much data.`,
      ),
  );
  if (!data)
    throw new IntegrationError(
      provider,
      "INVALID_RESPONSE",
      `${provider} returned an empty response.`,
    );
  try {
    return JSON.parse(new TextDecoder().decode(data)) as unknown;
  } catch {
    throw new IntegrationError(
      provider,
      "INVALID_RESPONSE",
      `${provider} returned invalid JSON.`,
    );
  }
}

export class InvalidProviderData extends Error {}

export function usdToCents(amount: number): number {
  const cents = Math.round(amount * 100);
  if (
    !Number.isFinite(amount) ||
    !Number.isSafeInteger(cents) ||
    Math.abs(amount * 100 - cents) > 0.00001
  ) {
    throw new InvalidProviderData(
      "USD amounts must have at most two decimal places and fit safe integer cents.",
    );
  }
  return cents === 0 ? 0 : cents;
}
