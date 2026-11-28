import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { PayBridgeNpProvider } from "../src/index";

function makeProvider(fetcher: typeof fetch = async () => Response.json({})) {
  return new PayBridgeNpProvider({ apiKey: "sk_test_example", fetch: fetcher });
}

describe("PayBridgeNP aggregator adapter", () => {
  test("creates idempotent paisa checkout session", async () => {
    let call: { url: string; init?: RequestInit } | undefined;
    const provider = makeProvider(async (input, init) => {
      call = { url: String(input), init };
      return Response.json({ id: "cs_1", checkout_url: "https://checkout.paybridgenp.com/checkout/cs_1", status: "pending", amount: 1234, currency: "NPR", metadata: { orderId: "order-1" } });
    });
    const payment = await provider.createPayment({ amount: 1234, orderId: "order-1", returnUrl: "https://shop.test/return", websiteUrl: "https://shop.test/cancel" }, { idempotencyKey: "550e8400-e29b-41d4-a716-446655440000" });
    expect(call?.url).toBe("https://api.paybridgenp.com/v1/checkout");
    expect(new Headers(call?.init?.headers).get("Authorization")).toBe("Bearer sk_test_example");
    expect(new Headers(call?.init?.headers).get("Idempotency-Key")).toBe("550e8400-e29b-41d4-a716-446655440000");
    expect(JSON.parse(String(call?.init?.body))).toEqual({ amount: 1234, currency: "NPR", returnUrl: "https://shop.test/return", cancelUrl: "https://shop.test/cancel", metadata: { orderId: "order-1" } });
    expect(payment.checkout).toEqual({ type: "redirect", url: "https://checkout.paybridgenp.com/checkout/cs_1" });
    expect(payment.providerData).toMatchObject({ sessionId: "cs_1", orderId: "order-1", amount: 1234 });
  });

  test("requires a UUID v4 idempotency key so callers can safely persist and retry it", async () => {
    await expect(makeProvider().createPayment({ amount: 1234, orderId: "order-1", returnUrl: "https://shop.test/return" }))
      .rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(makeProvider().createPayment({ amount: 1234, orderId: "order-1", returnUrl: "https://shop.test/return" }, { idempotencyKey: "order-1" }))
      .rejects.toThrow("UUID v4");
  });

  test("verifies a session and its associated payment against persisted order and amount", async () => {
    const paths: string[] = [];
    const provider = makeProvider(async (input) => {
      paths.push(String(input));
      if (paths.length === 1) return Response.json({ id: "cs_1", status: "success", paymentId: "pay_1", metadata: { orderId: "order-1" }, amount: 1234, currency: "NPR" });
      return Response.json({ id: "pay_1", status: "success", amount: 1234, currency: "NPR", metadata: { orderId: "order-1" } });
    });
    const result = await provider.verifyPayment("cs_1", { sessionId: "cs_1", orderId: "order-1", amount: 1234 });
    expect(paths).toEqual(["https://api.paybridgenp.com/v1/sessions/cs_1", "https://api.paybridgenp.com/v1/payments/pay_1"]);
    expect(result.status).toBe("completed");
  });

  test("keeps unpaid sessions pending and rejects mismatched payment data", async () => {
    const provider = makeProvider(async () => Response.json({ id: "cs_1", status: "pending", metadata: { orderId: "order-1" }, amount: 1234, currency: "NPR" }));
    expect((await provider.verifyPayment("cs_1", { sessionId: "cs_1", orderId: "order-1", amount: 1234 })).status).toBe("pending");
    const mismatch = makeProvider(async () => Response.json({ id: "cs_1", status: "success", paymentId: "pay_1", metadata: { orderId: "order-1" }, amount: 1235, currency: "NPR" }));
    await expect(mismatch.getPayment("cs_1", { sessionId: "cs_1", orderId: "order-1", amount: 1234 })).rejects.toMatchObject({ code: "PAYMENT_MISMATCH" });
  });

  test("verifies timestamped raw-body webhook signatures", async () => {
    const provider = makeProvider();
    const body = JSON.stringify({ id: "evt_1", type: "payment.succeeded", data: { id: "pay_1", amount: 1234, currency: "NPR" } });
    const timestamp = "1791100000";
    const secret = "whsec_example";
    const signature = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
    expect((await provider.verifyWebhook(body, `t=${timestamp},v1=${signature}`, secret, { now: Number(timestamp) })).type).toBe("payment.succeeded");
    await expect(provider.verifyWebhook(body, `t=${timestamp},v1=${signature}`, secret, { now: Number(timestamp) + 301 })).rejects.toMatchObject({ code: "INVALID_SIGNATURE" });
  });
});
