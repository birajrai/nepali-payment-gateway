import { createGateway, ApinepalProvider, EkPaymentProvider, KhaltiProvider, MypayProvider } from "nepali-payment-gateway";

const gateway = createGateway([new ApinepalProvider({ apiKey: "sk_test_example", amountFormat: "paisa" }), new KhaltiProvider({ secretKey: "typecheck" }), new EkPaymentProvider({ apiKey: "ek_test_sk_example" }), new MypayProvider({ apiKey: "mypay-test-key" })]);
gateway.getProvider("apinepal");
gateway.getProvider("khalti");
gateway.getProvider("ekpayment");
gateway.getProvider("mypay");
// @ts-expect-error Provider names are preserved through the CommonJS export condition.
gateway.getProvider("unknown");
