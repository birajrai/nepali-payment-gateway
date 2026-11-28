import { NepalPayQrProvider } from "nepali-payment-gateway";

const qr = new NepalPayQrProvider({
  merchantId: process.env.NCHL_MERCHANT_ID!,
  acquirerId: process.env.NCHL_ACQUIRER_ID!,
  merchantName: process.env.NCHL_MERCHANT_NAME!,
  merchantCategoryCode: process.env.NCHL_MCC!,
  merchantCity: process.env.NCHL_MERCHANT_CITY!,
  storeLabel: process.env.NCHL_STORE_LABEL!,
  username: process.env.NCHL_QR_USERNAME!,
  password: process.env.NCHL_QR_PASSWORD!,
  privateKey: process.env.NCHL_MERCHANT_PRIVATE_KEY_PEM!,
  callbackPublicKey: process.env.NCHL_CALLBACK_PUBLIC_KEY_PEM!,
  baseUrl: process.env.NCHL_QR_BASE_URL!,
  reportBaseUrl: process.env.NCHL_REPORT_BASE_URL,
  oauthClientId: process.env.NCHL_OAUTH_CLIENT_ID,
  oauthClientSecret: process.env.NCHL_OAUTH_CLIENT_SECRET,
  oauthUsername: process.env.NCHL_OAUTH_USERNAME,
  oauthPassword: process.env.NCHL_OAUTH_PASSWORD,
});

const payment = await qr.createPayment({ amount: 1250, orderId: "order-123", returnUrl: "https://shop.example/return" });
// Persist payment.providerData with the order; QR creation is not payment confirmation.
console.log(payment.checkout, payment.providerData);

// In your server callback route, load persisted context by merchantBillNo and validate:
// const confirmed = await qr.verifyCallback(callbackBody, { expectedAmount, validationTraceId, billNumber });
// Return qr.signCallbackResponse({ txnDate, status: confirmed.status === "completed" ? "SUCCESS" : "PENDING", message, merchantBillNo, paymentRef });
