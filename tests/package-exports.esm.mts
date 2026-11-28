import { createGateway, ApinepalProvider, KhaltiProvider } from "nepali-payment-gateway";

const gateway = createGateway([new ApinepalProvider({ apiKey: "sk_test_example", amountFormat: "npr" }), new KhaltiProvider({ secretKey: "typecheck" })]);
gateway.getProvider("apinepal");
gateway.getProvider("khalti");
// @ts-expect-error Provider names are preserved through the ESM export condition.
gateway.getProvider("unknown");
