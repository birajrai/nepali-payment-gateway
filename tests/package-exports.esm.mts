import { createGateway, ApinepalProvider, EkPaymentProvider, KhaltiProvider, PayBridgeNpProvider } from "nepali-payment-gateway";

const gateway = createGateway([new ApinepalProvider({ apiKey: "sk_test_example", amountFormat: "npr" }), new KhaltiProvider({ secretKey: "typecheck" }), new EkPaymentProvider({ apiKey: "ek_test_sk_example" }), new PayBridgeNpProvider({ apiKey: "sk_test_example" })]);
gateway.getProvider("apinepal");
gateway.getProvider("khalti");
gateway.getProvider("ekpayment");
gateway.getProvider("paybridgenp");
// @ts-expect-error Provider names are preserved through the ESM export condition.
gateway.getProvider("unknown");
