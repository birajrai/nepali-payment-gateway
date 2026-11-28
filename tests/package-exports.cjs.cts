import { createGateway, ApinepalProvider, EkPaymentProvider, KhaltiProvider } from "nepali-payment-gateway";

const gateway = createGateway([new ApinepalProvider({ apiKey: "sk_test_example", amountFormat: "paisa" }), new KhaltiProvider({ secretKey: "typecheck" }), new EkPaymentProvider({ apiKey: "ek_test_sk_example" })]);
gateway.getProvider("apinepal");
gateway.getProvider("khalti");
gateway.getProvider("ekpayment");
// @ts-expect-error Provider names are preserved through the CommonJS export condition.
gateway.getProvider("unknown");
