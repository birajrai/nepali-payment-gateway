import { createGateway, ApinepalProvider, KhaltiProvider } from "nepali-payment-gateway";

const gateway = createGateway([new ApinepalProvider({ apiKey: "sk_test_example", amountFormat: "paisa" }), new KhaltiProvider({ secretKey: "typecheck" })]);
gateway.getProvider("apinepal");
gateway.getProvider("khalti");
// @ts-expect-error Provider names are preserved through the CommonJS export condition.
gateway.getProvider("unknown");
