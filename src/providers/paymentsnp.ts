import { createHmac, timingSafeEqual } from "node:crypto";
import { GatewayError, type CreatePaymentInput, type Payment, type PaymentProvider, type ProviderOptions } from "../index";
import { assertHttpsUrl as assertSecureUrl, normalizeHttpsBaseUrl } from "../utils/url";

export interface PaymentsnpOptions extends ProviderOptions {
  apiKey: string;
  baseUrl?: string;
  cancelUrl?: string;
}

export interface PaymentsnpWebhookEvent {
  id: string;
  type: string;
  api_version?: string;
  environment?: string;
  created_at?: string;
  data: Record<string, unknown>;
}

export interface PaymentsnpWebhookVerifyOptions {
  toleranceSeconds?: number;
  /** Override the current time in epoch seconds, useful for deterministic callers. */
  now?: number;
}

interface CheckoutSession {
  id: string;
  order_id: string;
  status: string;
  amount_minor: number;
  currency: string;
  checkout_url?: string;
  provider?: string;
  provider_transaction_id?: string;
  [key: string]: unknown;
}

export class PaymentsnpProvider implements PaymentProvider {
  readonly name = "paymentsnp";
  readonly capabilities = ["createPayment", "verifyPayment", "getPayment", "callbacks"] as const;
  private readonly fetcher: typeof fetch;
  private readonly timeoutMs: number;
  private readonly baseUrl: string;

  constructor(private readonly options: PaymentsnpOptions) {
    if (!/^np_(test|live)_.+/.test(options.apiKey)) throw new TypeError("Paymentsnp apiKey must be a test or live API key");
    this.baseUrl = normalizeHttpsBaseUrl(options.baseUrl ?? "https://api.paymentnp.com/v1", this.name);
    this.fetcher = (options.fetch ?? globalThis.fetch).bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  async createPayment(input: CreatePaymentInput): Promise<Payment> {
    const cancelUrl = this.options.cancelUrl ?? input.websiteUrl ?? input.returnUrl;
    assertHttpsUrl(input.returnUrl, "returnUrl");
    assertHttpsUrl(cancelUrl, "cancelUrl");
    const session = await this.request<CheckoutSession>("POST", "/checkout/sessions", {
      order_id: input.orderId,
      amount_minor: input.amount,
      currency: input.currency ?? "NPR",
      success_url: input.returnUrl,
      cancel_url: cancelUrl,
    }, input.orderId);
    validateSession(session);
    if (session.order_id !== input.orderId || session.amount_minor !== input.amount || session.currency !== (input.currency ?? "NPR")) {
      throw new GatewayError("Paymentsnp checkout does not match the requested order or amount", "PAYMENT_MISMATCH", this.name);
    }
    if (!session.checkout_url) throw new GatewayError("Paymentsnp response is missing checkout_url", "INVALID_PROVIDER_RESPONSE", this.name);
    assertHttpsUrl(session.checkout_url, "checkout_url");
    return toPayment(session, { orderId: input.orderId, amount: input.amount });
  }

  async verifyPayment(reference: string, providerData?: Record<string, string | number | boolean | null>): Promise<Payment> {
    if (!providerData || typeof providerData.sessionId !== "string" || typeof providerData.orderId !== "string"
      || !providerData.orderId || typeof providerData.amount !== "number"
      || !Number.isSafeInteger(providerData.amount) || providerData.amount <= 0) {
      throw new GatewayError("Paymentsnp verification requires the persisted session ID, order ID, and amount from Payment.providerData", "MISSING_PROVIDER_DATA", this.name);
    }
    if (providerData.sessionId !== reference) {
      throw new GatewayError("Paymentsnp persisted session ID does not match the requested session", "PAYMENT_MISMATCH", this.name);
    }
    return this.getPayment(reference, providerData);
  }

  async getPayment(sessionId: string, providerData?: Record<string, string | number | boolean | null>): Promise<Payment> {
    if (!sessionId.trim()) throw new GatewayError("Paymentsnp session ID is required", "VALIDATION_ERROR", this.name);
    const session = await this.request<CheckoutSession>("GET", `/checkout/sessions/${encodeURIComponent(sessionId)}`);
    validateSession(session);
    if (session.id !== sessionId) throw new GatewayError("Paymentsnp session ID does not match the requested session", "PAYMENT_MISMATCH", this.name);
    const expectedOrderId = providerData?.orderId;
    const expectedAmount = providerData?.amount;
    if ((typeof expectedOrderId === "string" && expectedOrderId !== session.order_id)
      || (typeof expectedAmount === "number" && expectedAmount !== session.amount_minor)) {
      throw new GatewayError("Paymentsnp session does not match the expected order or amount", "PAYMENT_MISMATCH", this.name);
    }
    return toPayment(session, { orderId: session.order_id, amount: session.amount_minor });
  }

  async verifyWebhook(
    rawBody: string | Uint8Array,
    signatureHeader: string | null | undefined,
    secret: string,
    options: PaymentsnpWebhookVerifyOptions = {},
  ): Promise<PaymentsnpWebhookEvent> {
    if (!secret.startsWith("whsec_") || secret.length <= "whsec_".length) {
      throw new GatewayError("Paymentsnp webhook secret must be a non-empty whsec_ secret", "VALIDATION_ERROR", this.name);
    }
    const parts = parseSignatureHeader(signatureHeader ?? "");
    if (!parts.timestamp || !/^\d+$/.test(parts.timestamp) || parts.signatures.length === 0) {
      throw new GatewayError("Paymentsnp webhook signature header is invalid", "INVALID_SIGNATURE", this.name);
    }
    const timestamp = Number(parts.timestamp);
    const now = options.now ?? Date.now() / 1000;
    const tolerance = options.toleranceSeconds ?? 300;
    if (!Number.isFinite(now) || !Number.isFinite(tolerance) || tolerance < 0 || Math.abs(now - timestamp) > tolerance) {
      throw new GatewayError("Paymentsnp webhook timestamp is outside the allowed tolerance", "INVALID_SIGNATURE", this.name);
    }
    const body = typeof rawBody === "string" ? new TextEncoder().encode(rawBody) : rawBody;
    const expected = createHmac("sha256", secret).update(parts.timestamp).update(".").update(body).digest();
    const valid = parts.signatures.some((signature) => {
      if (!/^[\da-f]{64}$/i.test(signature)) return false;
      const received = Buffer.from(signature, "hex");
      return received.length === expected.length && timingSafeEqual(received, expected);
    });
    if (!valid) throw new GatewayError("Paymentsnp webhook signature is invalid", "INVALID_SIGNATURE", this.name);
    let event: unknown;
    try { event = JSON.parse(new TextDecoder().decode(body)); }
    catch (cause) { throw new GatewayError("Paymentsnp webhook body is invalid JSON", "INVALID_PROVIDER_RESPONSE", this.name, { cause }); }
    if (!isWebhookEvent(event)) throw new GatewayError("Paymentsnp webhook event is malformed", "INVALID_PROVIDER_RESPONSE", this.name);
    return event;
  }

  private async request<T>(method: "GET" | "POST", path: string, body?: Record<string, unknown>, idempotencyKey?: string): Promise<T> {
    const headers: Record<string, string> = { Accept: "application/json", Authorization: `Bearer ${this.options.apiKey}` };
    if (body) headers["Content-Type"] = "application/json";
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    let response: Response;
    try {
      response = await this.fetcher(`${this.baseUrl}${path}`, {
        method,
        headers,
        ...(body ? { body: JSON.stringify(body) } : {}),
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (cause) {
      throw new GatewayError("Paymentsnp API request failed", "NETWORK_ERROR", this.name, { cause });
    }
    let data: unknown;
    try { data = await response.json(); }
    catch (cause) { throw new GatewayError("Paymentsnp returned invalid JSON", "INVALID_PROVIDER_RESPONSE", this.name, { cause }); }
    if (!response.ok) {
      const detail = isRecord(data) && isRecord(data.error) && typeof data.error.message === "string" ? data.error.message : `HTTP ${response.status}`;
      throw new GatewayError(`Paymentsnp request failed: ${detail}`, "PROVIDER_API_ERROR", this.name);
    }
    return data as T;
  }
}

function validateSession(value: unknown): asserts value is CheckoutSession {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.order_id !== "string"
    || typeof value.status !== "string" || typeof value.amount_minor !== "number" || !Number.isSafeInteger(value.amount_minor)
    || value.amount_minor <= 0 || value.currency !== "NPR") {
    throw new GatewayError("Paymentsnp returned a malformed checkout session", "INVALID_PROVIDER_RESPONSE", "paymentsnp");
  }
}

function toPayment(session: CheckoutSession, expected: { orderId: string; amount: number }): Payment {
  const status = normalizeStatus(session.status);
  return {
    provider: "paymentsnp",
    merchantReference: expected.orderId,
    providerReference: session.provider_transaction_id ?? session.id,
    amount: session.amount_minor,
    currency: "NPR",
    status,
    ...(session.checkout_url ? { checkout: { type: "redirect" as const, url: session.checkout_url } } : {}),
    providerData: { sessionId: session.id, orderId: session.order_id, amount: session.amount_minor },
    raw: session,
  };
}

function normalizeStatus(status: string): Payment["status"] {
  switch (status) {
    case "open": return "created";
    case "processing":
    case "manually_confirmed": return "pending";
    case "paid": return "completed";
    case "expired": return "expired";
    case "cancelled": return "cancelled";
    default: throw new GatewayError(`Paymentsnp returned unknown session status: ${status}`, "INVALID_PROVIDER_RESPONSE", "paymentsnp");
  }
}

function parseSignatureHeader(header: string): { timestamp: string; signatures: string[] } {
  let timestamp = "";
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (key === "t") timestamp = value;
    if (key === "v1") signatures.push(value);
  }
  return { timestamp, signatures };
}

function isWebhookEvent(value: unknown): value is PaymentsnpWebhookEvent {
  return isRecord(value) && typeof value.id === "string" && typeof value.type === "string" && isRecord(value.data);
}

function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }

function assertHttpsUrl(value: string, field: string): void {
  try { assertSecureUrl(value, "paymentsnp", field); }
  catch (cause) { throw new GatewayError(`Paymentsnp ${field} must be a valid HTTPS URL without embedded credentials`, "VALIDATION_ERROR", "paymentsnp", { cause }); }
}
