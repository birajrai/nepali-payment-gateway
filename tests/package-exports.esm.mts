import { createGateway, KhaltiProvider } from "nepali-payment-gateway";

const gateway = createGateway([new KhaltiProvider({ secretKey: "typecheck" })]);
gateway.getProvider("khalti");
// @ts-expect-error Provider names are preserved through the ESM export condition.
gateway.getProvider("unknown");
