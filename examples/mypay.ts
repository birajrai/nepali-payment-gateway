import { createGateway, MypayProvider } from "nepali-payment-gateway";

const gateway = createGateway([
  new MypayProvider({
    apiKey: process.env.MYPAY_API_KEY!,
    // The published guide lists conflicting sandbox hosts. Confirm this with MyPay onboarding.
    baseUrl: process.env.MYPAY_API_BASE_URL,
  }),
]);

const payment = await gateway.createPayment("mypay", {
  amount: 5_000, // paisa (NPR 50)
  orderId: "order-123",
  returnUrl: "https://shop.example/payment/return",
});

// Persist providerData with the local order, then redirect to payment.checkout.url.
// On return, ignore browser status fields and verify through MyPay's status API.
async function confirmPayment(providerData: NonNullable<typeof payment.providerData>) {
  const result = await gateway.verifyPayment("mypay", "order-123", providerData);
  if (result.status !== "completed") throw new Error("MyPay payment is not confirmed");
  return result;
}

void confirmPayment;
