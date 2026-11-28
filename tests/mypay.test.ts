import { describe, expect, test } from "bun:test";
import { MypayProvider } from "../src/index";

function options(fetcher: typeof fetch): ConstructorParameters<typeof MypayProvider>[0] {
  return { apiKey: "mypay-test-key", baseUrl: "https://mypay.test", fetch: fetcher };
}

describe("MyPay adapter", () => {
  test("creates a hosted checkout and persists merchant transaction and amount", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const provider = new MypayProvider(options(async (input, init) => {
      calls.push({ url: String(input), init });
      return Response.json({ MerchantTransactionId: "order-1", RedirectURL: "https://checkout.mypay.com/session", status: true, ReponseCode: 1 });
    }));
    const payment = await provider.createPayment({ amount: 1234, orderId: "order-1", returnUrl: "https://shop.test/return" });
    expect(calls[0]?.url).toBe("https://mypay.test/api/use-mypay-payments");
    expect(new Headers(calls[0]?.init?.headers).get("API_KEY")).toBe("mypay-test-key");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ MerchantTransactionId: "order-1", ReturnUrl: "https://shop.test/return", Amount: 1234 });
    expect(payment.checkout).toEqual({ type: "redirect", url: "https://checkout.mypay.com/session" });
    expect(payment.providerData).toEqual({ merchantTransactionId: "order-1", amount: 1234 });
  });

  test("confirms payment using server-side status rather than trusting the browser return", async () => {
    const calls: string[] = [];
    const provider = new MypayProvider(options(async (input) => {
      calls.push(String(input));
      return Response.json({ MerchantTransactionId: "order-1", Status: 1, OrderId: "9", status: true });
    }));
    const payment = await provider.verifyPayment("order-1", { merchantTransactionId: "order-1", amount: 1234 });
    expect(calls).toEqual(["https://mypay.test/api/use-mypay-payments-status"]);
    expect(payment.status).toBe("completed");
    expect(payment.amount).toBe(1234);
  });

  test("maps documented unsuccessful and in-progress states without false completion", async () => {
    for (const [status, expected] of [[2, "failed"], [3, "cancelled"], [4, "pending"], [5, "pending"], [99, "pending"]] as const) {
      const provider = new MypayProvider(options(async () => Response.json({ MerchantTransactionId: "order-1", Status: status, status: true })));
      expect((await provider.getPayment("order-1", { merchantTransactionId: "order-1", amount: 1234 })).status).toBe(expected);
    }
  });

  test("rejects mismatched persisted values and unsafe checkout URLs", async () => {
    const mismatch = new MypayProvider(options(async () => Response.json({ MerchantTransactionId: "other-order", Status: 1 })));
    await expect(mismatch.verifyPayment("order-1", { merchantTransactionId: "order-1", amount: 1234 })).rejects.toMatchObject({ code: "PAYMENT_MISMATCH" });
    const unsafe = new MypayProvider(options(async () => Response.json({ MerchantTransactionId: "order-1", RedirectURL: "http://evil.test", status: true, ReponseCode: 1 })));
    await expect(unsafe.createPayment({ amount: 1234, orderId: "order-1", returnUrl: "https://shop.test/return" })).rejects.toMatchObject({ code: "INVALID_PROVIDER_RESPONSE" });
  });

  test("requires valid credentials, amounts, endpoints, and persisted verification data", async () => {
    expect(() => new MypayProvider({ apiKey: "", baseUrl: "https://mypay.test" })).toThrow("apiKey is required");
    expect(() => new MypayProvider({ apiKey: "key", baseUrl: "http://mypay.test" })).toThrow("HTTPS");
    const provider = new MypayProvider(options(async () => Response.json({})));
    await expect(provider.createPayment({ amount: 0, orderId: "order-1", returnUrl: "https://shop.test/return" })).rejects.toMatchObject({ code: "INVALID_AMOUNT" });
    await expect(provider.verifyPayment("order-1")).rejects.toMatchObject({ code: "MISSING_PROVIDER_DATA" });
  });
});
