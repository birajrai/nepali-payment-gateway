import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { GatewayRootProvider } from "../src/providers/gatewayroot";

const calls: Array<{ url: string; init: RequestInit }> = [];
let responseBody: unknown;
let responseStatus = 200;
const mockFetch: typeof fetch = async (input, init) => {
  calls.push({ url: String(input), init: init! });
  return new Response(JSON.stringify(responseBody), { status: responseStatus });
};
const provider = () => new GatewayRootProvider({ apiKey: "gr_test_sk_example", fetch: mockFetch });
const input = { amount: 12345, orderId: "order-1", customerRef: "customer-1", returnUrl: "https://shop.test/return" };

describe("GatewayRoot adapter", () => {
  test("creates a QR/checkout payment with paisa, required idempotency, and safe persisted verification data", async () => {
    calls.length = 0;
    responseBody = { id: "pay_1", status: "pending", amount_minor: 12345, currency: "NPR", external_order_id: "order-1", customer_ref: "customer-1", checkout_url: "https://gatewayroot.com/pay/pay_1", qr_payload: "qr", provider: "fonepay", method: "qr", expires_at: "2026-11-28T12:00:00Z" };
    const payment = await provider().createPayment(input, { idempotencyKey: "attempt-1", customerRef: input.customerRef });
    expect(payment).toMatchObject({ provider: "gatewayroot", merchantReference: "order-1", providerReference: "pay_1", amount: 12345, status: "pending", checkout: { type: "redirect", url: "https://gatewayroot.com/pay/pay_1" }, providerData: { paymentId: "pay_1", customerRef: "customer-1", method: "qr", qrPayload: "qr" } });
    expect(new Headers(calls[0]!.init.headers).get("Idempotency-Key")).toBe("attempt-1");
    expect(JSON.parse(String(calls[0]!.init.body))).toMatchObject({ external_order_id: "order-1", customer_ref: "customer-1", amount_minor: 12345, currency: "NPR", return_url: input.returnUrl });
  });

  test("looks up payment by provider id and maps only verified to completed", async () => {
    calls.length = 0;
    responseBody = { id: "pay_1", status: "needs_review", amount_minor: 12345, currency: "NPR", external_order_id: "order-1", customer_ref: "customer-1", provider: "fonepay", method: "qr", review_reason: "amount_mismatch" };
    const result = await provider().verifyPayment("pay_1", { paymentId: "pay_1", orderId: "order-1", customerRef: "customer-1", amount: 12345 });
    expect(result.status).toBe("pending");
    expect(result.providerData?.reviewReason).toBe("amount_mismatch");
    expect(calls[0]!.url).toEndWith("/api/v1/payments/pay_1");
    responseBody.status = "verified";
    expect((await provider().verifyPayment("pay_1", { paymentId: "pay_1", orderId: "order-1", customerRef: "customer-1", amount: 12345 })).status).toBe("completed");
    responseBody.status = "reversed";
    expect((await provider().verifyPayment("pay_1", { paymentId: "pay_1", orderId: "order-1", customerRef: "customer-1", amount: 12345 })).status).toBe("reversed");
  });

  test("validates timestamped raw-body webhook signature and rejects tampering", async () => {
    const raw = JSON.stringify({ event_id: "evt_1", type: "payment.verified", payment_id: "pay_1", status: "verified" });
    const timestamp = "1795867200";
    const secret = "whsec_example";
    const signature = createHmac("sha256", secret).update(`${timestamp}.${raw}`).digest("hex");
    const event = await provider().verifyWebhook(raw, { timestamp, signature: `v1=${signature}`, eventId: "evt_1" }, secret, { now: Number(timestamp) });
    expect(event.type).toBe("payment.verified");
    await expect(provider().verifyWebhook(`${raw} `, { timestamp, signature: `v1=${signature}`, eventId: "evt_1" }, secret, { now: Number(timestamp) })).rejects.toThrow("signature");
  });

  test("rejects missing idempotency and mismatched create response before returning checkout", async () => {
    calls.length = 0;
    await expect(provider().createPayment(input, { idempotencyKey: "", customerRef: input.customerRef })).rejects.toThrow("idempotencyKey");
    responseBody = { id: "pay_1", status: "pending", amount_minor: 12345, currency: "NPR", external_order_id: "other", customer_ref: "customer-1", checkout_url: "https://gatewayroot.com/pay/pay_1" };
    await expect(provider().createPayment(input, { idempotencyKey: "attempt-1", customerRef: input.customerRef })).rejects.toThrow("does not match");
  });

  test("rejects webhook header and body event ID mismatches", async () => {
    const raw = JSON.stringify({ event_id: "evt_body", type: "payment.verified" });
    const timestamp = "1795867200";
    const secret = "whsec_example";
    const signature = createHmac("sha256", secret).update(`${timestamp}.${raw}`).digest("hex");
    await expect(provider().verifyWebhook(raw, { timestamp, signature: `v1=${signature}`, eventId: "evt_header" }, secret, { now: Number(timestamp) })).rejects.toThrow("event ID");
  });

  test("submits an idempotent Fonepay RRN claim and normalizes a verified response", async () => {
    calls.length = 0;
    responseBody = { id: "pay_1", status: "verified", amount_minor: 12345, currency: "NPR", external_order_id: "order-1", customer_ref: "customer-1", provider: "fonepay", method: "transaction_claim", provider_transaction_id: "tx_1" };
    const result = await provider().claimPayment("pay_1", { rrn: "123456789012", amount: 12345, idempotencyKey: "claim-1", providerData: { paymentId: "pay_1", orderId: "order-1", customerRef: "customer-1", amount: 12345 } });
    expect(result.status).toBe("completed");
    expect(calls[0]!.url).toEndWith("/api/v1/payments/pay_1/verify");
    expect(new Headers(calls[0]!.init.headers).get("Idempotency-Key")).toBe("claim-1");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ rrn: "123456789012", amount_minor: 12345 });
  });

  test("rejects claims with multiple identifiers or mismatched persisted payment data", async () => {
    const persisted = { paymentId: "pay_1", orderId: "order-1", customerRef: "customer-1", amount: 12345 };
    await expect(provider().claimPayment("pay_1", { rrn: "123", identifier: "abc", amount: 12345, idempotencyKey: "claim-1", providerData: persisted } as never)).rejects.toThrow("exactly one");
    await expect(provider().claimPayment("pay_1", { rrn: "123", amount: 12345, idempotencyKey: "claim-1", providerData: { ...persisted, amount: 54321 } })).rejects.toThrow("does not match");
  });

  test("supports NepalPay receipt identifiers and keeps an unresolved claim pending", async () => {
    calls.length = 0;
    responseBody = { id: "pay_1", status: "pending", code: "VERIFICATION_PENDING", claim: { outcome: "pending", status: "open" } };
    const result = await provider().claimPayment("pay_1", { identifier: "ABCDNPKA1234567", amount: 12345, idempotencyKey: "claim-np-1", providerData: { paymentId: "pay_1", orderId: "order-1", customerRef: "customer-1", amount: 12345 } });
    expect(result.status).toBe("pending");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ identifier: "ABCDNPKA1234567", amount_minor: 12345 });
  });

  test("rejects receipt identifiers beyond documented input limits", async () => {
    await expect(provider().claimPayment("pay_1", { rrn: "x".repeat(65), amount: 12345, idempotencyKey: "claim-long", providerData: { paymentId: "pay_1", orderId: "order-1", customerRef: "customer-1", amount: 12345 } })).rejects.toThrow("length limit");
  });
});
