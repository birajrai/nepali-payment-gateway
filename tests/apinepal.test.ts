import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { ApinepalProvider } from "../src/providers/apinepal";

const calls: Array<{ url: string; init: RequestInit }> = [];
let responseBody: unknown;
let responseStatus = 200;
const mockFetch: typeof fetch = async (input, init) => {
  calls.push({ url: String(input), init: init! });
  return new Response(JSON.stringify(responseBody), { status: responseStatus });
};
const input = { amount: 12345, orderId: "order-1", returnUrl: "https://shop.test/return", websiteUrl: "https://shop.test" };
const provider = (amountFormat: "npr" | "paisa" = "npr") => new ApinepalProvider({ apiKey: "sk_test_example", amountFormat, fetch: mockFetch });

describe("APINepal v2 adapter", () => {
  test("requires explicit request amount format", () => {
    expect(() => new ApinepalProvider({ apiKey: "sk_test_example" } as never)).toThrow("amountFormat");
  });

  test("creates an NPR-encoded hosted checkout with caller idempotency key", async () => {
    calls.length = 0;
    responseBody = { success: true, data: { id: "pay-1", identifier: "order-1", status: "pending", amount_paisa: 12345, currency: "NPR", checkout_url: "https://apinepal.com/checkout/pay-1" } };
    const payment = await provider("npr").createPayment(input, { idempotencyKey: "attempt-1" });
    expect(payment).toMatchObject({ provider: "apinepal", merchantReference: "order-1", providerReference: "pay-1", amount: 12345, currency: "NPR", status: "pending", checkout: { type: "redirect", url: "https://apinepal.com/checkout/pay-1" } });
    expect(calls[0]!.url).toBe("https://apinepal.com/v2/payments");
    expect(new Headers(calls[0]!.init.headers).get("Authorization")).toBe("Bearer sk_test_example");
    expect(new Headers(calls[0]!.init.headers).get("Idempotency-Key")).toBe("attempt-1");
    expect(JSON.parse(String(calls[0]!.init.body))).toMatchObject({ amount: 123.45, identifier: "order-1", currency: "NPR", success_url: input.returnUrl });
  });

  test("creates a paisa-encoded checkout from a top-level response and includes optional webhook URL", async () => {
    calls.length = 0;
    responseBody = { id: "pay-2", identifier: "order-1", status: "pending", amount: 123.45, checkout_url: "https://apinepal.com/checkout/pay-2" };
    const adapter = new ApinepalProvider({ apiKey: "sk_test_example", amountFormat: "paisa", webhookUrl: "https://shop.test/webhook", fetch: mockFetch });
    await adapter.createPayment(input);
    expect(JSON.parse(String(calls[0]!.init.body))).toMatchObject({ amount_paisa: 12345, ipn_url: "https://shop.test/webhook" });
    expect(JSON.parse(String(calls[0]!.init.body))).not.toHaveProperty("amount");
  });

  test("rejects amounts below provider minimum and invalid idempotency keys before network calls", async () => {
    calls.length = 0;
    await expect(provider().createPayment({ ...input, amount: 99 })).rejects.toThrow("between 100 and 100000000 paisa");
    await expect(provider().createPayment(input, { idempotencyKey: " " })).rejects.toThrow("idempotencyKey");
    expect(calls).toHaveLength(0);
  });

  test("rejects amounts above the documented provider maximum", async () => {
    calls.length = 0;
    responseBody = { id: "pay-large", identifier: "order-1", status: "pending", amount_paisa: 100_000_001, currency: "NPR", checkout_url: "https://apinepal.com/checkout/pay-large" };
    await expect(provider("paisa").createPayment({ ...input, amount: 100_000_001 })).rejects.toThrow("between 100 and 100000000 paisa");
    expect(calls).toHaveLength(0);
  });

  test("rejects order identifiers above the provider's 40-character limit", async () => {
    calls.length = 0;
    const orderId = "x".repeat(41);
    responseBody = { id: "pay-long", identifier: orderId, status: "pending", amount_paisa: 12345, currency: "NPR", checkout_url: "https://apinepal.com/checkout/pay-long" };
    await expect(provider("paisa").createPayment({ ...input, orderId })).rejects.toThrow("40 characters");
    expect(calls).toHaveLength(0);
  });

  test("checks server-side payment status and persisted order and amount", async () => {
    calls.length = 0;
    responseBody = { data: { id: "pay-1", identifier: "order-1", status: "success", amount_paisa: 12345, currency: "NPR" } };
    const result = await provider().verifyPayment("pay-1", { paymentId: "pay-1", orderId: "order-1", amount: 12345 });
    expect(result.status).toBe("completed");
    expect(calls[0]!.url).toBe("https://apinepal.com/v2/payments/pay-1");
    await expect(provider().verifyPayment("pay-1", { paymentId: "pay-1", orderId: "other", amount: 12345 })).rejects.toThrow("expected order or amount");
    await expect(provider().verifyPayment("other", { paymentId: "pay-1", orderId: "order-1", amount: 12345 })).rejects.toThrow("payment ID");
  });

  test("rejects mismatched create response, non-exact amount, and untrusted checkout URLs", async () => {
    responseBody = { id: "pay-1", identifier: "different-order", status: "pending", amount: 123.45, checkout_url: "https://apinepal.com/checkout/pay-1" };
    await expect(provider().createPayment(input)).rejects.toThrow("does not match");
    responseBody = { id: "pay-1", identifier: "order-1", status: "pending", amount: 123.456, checkout_url: "https://apinepal.com/checkout/pay-1" };
    await expect(provider().createPayment(input)).rejects.toThrow("amount");
    responseBody = { id: "pay-1", identifier: "order-1", status: "pending", amount_paisa: 12345, amount: 123.456, checkout_url: "https://apinepal.com/checkout/pay-1" };
    await expect(provider().createPayment(input)).rejects.toThrow("amount");
    responseBody = { id: "pay-1", identifier: "order-1", status: "pending", amount_paisa: 12345, checkout_url: "http://evil.test/pay" };
    await expect(provider().createPayment(input)).rejects.toThrow("HTTPS");
  });

  test("verifies raw-body webhook HMAC and replay tolerance", async () => {
    const raw = JSON.stringify({ event: "payment.succeeded", data: { id: "pay-1", identifier: "order-1", amount_paisa: 12345, status: "success" } });
    const timestamp = "1791100000";
    const secret = "whsec_example";
    const signature = createHmac("sha256", secret).update(`${timestamp}.${raw}`).digest("hex");
    const event = await provider().verifyWebhook(raw, `t=${timestamp},v1=${signature}`, secret, { now: Number(timestamp) });
    expect(event.event).toBe("payment.succeeded");
    await expect(provider().verifyWebhook(raw, `t=${timestamp},v1=${signature}`, secret, { now: Number(timestamp) + 301 })).rejects.toThrow("timestamp");
    await expect(provider().verifyWebhook(`${raw} `, `t=${timestamp},v1=${signature}`, secret, { now: Number(timestamp) })).rejects.toThrow("signature");
  });

  test("rejects unsafe endpoints, malformed API responses, and provider errors", async () => {
    expect(() => new ApinepalProvider({ apiKey: "sk_test_example", amountFormat: "npr", baseUrl: "https://user:pass@apinepal.com/v2" })).toThrow("credentials");
    responseBody = { success: false, code: "invalid_key", message: "bad key" };
    responseStatus = 401;
    await expect(provider().getPayment("pay-1", { paymentId: "pay-1", orderId: "order-1", amount: 12345 })).rejects.toThrow("invalid_key");
    responseStatus = 200;
    responseBody = { id: "pay-1", status: "mystery", amount_paisa: 12345, currency: "NPR" };
    await expect(provider().getPayment("pay-1", { paymentId: "pay-1", orderId: "order-1", amount: 12345 })).rejects.toThrow("unknown");
    responseBody = { id: "pay-1", status: "pending", amount_paisa: 12345, currency: "NPR", checkout_url: "https://apinepal.com/checkout/pay-1" };
    await provider().getPayment("pay-1", { paymentId: "pay-1", orderId: "order-1", amount: 12345 });
    expect(calls.at(-1)!.init.redirect).toBe("error");
  });
});
