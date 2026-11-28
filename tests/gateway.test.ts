import { describe, expect, test } from "bun:test";
import { createGateway, type PaymentProvider } from "../src/index";
const mock: PaymentProvider = { name: "mock", capabilities: ["createPayment", "verifyPayment"], async createPayment(input) { return { provider: "mock", merchantReference: input.orderId, providerReference: "p-1", amount: input.amount, currency: "NPR", status: "pending", checkout: { type: "redirect", url: "https://pay.example.test" } }; }, async verifyPayment() { return { provider: "mock", merchantReference: "order-1", amount: 100, currency: "NPR", status: "completed" }; } };
describe("gateway contract", () => {
 test("registers and calls a provider", async () => { const g=createGateway([mock]); expect(g.providerNames).toEqual(["mock"]); expect((await g.createPayment("mock", { amount: 100, orderId: "order-1", returnUrl: "https://merchant.test/return" })).status).toBe("pending"); });
 test("rejects fractional paisa and insecure return urls", async () => { const g=createGateway([mock]); expect(() => g.createPayment("mock", { amount: 1.2, orderId: "x", returnUrl: "https://merchant.test" })).toThrow("positive integer"); expect(() => g.createPayment("mock", { amount: 2, orderId: "x", returnUrl: "http://merchant.test" })).toThrow("HTTPS"); });
 test("errors on missing provider and unsupported operation", async () => { const g=createGateway([mock]); expect(() => g.getProvider("missing")).toThrow("Unknown payment provider"); expect(() => g.refund("mock", "p-1")).toThrow("does not support refund"); });
 test("rejects duplicate registrations", () => { expect(() => createGateway([mock, mock])).toThrow("already registered"); });
});
