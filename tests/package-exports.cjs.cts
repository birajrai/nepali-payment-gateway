import { createGateway, ApinepalProvider, EkPaymentProvider, KhaltiProvider, NepalPayQrProvider, PayBridgeNpProvider, type NepalPayQrCallback } from "nepali-payment-gateway";

const gateway = createGateway([new ApinepalProvider({ apiKey: "sk_test_example", amountFormat: "paisa" }), new KhaltiProvider({ secretKey: "typecheck" }), new EkPaymentProvider({ apiKey: "ek_test_sk_example" }), new PayBridgeNpProvider({ apiKey: "sk_test_example" }), new NepalPayQrProvider({ merchantId: "m", acquirerId: "a", merchantName: "Shop", merchantCategoryCode: "5411", username: "u", password: "p", privateKey: "pem", callbackPublicKey: "cert", merchantCity: "Kathmandu", storeLabel: "Shop", baseUrl: "https://nchl.test" })]);
gateway.getProvider("apinepal");
gateway.getProvider("khalti");
gateway.getProvider("ekpayment");
gateway.getProvider("paybridgenp");
gateway.getProvider("nepalpay-qr").createPayment({ amount: 1000, orderId: "nqr-1", returnUrl: "https://shop.example/return" }, { qrImage: true });
const callbackType: Partial<NepalPayQrCallback> = { status: "SUCCESS" };
void callbackType;
// @ts-expect-error PayBridgeNP requires a UUID v4 idempotency key for each logical checkout.
gateway.getProvider("paybridgenp").createPayment({ amount: 1000, orderId: "order", returnUrl: "https://shop.example/return" });
gateway.getProvider("paybridgenp").createPayment({ amount: 1000, orderId: "order", returnUrl: "https://shop.example/return" }, { idempotencyKey: "550e8400-e29b-41d4-a716-446655440000" });
// @ts-expect-error Provider names are preserved through the CommonJS export condition.
gateway.getProvider("unknown");
