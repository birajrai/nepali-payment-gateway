import { createGateway, KhaltiProvider } from "nepali-payment-gateway";

const gateway = createGateway([new KhaltiProvider({ secretKey: "typecheck" })]);
gateway.getProvider("khalti");
// @ts-expect-error Provider names are preserved through the CommonJS export condition.
gateway.getProvider("unknown");
