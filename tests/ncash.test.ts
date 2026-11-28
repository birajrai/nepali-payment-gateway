import { describe, expect, test } from "bun:test";
import { NcashProvider } from "../src/providers/ncash";

const options = (fetch: typeof globalThis.fetch) => ({ apiKey: "mck_test_key", fetch });

describe("N-Cash adapter", () => {
  test("rejects insecure custom API endpoints", () => {
    expect(() => new NcashProvider({ apiKey: "mck_test_key", baseUrl: "http://localhost:8080", fetch })).toThrow("HTTPS");
  });

  test("initializes a paisa checkout and returns the hosted payment URL", async () => {
    let requestUrl = "";
    let requestInit: RequestInit | undefined;
    const provider = new NcashProvider(options(async (input, init) => {
      requestUrl = String(input);
      requestInit = init;
      return Response.json({ status: "completed", payload: { process_id: "process-1", payment_url: "https://pay.himalpay.test/checkout" } });
    }));

    const payment = await provider.createPayment({
      amount: 5000,
      orderId: "order-1",
      returnUrl: "https://merchant.test/payment/return",
      customer: { name: "Ram", email: "ram@example.test", phone: "9800000000" },
    });

    expect(requestUrl).toBe("https://uatapi.himalpay.com.np/api/v1/checkout/checkout-initiate");
    expect(requestInit?.method).toBe("POST");
    expect(new Headers(requestInit?.headers).get("X-Checkout-API-Key")).toBe("mck_test_key");
    expect(JSON.parse(String(requestInit?.body))).toEqual({
      return_url: "https://merchant.test/payment/return",
      amount: 5000,
      purchase_order_identifier: "order-1",
      product_name: "order-1",
      customer_details: { name: "Ram", email: "ram@example.test", phone: "9800000000" },
    });
    expect(payment).toMatchObject({
      provider: "ncash",
      merchantReference: "order-1",
      providerReference: "process-1",
      amount: 5000,
      currency: "NPR",
      status: "pending",
      checkout: { type: "redirect", url: "https://pay.himalpay.test/checkout" },
      providerData: { processId: "process-1", orderId: "order-1", amount: 5000 },
    });
  });

  test("confirms payment with the server-side status endpoint and checks persisted order and amount", async () => {
    let requestUrl = "";
    const provider = new NcashProvider(options(async (input) => {
      requestUrl = String(input);
      return Response.json({
        initialization: { process_id: "process-1", purchase_order_identifier: "order-1", amount: 5000, status: "completed" },
        payment: { process_id: "process-1", amount: 5000, status: "completed" },
      });
    }));

    const payment = await provider.verifyPayment("process-1", { processId: "process-1", orderId: "order-1", amount: 5000 });

    expect(requestUrl).toBe("https://uatapi.himalpay.com.np/api/v1/checkout/checkout-status");
    expect(payment).toMatchObject({ provider: "ncash", merchantReference: "order-1", providerReference: "process-1", amount: 5000, status: "completed" });
    await expect(provider.getPayment("process-1")).rejects.toThrow("persisted");
    await expect(provider.getPayment("process-1", { processId: "process-1", orderId: "other-order", amount: 5000 })).rejects.toThrow("does not match");
    await expect(provider.getPayment("process-1", { processId: "process-1", orderId: "order-1", amount: 6000 })).rejects.toThrow("does not match");
  });

  test("keeps indeterminate payment status pending and rejects an untrusted checkout URL", async () => {
    const provider = new NcashProvider(options(async () => Response.json({
      initialization: { process_id: "process-1", purchase_order_identifier: "order-1", amount: 5000, status: "completed" },
      payment: { process_id: "process-1", amount: 5000, status: "unknown" },
    })));
    const payment = await provider.getPayment("process-1", { processId: "process-1", orderId: "order-1", amount: 5000 });
    expect(payment.status).toBe("pending");

    const unsafeProvider = new NcashProvider(options(async () => Response.json({ status: "completed", payload: { process_id: "process-1", payment_url: "http://evil.test/checkout" } })));
    await expect(unsafeProvider.createPayment({ amount: 5000, orderId: "order-1", returnUrl: "https://merchant.test/return" })).rejects.toThrow("insecure checkout URL");
  });
});
