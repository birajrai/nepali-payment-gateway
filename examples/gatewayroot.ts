import { createGateway, GatewayRootProvider } from "nepali-payment-gateway";

const gateway = createGateway([
  new GatewayRootProvider({ apiKey: process.env.GATEWAYROOT_SECRET_KEY! }),
]);

const payment = await gateway.createPayment("gatewayroot", {
  amount: 25_000, // paisa (NPR 250)
  orderId: "order-123",
  returnUrl: "https://shop.example/payment/return",
}, {
  customerRef: "customer-123",
  idempotencyKey: "order-123-attempt-1",
});

// Persist providerData and redirect to payment.checkout.url.
// Verify from the server and compare against your own order before fulfillment.
const checked = await gateway.verifyPayment("gatewayroot", payment.providerReference!, payment.providerData);
if (checked.status !== "completed") throw new Error("Payment is not verified");

async function handleWebhook(rawBody: Uint8Array, headers: { timestamp: string; signature: string; eventId: string }) {
  return gateway.getProvider("gatewayroot").verifyWebhook(rawBody, headers, process.env.GATEWAYROOT_WEBHOOK_SECRET!);
}

async function verifyFonepayClaim(paymentId: string, rrn: string, storedProviderData: NonNullable<typeof payment.providerData>) {
  return gateway.getProvider("gatewayroot").claimPayment(paymentId, {
    rrn,
    amount: payment.amount,
    idempotencyKey: `${paymentId}-claim-1`,
    providerData: storedProviderData,
  });
}

void handleWebhook;
void verifyFonepayClaim;
