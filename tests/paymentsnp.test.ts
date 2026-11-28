import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { PaymentsnpProvider } from "../src/providers/paymentsnp";

const calls: Array<{ url: string; init: RequestInit }> = [];
let responseBody: Record<string, unknown>;
const mockFetch: typeof fetch = async (input, init) => {
  calls.push({ url: String(input), init: init! });
  return new Response(JSON.stringify(responseBody), { status: 200 });
};

const provider = () => new PaymentsnpProvider({ apiKey: "np_test_key", fetch: mockFetch });

describe("Paymentsnp adapter", () => {
  test("rejects API endpoints containing embedded credentials", () => {
    expect(() => new PaymentsnpProvider({ apiKey: "np_test_key", baseUrl: "https://user:pass@api.paymentnp.com/v1" })).toThrow("credentials");
  });
  test("creates idempotent NPR checkout and returns a redirect action", async () => {
    calls.length = 0;
    responseBody = { id: "session-1", order_id: "order-1", status: "open", amount_minor: 1234, currency: "NPR", checkout_url: "https://paymentsnp.com/c/session-1" };
    const payment = await provider().createPayment({ amount: 1234, orderId: "order-1", returnUrl: "https://shop.test/return", websiteUrl: "https://shop.test" });
    expect(payment.status).toBe("created");
    expect(payment.checkout).toEqual({ type: "redirect", url: "https://paymentsnp.com/c/session-1" });
    expect(calls[0]!.url).toBe("https://api.paymentnp.com/v1/checkout/sessions");
    expect(new Headers(calls[0]!.init.headers).get("Idempotency-Key")).toBe("order-1");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ order_id: "order-1", amount_minor: 1234, currency: "NPR", success_url: "https://shop.test/return", cancel_url: "https://shop.test" });
  });

  test("confirms a session server-side and rejects persisted order or amount mismatches", async () => {
    calls.length = 0;
    responseBody = { id: "session-1", order_id: "order-1", status: "paid", amount_minor: 1234, currency: "NPR", provider: "esewa", provider_transaction_id: "txn-1" };
    const result = await provider().verifyPayment("session-1", { sessionId: "session-1", orderId: "order-1", amount: 1234 });
    expect(result.status).toBe("completed");
    expect(result.providerReference).toBe("txn-1");
    expect(calls[0]!.url).toBe("https://api.paymentnp.com/v1/checkout/sessions/session-1");
    await expect(provider().verifyPayment("session-1", { sessionId: "session-1", orderId: "other", amount: 1234 })).rejects.toThrow("does not match");
  });

  test("requires persisted session, order, and amount context before confirming a payment", async () => {
    responseBody = { id: "session-1", order_id: "order-1", status: "paid", amount_minor: 1234, currency: "NPR" };
    await expect(provider().verifyPayment("session-1")).rejects.toThrow("persisted session ID, order ID, and amount");
    await expect(provider().verifyPayment("session-1", { orderId: "order-1", amount: 1234 })).rejects.toThrow("persisted session ID, order ID, and amount");
    await expect(provider().verifyPayment("session-1", { sessionId: "other", orderId: "order-1", amount: 1234 })).rejects.toThrow("does not match the requested session");
  });

  test("verifies raw-body webhook HMAC, timestamp tolerance, and event parsing", async () => {
    const raw = JSON.stringify({ id: "event-1", type: "payment.succeeded", data: { order_id: "order-1" } });
    const timestamp = "1791100000";
    const secret = "whsec_example";
    const signature = createHmac("sha256", secret).update(`${timestamp}.${raw}`).digest("hex");
    const event = await provider().verifyWebhook(raw, `t=${timestamp},v1=${signature}`, secret, { now: Number(timestamp), toleranceSeconds: 300 });
    expect(event.type).toBe("payment.succeeded");
    await expect(provider().verifyWebhook(raw, `t=${timestamp},v1=${signature}`, secret, { now: Number(timestamp) + 301 })).rejects.toThrow("timestamp");
    await expect(provider().verifyWebhook(raw, `t=${timestamp},v1=${signature}`, "", { now: Number(timestamp) })).rejects.toThrow("whsec_");
  });
});
