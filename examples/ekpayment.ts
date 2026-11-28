import { createGateway, EkPaymentProvider } from "nepali-payment-gateway";

const gateway = createGateway([
  new EkPaymentProvider({ apiKey: process.env.EKPAY_SECRET_KEY! }),
]);

const payment = await gateway.createPayment("ekpayment", {
  amount: 25_000, // paisa (NPR 250)
  orderId: "order-123",
  returnUrl: "https://shop.example/orders/123/thanks",
  customer: { name: "Sita Sharma", email: "sita@example.com", phone: "+9779812345678" },
}, {
  idempotencyKey: "order-123-attempt-1",
  allowedProviders: ["esewa", "khalti", "fonepay", "nepalpay"],
});

// Persist providerData and redirect to checkout.url.
// Verify on your server; a return URL is not proof that the order was paid.
async function confirmCheckout(sessionId: string, storedProviderData: NonNullable<typeof payment.providerData>) {
  const confirmed = await gateway.verifyPayment("ekpayment", sessionId, storedProviderData);
  if (confirmed.status !== "completed") throw new Error("EK Payment has not confirmed this order");
  return confirmed;
}

async function verifyWebhook(rawBody: Uint8Array, headers: Record<string, string>) {
  return gateway.getProvider("ekpayment").verifyWebhook(rawBody, headers, process.env.EKPAY_WEBHOOK_SECRET!);
}

void confirmCheckout;
void verifyWebhook;
