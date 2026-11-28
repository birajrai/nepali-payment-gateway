import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { EkPaymentProvider } from "../src/providers/ekpayment";

const calls: Array<{ url: string; init: RequestInit }> = [];
const responses: Array<{ body: unknown; status?: number }> = [];
const fetcher: typeof fetch = async (input, init) => {
  calls.push({ url: String(input), init: init! });
  const next = responses.shift() ?? { body: {} };
  return new Response(JSON.stringify(next.body), { status: next.status ?? 200 });
};
const provider = () => new EkPaymentProvider({ apiKey: "ek_test_sk_example", fetch: fetcher });
const input = { amount: 125000, orderId: "order-10492", returnUrl: "https://shop.example/thanks", customer: { name: "Sita Sharma", email: "sita@example.com", phone: "+9779812345678" } };

describe("EK Payment aggregator adapter", () => {
  test("creates an idempotent NPR checkout session and preserves verification state", async () => {
    calls.length = 0;
    responses.push({ body: { status: "success", data: { id: "cs_1", status: "open", amountPaisa: 125000, currency: "NPR", metadata: { orderId: "order-10492" }, checkoutUrl: "https://payment.ekrasunya.com/pay/cs_1", returnUrl: input.returnUrl } } });
    const payment = await provider().createPayment(input, { idempotencyKey: "order-10492-attempt-1", allowedProviders: ["khalti", "nepalpay"] });
    expect(payment).toMatchObject({ provider: "ekpayment", merchantReference: "order-10492", providerReference: "cs_1", amount: 125000, currency: "NPR", status: "pending", checkout: { type: "redirect", url: "https://payment.ekrasunya.com/pay/cs_1" }, providerData: { sessionId: "cs_1", orderId: "order-10492", amount: 125000 } });
    expect(new Headers(calls[0]!.init.headers).get("X-API-Key")).toBe("ek_test_sk_example");
    expect(new Headers(calls[0]!.init.headers).get("Idempotency-Key")).toBe("order-10492-attempt-1");
    expect(JSON.parse(String(calls[0]!.init.body))).toMatchObject({ amountPaisa: 125000, returnUrl: input.returnUrl, metadata: { orderId: "order-10492" }, allowedProviders: ["khalti", "nepalpay"], customer: input.customer });
  });

  test("confirms paid sessions by fetching the associated payment and matching order and amount", async () => {
    calls.length = 0;
    responses.push(
      { body: { status: "success", data: { id: "cs_1", status: "paid", amountPaisa: 125000, currency: "NPR", metadata: { orderId: "order-10492" }, paymentId: "pay_1", checkoutUrl: "https://payment.ekrasunya.com/pay/cs_1" } } },
      { body: { status: "success", data: { id: "pay_1", status: "succeeded", sessionId: "cs_1", amountPaisa: 125000, provider: "khalti", providerRef: "KHL-1", metadata: { orderId: "order-10492" } } } },
    );
    const result = await provider().verifyPayment("cs_1", { sessionId: "cs_1", orderId: "order-10492", amount: 125000 });
    expect(result).toMatchObject({ status: "completed", providerReference: "cs_1", amount: 125000, providerData: { paymentId: "pay_1", provider: "khalti", providerReference: "KHL-1" } });
    expect(calls.map((call) => call.url)).toEqual(["https://payment-api.ekrasunya.com/api/v1/checkout/sessions/cs_1", "https://payment-api.ekrasunya.com/api/v1/payments/pay_1"]);
  });

  test("keeps open sessions pending without treating a return redirect as payment proof", async () => {
    responses.push({ body: { data: { id: "cs_2", status: "open", amountPaisa: 125000, currency: "NPR", metadata: { orderId: "order-10492" }, paymentId: null, checkoutUrl: "https://payment.ekrasunya.com/pay/cs_2" } } });
    const result = await provider().getPayment("cs_2", { sessionId: "cs_2", orderId: "order-10492", amount: 125000 });
    expect(result.status).toBe("pending");
  });

  test("verifies timestamped raw-body HMAC webhook signature and rejects tampering", async () => {
    const raw = JSON.stringify({ id: "evt_1", object: "event", type: "payment.succeeded", data: { object: { id: "pay_1", status: "succeeded" } } });
    const timestamp = "1795867200";
    const secret = "whsec_example";
    const signature = createHmac("sha256", secret).update(`${timestamp}.${raw}`).digest("hex");
    const headers = { "X-EKPay-Signature": `t=${timestamp},v1=${signature}`, "X-EKPay-Event-Id": "evt_1" };
    const event = await provider().verifyWebhook(raw, headers, secret, { now: Number(timestamp) });
    expect(event.type).toBe("payment.succeeded");
    await expect(provider().verifyWebhook(`${raw} `, headers, secret, { now: Number(timestamp) })).rejects.toThrow("signature");
  });

  test("rejects mismatched checkout amounts, invalid idempotency, and non-HTTPS returned URLs", async () => {
    calls.length = 0;
    await expect(provider().createPayment(input, { idempotencyKey: " " })).rejects.toThrow("idempotencyKey");
    responses.push({ body: { data: { id: "cs_1", status: "open", amountPaisa: 1, currency: "NPR", metadata: { orderId: "order-10492" }, checkoutUrl: "http://evil.example/pay" } } });
    await expect(provider().createPayment(input, { idempotencyKey: "key-1" })).rejects.toThrow("does not match");
    responses.push({ body: { data: { id: "cs_2", status: "open", amountPaisa: 125000, currency: "NPR", metadata: { orderId: "order-10492" }, checkoutUrl: "http://evil.example/pay" } } });
    await expect(provider().createPayment(input, { idempotencyKey: "key-2" })).rejects.toThrow("HTTPS");
    expect(calls).toHaveLength(2);
  });

  test("enforces documented customer and description limits before creating a session", async () => {
    calls.length = 0;
    await expect(provider().createPayment({ ...input, customer: { name: "x".repeat(121) } }, { idempotencyKey: "key-name" })).rejects.toThrow("customer name");
    await expect(provider().createPayment({ ...input, customer: { phone: "9812345678" } }, { idempotencyKey: "key-phone" })).rejects.toThrow("E.164");
    await expect(provider().createPayment(input, { idempotencyKey: "key-description", description: "x".repeat(201) })).rejects.toThrow("description");
    expect(calls).toHaveLength(0);
  });
});
