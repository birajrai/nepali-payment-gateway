import { createHmac } from "node:crypto";
import { describe, expect, test } from "bun:test";
import * as sdk from "../src/index";

const Provider = (sdk as any).HamroPayProvider as new (options: any) => any;
const requests: Array<{ url: string; init: RequestInit }> = [];
let transactionResponse: Record<string, unknown> = {};

const fakeFetch: typeof fetch = async (input, init) => {
  const url = String(input);
  requests.push({ url, init: init! });
  return new Response(JSON.stringify(url.endsWith("sessionId")
    ? { sessionId: "session-123", merchantId: "merchant-1" }
    : transactionResponse), { status: 200, headers: { "content-type": "application/json" } });
};

const baseOptions = { merchantId: "merchant-1", clientId: "client-1", clientApiKey: "api-key", clientSecret: "client-secret", failureUrl: "https://shop.test/fail", webhookSecret: "webhook-secret", fetch: fakeFetch };
const input = { amount: 12_550, orderId: "order-1", returnUrl: "https://shop.test/ok", websiteUrl: "https://shop.test" };
const signature = (message: string, secret: string) => createHmac("sha512", secret).update(message).digest("base64");

describe("Hamro Pay adapter", () => {
  test("creates a signed session and returns the documented hosted checkout form", async () => {
    requests.length = 0;
    const provider = new Provider(baseOptions);
    const payment = await provider.createPayment(input);
    const requestBody = JSON.parse(String(requests[0]!.init.body));
    expect(requests[0]!.url).toBe("https://uat-payclient.hamropatro.com/v1/checkout/sessionId");
    expect(requests[0]!.init.headers).toMatchObject({
      "Client-Id": "client-1",
      "Client-API-Key": "api-key",
      Connection: "close",
      Signature: signature("order-1,12550,merchant-1,client-1,api-key", "client-secret")
    });
    expect(requests[0]!.init.redirect).toBe("error");
    expect(requestBody).toMatchObject({ merchantTxnId: "order-1", transactionAmount: "12550", merchantId: "merchant-1" });
    expect(payment.checkout).toMatchObject({ type: "form", method: "POST", url: "https://uat-checkout-pay.hamropatro.com/api/checkout" });
    if (payment.checkout?.type !== "form") throw new Error("Expected checkout form");
    expect(payment.checkout.fields).toMatchObject({ merchant_id: "merchant-1", session_id: "session-123", merchant_transaction_id: "order-1" });
    expect(payment.checkout.fields.token).toBe(signature("merchant-1,order-1,session-123,12550,client-1,api-key", "client-secret"));
  });

  test("preserves optional product display and platform commission fields", async () => {
    requests.length = 0;
    const provider = new Provider({
      ...baseOptions,
      productList: () => [{ name: "T-shirt", imageUrl: "https://shop.test/shirt.png", description: "Cotton shirt", price: 125.5, quantity: 1 }],
      clientCommissionConfig: () => ({ commissionMerchantId: "platform-1", commissionPercentage: 3 })
    });
    await provider.createPayment(input);
    expect(JSON.parse(String(requests[0]!.init.body))).toMatchObject({
      productList: [{ name: "T-shirt", price: 125.5, quantity: 1 }],
      clientCommissionConfig: { commissionMerchantId: "platform-1", commissionPercentage: 3 }
    });
  });

  test("rejects an invalid commission configuration before making a request", async () => {
    requests.length = 0;
    const provider = new Provider({ ...baseOptions, clientCommissionConfig: () => ({ commissionMerchantId: "platform-1", commissionAmount: 3, commissionPercentage: 3 }) });
    await expect(provider.createPayment(input)).rejects.toThrow("exactly one");
    expect(requests).toHaveLength(0);
  });

  test("enforces documented amount and merchant transaction ID limits", async () => {
    const provider = new Provider(baseOptions);
    await expect(provider.createPayment({ ...input, amount: 999 })).rejects.toThrow("between 1000");
    await expect(provider.createPayment({ ...input, amount: 5_000_001 })).rejects.toThrow("5000000 paisa");
    await expect(provider.createPayment({ ...input, orderId: "a".repeat(26) })).rejects.toThrow("25 characters");
  });

  test("verifies status server-side, converts returned rupees to paisa, and checks the order", async () => {
    requests.length = 0;
    transactionResponse = { merchantTransactionId: "order-1", trackingId: "track-1", status: "COMPLETED", amount: 125.5 };
    const provider = new Provider(baseOptions);
    const payment = await provider.verifyPayment("order-1", { expectedAmount: 12_550 });
    expect(requests[0]!.url).toBe("https://uat-payclient.hamropatro.com/v1/checkout/transaction");
    expect(requests[0]!.init.headers).toMatchObject({ Signature: signature("order-1,merchant-1,client-1,api-key", "client-secret") });
    expect(payment).toMatchObject({ merchantReference: "order-1", providerReference: "track-1", amount: 12_550, currency: "NPR", status: "completed" });
  });

  test("rejects status responses with a different transaction or amount", async () => {
    transactionResponse = { merchantTxnId: "another-order", status: "COMPLETED", amount: 125.5 };
    const provider = new Provider(baseOptions);
    await expect(provider.getPayment("order-1", { expectedAmount: 12_550 })).rejects.toThrow("does not match");
    transactionResponse = { merchantTxnId: "order-1", status: "COMPLETED", amount: 125.49 };
    await expect(provider.getPayment("order-1", { expectedAmount: 12_550 })).rejects.toThrow("does not match");
  });

  test("requires persisted expected amount before checking transaction status", async () => {
    const provider = new Provider(baseOptions);
    await expect(provider.verifyPayment("order-1")).rejects.toThrow("needs expectedAmount");
  });

  test("keeps zero-amount unfinished transactions pending instead of treating them as mismatches", async () => {
    transactionResponse = { merchantTxnId: "order-1", status: "PENDING", amount: 0 };
    const provider = new Provider(baseOptions);
    const payment = await provider.verifyPayment("order-1", { expectedAmount: 12_550 });
    expect(payment).toMatchObject({ amount: 12_550, status: "pending" });
  });

  test("validates signed webhook fields with the separate webhook secret", () => {
    const provider = new Provider(baseOptions);
    const payload = { merchantTxnId: "order-1", merchantId: "merchant-1", amount: 125.5, status: "COMPLETED" };
    const validSignature = signature("order-1,merchant-1,COMPLETED,125.5", "webhook-secret");
    expect(provider.verifyWebhook(payload, validSignature)).toBe(true);
    expect(provider.verifyWebhook({ ...payload, amount: 125.5 }, signature("order-1,merchant-1,COMPLETED,125.50", "webhook-secret"))).toBe(true);
    expect(provider.verifyWebhook(payload, "invalid")).toBe(false);
    expect(provider.verifyWebhook({ ...payload, amount: "125.5" } as any, validSignature)).toBe(false);
    expect(new Provider({ ...baseOptions, webhookSecret: undefined }).verifyWebhook(payload, validSignature)).toBe(false);
  });

  test("requires explicit production endpoints from merchant onboarding", () => {
    expect(() => new Provider({ ...baseOptions, environment: "production" })).toThrow("production API and gateway URLs");
    expect(() => new Provider({ ...baseOptions, environment: "production", apiBaseUrl: "http://api.test", gatewayUrl: "http://checkout.test" })).toThrow("HTTPS");
  });
});
