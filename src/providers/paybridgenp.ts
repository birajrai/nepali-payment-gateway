import { createHmac, timingSafeEqual } from "node:crypto";
import { GatewayError, type CreatePaymentInput, type Payment, type PaymentProvider, type ProviderOptions } from "../index";
import { assertHttpsUrl, normalizeHttpsBaseUrl } from "../utils/url";

export interface PayBridgeNpOptions extends ProviderOptions {
  apiKey: string;
  baseUrl?: string;
  webhookSecret?: string;
  cancelUrl?: string;
}

export interface PayBridgeNpCreateOptions {
  idempotencyKey?: string;
}

export interface PayBridgeNpWebhookEvent {
  id: string;
  type: string;
  data: Record<string, unknown>;
  [key: string]: unknown;
}

export interface PayBridgeNpWebhookVerifyOptions {
  toleranceSeconds?: number;
  now?: number;
}

interface CheckoutSession {
  id: string;
  checkout_url?: string;
  status?: string;
  paymentId?: string;
  amount?: number;
  currency?: string;
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
}

interface ProviderPayment {
  id: string;
  status: string;
  amount: number;
  currency: string;
  metadata?: Record<string, unknown>;
  provider?: string;
  provider_ref?: string;
  [key: string]: unknown;
}

export class PayBridgeNpProvider implements PaymentProvider<PayBridgeNpCreateOptions> {
  readonly name = "paybridgenp";
  readonly capabilities = ["createPayment", "verifyPayment", "getPayment", "callbacks"] as const;
  private readonly baseUrl: string;
  private readonly fetcher: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly options: PayBridgeNpOptions) {
    if (!options.apiKey.startsWith("sk_test_") && !options.apiKey.startsWith("sk_live_")) {
      throw new TypeError("PayBridgeNP apiKey must be a sk_test_ or sk_live_ secret key");
    }
    this.baseUrl = normalizeHttpsBaseUrl(options.baseUrl ?? "https://api.paybridgenp.com/v1", this.name);
    this.fetcher = (options.fetch ?? globalThis.fetch).bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  async createPayment(input: CreatePaymentInput, options: PayBridgeNpCreateOptions = {}): Promise<Payment> {
    if (!Number.isSafeInteger(input.amount) || input.amount <= 0) {
      throw new GatewayError("PayBridgeNP amount must be a positive integer number of paisa", "INVALID_AMOUNT", this.name);
    }
    const cancelUrl = this.options.cancelUrl ?? input.websiteUrl;
    assertMerchantUrl(input.returnUrl, "returnUrl");
    if (cancelUrl) assertMerchantUrl(cancelUrl, "cancelUrl");
    const idempotencyKey = options.idempotencyKey;
    if (!idempotencyKey || !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(idempotencyKey)) {
      throw new GatewayError("PayBridgeNP requires a unique UUID v4 idempotencyKey per logical checkout; persist it to retry safely", "VALIDATION_ERROR", this.name);
    }
    const data = await this.request<CheckoutSession>("POST", "/checkout", {
      amount: input.amount,
      currency: input.currency ?? "NPR",
      returnUrl: input.returnUrl,
      ...(cancelUrl ? { cancelUrl } : {}),
      metadata: { orderId: input.orderId },
      ...(input.customer ? { customer: input.customer } : {}),
    }, idempotencyKey);
    if (typeof data.id !== "string" || !data.id || typeof data.checkout_url !== "string") {
      throw new GatewayError("PayBridgeNP returned an incomplete checkout response", "INVALID_PROVIDER_RESPONSE", this.name);
    }
    try { assertHttpsUrl(data.checkout_url, this.name, "checkout URL"); }
    catch (cause) { throw new GatewayError("PayBridgeNP returned an insecure checkout URL", "INVALID_PROVIDER_RESPONSE", this.name, { cause }); }
    return {
      provider: this.name,
      merchantReference: input.orderId,
      providerReference: data.id,
      amount: input.amount,
      currency: input.currency ?? "NPR",
      status: "pending",
      checkout: { type: "redirect", url: data.checkout_url },
      providerData: { sessionId: data.id, orderId: input.orderId, amount: input.amount },
      raw: data,
    };
  }

  verifyPayment(sessionId: string, providerData?: Record<string, string | number | boolean | null>): Promise<Payment> {
    return this.getPayment(sessionId, providerData);
  }

  async getPayment(sessionId: string, providerData?: Record<string, string | number | boolean | null>): Promise<Payment> {
    if (!sessionId.trim()) throw new GatewayError("PayBridgeNP session ID is required", "VALIDATION_ERROR", this.name);
    if (!providerData || providerData.sessionId !== sessionId || typeof providerData.orderId !== "string"
      || !isPaisa(providerData.amount)) {
      throw new GatewayError("PayBridgeNP verification requires the session ID, order ID, and amount from Payment.providerData", "MISSING_PROVIDER_DATA", this.name);
    }
    const expected = { sessionId, orderId: providerData.orderId, amount: providerData.amount };
    const session = await this.request<CheckoutSession>("GET", `/sessions/${encodeURIComponent(sessionId)}`);
    if (session.id !== sessionId) throw new GatewayError("PayBridgeNP session does not match the requested ID", "PAYMENT_MISMATCH", this.name);
    if (!session.metadata || session.metadata.orderId !== expected.orderId
      || session.amount !== expected.amount || session.currency !== "NPR") {
      throw new GatewayError("PayBridgeNP session does not match the expected order or amount", "PAYMENT_MISMATCH", this.name);
    }
    const status = normalizeStatus(session.status);
    if (status !== "completed") return this.toPayment(session, expected, status);
    if (typeof session.paymentId !== "string" || !session.paymentId) {
      throw new GatewayError("PayBridgeNP successful session is missing paymentId", "INVALID_PROVIDER_RESPONSE", this.name);
    }
    const payment = await this.request<ProviderPayment>("GET", `/payments/${encodeURIComponent(session.paymentId)}`);
    if (payment.id !== session.paymentId || payment.amount !== expected.amount || payment.currency !== "NPR"
      || !payment.metadata || payment.metadata.orderId !== expected.orderId) {
      throw new GatewayError("PayBridgeNP payment does not match the expected order or amount", "PAYMENT_MISMATCH", this.name);
    }
    return this.toPayment(payment, expected, normalizeStatus(payment.status));
  }

  async verifyWebhook(rawBody: string | Uint8Array, signatureHeader: string | null | undefined, secret = this.options.webhookSecret,
    options: PayBridgeNpWebhookVerifyOptions = {}): Promise<PayBridgeNpWebhookEvent> {
    if (!secret) throw new GatewayError("PayBridgeNP webhook secret is required", "VALIDATION_ERROR", this.name);
    const match = /(?:^|,)\s*t=(\d+)\s*,\s*v1=([\da-f]{64})(?:,|$)/i.exec(signatureHeader ?? "");
    if (!match) throw new GatewayError("PayBridgeNP webhook signature header is invalid", "INVALID_SIGNATURE", this.name);
    const [, timestamp, signature] = match;
    const now = options.now ?? Date.now() / 1000;
    const tolerance = options.toleranceSeconds ?? 300;
    if (!Number.isFinite(now) || !Number.isFinite(tolerance) || tolerance < 0 || Math.abs(now - Number(timestamp)) > tolerance) {
      throw new GatewayError("PayBridgeNP webhook timestamp is outside the allowed tolerance", "INVALID_SIGNATURE", this.name);
    }
    const body = typeof rawBody === "string" ? new TextEncoder().encode(rawBody) : rawBody;
    const expected = createHmac("sha256", secret).update(timestamp).update(".").update(body).digest();
    const received = Buffer.from(signature, "hex");
    if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
      throw new GatewayError("PayBridgeNP webhook signature is invalid", "INVALID_SIGNATURE", this.name);
    }
    let event: unknown;
    try { event = JSON.parse(new TextDecoder().decode(body)); }
    catch (cause) { throw new GatewayError("PayBridgeNP webhook body is invalid JSON", "INVALID_PROVIDER_RESPONSE", this.name, { cause }); }
    if (!isEvent(event)) throw new GatewayError("PayBridgeNP webhook event is malformed", "INVALID_PROVIDER_RESPONSE", this.name);
    return event;
  }

  private toPayment(data: CheckoutSession | ProviderPayment, expected: { sessionId?: string; orderId: string; amount: number }, status: Payment["status"]): Payment {
    return {
      provider: this.name,
      merchantReference: expected.orderId,
      providerReference: "provider_ref" in data && typeof data.provider_ref === "string" ? data.provider_ref : data.id,
      amount: expected.amount,
      currency: "NPR",
      status,
      providerData: { ...(expected.sessionId ? { sessionId: expected.sessionId } : {}), orderId: expected.orderId, amount: expected.amount },
      raw: data,
    };
  }

  private async request<T>(method: "GET" | "POST", path: string, body?: unknown, idempotencyKey?: string): Promise<T> {
    let response: Response;
    try {
      response = await this.fetcher(`${this.baseUrl}${path}`, {
        method,
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.options.apiKey}`,
          ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (cause) { throw new GatewayError("PayBridgeNP API request failed", "NETWORK_ERROR", this.name, { cause }); }
    let data: unknown;
    try { data = await response.json(); }
    catch (cause) { throw new GatewayError("PayBridgeNP returned invalid JSON", "INVALID_PROVIDER_RESPONSE", this.name, { cause }); }
    if (!response.ok) throw new GatewayError(`PayBridgeNP API request failed (${response.status})`, "PROVIDER_API_ERROR", this.name);
    if (typeof data !== "object" || data === null || Array.isArray(data)) throw new GatewayError("PayBridgeNP returned an invalid response", "INVALID_PROVIDER_RESPONSE", this.name);
    return data as T;
  }
}

function isPaisa(value: unknown): value is number { return typeof value === "number" && Number.isSafeInteger(value) && value > 0; }
function isEvent(value: unknown): value is PayBridgeNpWebhookEvent {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    && typeof (value as Record<string, unknown>).id === "string"
    && typeof (value as Record<string, unknown>).type === "string"
    && typeof (value as Record<string, unknown>).data === "object" && (value as Record<string, unknown>).data !== null;
}
function assertMerchantUrl(value: string, field: string): void {
  try { assertHttpsUrl(value, "paybridgenp", field); }
  catch (cause) { throw new GatewayError(`PayBridgeNP ${field} must be a valid HTTPS URL`, "INVALID_URL", "paybridgenp", { cause }); }
}
function normalizeStatus(status: string | undefined): Payment["status"] {
  switch (status) {
    case "success": return "completed";
    case "failed": return "failed";
    case "cancelled": return "cancelled";
    case "expired": return "expired";
    case "refunded": return "refunded";
    case "pending":
    case "processing":
    default: return "pending";
  }
}
