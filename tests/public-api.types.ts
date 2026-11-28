import { createGateway, ApinepalProvider, KhaltiProvider, EsewaProvider, HamroPayProvider, PaymentsnpProvider, NcashProvider } from "../src/index";
const gateway = createGateway([
  new ApinepalProvider({ apiKey: "sk_test_example", amountFormat: "paisa", webhookUrl: "https://shop.test/webhook" }),
  new KhaltiProvider({ secretKey: "sandbox" }),
  new EsewaProvider({ productCode: "EPAYTEST", secretKey: "test", failureUrl: "https://shop.test/fail" }),
  new HamroPayProvider({ merchantId: "m", clientId: "c", clientApiKey: "k", clientSecret: "s", failureUrl: "https://shop.test/fail" }),
  new PaymentsnpProvider({ apiKey: "np_test_example" }),
  new NcashProvider({ apiKey: "mck_test_example", productName: (input) => input.orderId })
]);
// @ts-expect-error Transport settings belong to provider constructors, not the gateway.
createGateway([], { fetch: globalThis.fetch });
const khalti = gateway.getProvider("khalti");
void khalti.getBanks("ebanking");
void khalti.createBankPayment({ amount: 1000, orderId: "x", returnUrl: "https://shop.test", websiteUrl: "https://shop.test" }, { bank: "bank-id", mode: "EBANKING" });
const hamropay = gateway.getProvider("hamropay");
void hamropay.verifyWebhook({ merchantTxnId: "order-1", merchantId: "m", status: "COMPLETED", amount: 10 }, "signature");
const paymentsnp = gateway.getProvider("paymentsnp");
void paymentsnp.verifyWebhook("{}", "t=1,v1=signature", "whsec_test");
const apinepal = gateway.getProvider("apinepal");
void apinepal.createPayment({ amount: 1000, orderId: "order-1", returnUrl: "https://shop.test/return" }, { idempotencyKey: "attempt-1" });
void apinepal.verifyWebhook("{}", "t=1,v1=signature", "whsec_test");
// @ts-expect-error provider names are inferred from registration
void gateway.getProvider("fonepay");
