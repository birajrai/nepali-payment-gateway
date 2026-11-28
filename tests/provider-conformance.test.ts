import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import {
  ApinepalProvider,
  CellpayUpgProvider,
  ConnectIpsProvider,
  EsewaIntentProvider,
  EsewaProvider,
  EkPaymentProvider,
  GatewayRootProvider,
  HamroPayProvider,
  KhaltiProvider,
  NcashProvider,
  NepalPayQrProvider,
  PayBridgeNpProvider,
  PaymentsnpProvider,
  type Capability,
  type PaymentProvider,
} from "../src/index";

const key = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const adapters: PaymentProvider[] = [
  new ApinepalProvider({ apiKey: "sk_test_key", amountFormat: "npr" }),
  new KhaltiProvider({ secretKey: "test" }),
  new EsewaProvider({ productCode: "EPAYTEST", secretKey: "test", failureUrl: "https://shop.test/fail" }),
  new EsewaIntentProvider({ productCode: "EPAYTEST", secretKey: "test", callbackUrl: "https://shop.test/callback" }),
  new ConnectIpsProvider({ merchantId: "1", appId: "app-1", appName: "Shop", password: "test", privateKey: key, successUrl: "https://shop.test/success", failureUrl: "https://shop.test/fail" }),
  new CellpayUpgProvider({ merchantId: "1", merchantName: "Shop", secretKey: "test", baseUrl: "https://upg.test", signatureMode: "sha512-values", paymentMethod: "FonePay" }),
  new HamroPayProvider({ merchantId: "1", clientId: "client", clientApiKey: "key", clientSecret: "secret", failureUrl: "https://shop.test/fail" }),
  new PaymentsnpProvider({ apiKey: "np_test_key" }),
  new NcashProvider({ apiKey: "mck_test_key" }),
  new PayBridgeNpProvider({ apiKey: "sk_test_example" }),
  new GatewayRootProvider({ apiKey: "gr_test_sk_test" }),
  new EkPaymentProvider({ apiKey: "ek_test_sk_test" }),
  new NepalPayQrProvider({ merchantId: "merchant", acquirerId: "acquirer", merchantName: "Shop", merchantCategoryCode: "5411", username: "user", password: "secret", privateKey: key, callbackPublicKey: generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey, merchantCity: "Kathmandu", storeLabel: "Shop", baseUrl: "https://nchl.test" }),
];

describe("built-in provider conformance", () => {
  test("provider identities are unique and all expose the normalized payment lifecycle", () => {
    expect(new Set(adapters.map((adapter) => adapter.name)).size).toBe(adapters.length);
    for (const adapter of adapters) {
      expect(adapter.capabilities).toContain("createPayment");
      expect(adapter.capabilities).toContain("verifyPayment");
      expect(typeof adapter.createPayment).toBe("function");
      expect(typeof adapter.verifyPayment).toBe("function");
    }
  });

  test("declared optional capabilities have corresponding public adapter methods", () => {
    for (const adapter of adapters) {
      const methods = adapter as PaymentProvider & {
        verifyCallback?: unknown;
        verifyWebhook?: unknown;
        listTransactions?: unknown;
      };
      expect(adapter.capabilities.includes("getPayment")).toBe(typeof adapter.getPayment === "function");
      expect(adapter.capabilities.includes("refund")).toBe(typeof adapter.refund === "function");
      expect(adapter.capabilities.includes("reconciliation")).toBe(typeof methods.listTransactions === "function");
      const hasCallbackVerifier = typeof methods.verifyCallback === "function" || typeof methods.verifyWebhook === "function";
      expect(adapter.capabilities.includes("callbacks" as Capability)).toBe(hasCallbackVerifier);
    }
  });
});
