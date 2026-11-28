import { createHmac, timingSafeEqual } from "node:crypto";
import { GatewayError, type CreatePaymentInput, type Payment, type PaymentProvider, type ProviderOptions } from "../index";
import { assertHttpsUrl, normalizeHttpsBaseUrl } from "../utils/url";

export interface ApinepalOptions extends ProviderOptions {
  apiKey: string;
  /** APINepal's public v2 examples conflict on request units; select the verified format for your account. */
  amountFormat: "npr" | "paisa";
  baseUrl?: string;
  webhookUrl?: string;
  cancelUrl?: string;
}

export interface ApinepalCreateOptions {
  /** Stable key for retries of one logical payment attempt. APINepal remembers keys for 24 hours. */
  idempotencyKey?: string;
}

export interface ApinepalWebhookEvent {
  event: string;
  data: Record<string, unknown>;
  created_at?: string;
}

export interface ApinepalWebhookVerifyOptions {
  toleranceSeconds?: number;
  /** Override current epoch time in seconds for deterministic validation. */
  now?: number;
}

interface ApinepalPaymentResponse {
  id: string;
  identifier?: string;
  status: string;
  currency?: string;
  amount_paisa?: number;
  amount?: number;
  checkout_url?: string;
  [key: string]: unknown;
}

const APINEPAL_MAX_AMOUNT_PAISA = 100_000_000;

export class ApinepalProvider implements PaymentProvider<ApinepalCreateOptions> {
  readonly name = "apinepal";
  readonly capabilities = ["createPayment", "verifyPayment", "getPayment", "callbacks"] as const;
  private readonly baseUrl: string;
  private readonly fetcher: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly options: ApinepalOptions) {
    if (!options.apiKey?.trim()) throw new TypeError("APINepal apiKey is required");
    if (options.amountFormat !== "npr" && options.amountFormat !== "paisa") {
      throw new TypeError('APINepal amountFormat must be explicitly set to "npr" or "paisa"');
    }
    this.baseUrl = normalizeHttpsBaseUrl(options.baseUrl ?? "https://apinepal.com/v2", this.name);
    if (options.webhookUrl) assertHttpsUrl(options.webhookUrl, this.name, "webhook URL");
    if (options.cancelUrl) assertHttpsUrl(options.cancelUrl, this.name, "cancel URL");
    this.fetcher = (options.fetch ?? globalThis.fetch).bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  async createPayment(input: CreatePaymentInput, createOptions: ApinepalCreateOptions = {}): Promise<Payment> {
    if (!Number.isSafeInteger(input.amount) || input.amount < 100 || input.amount > APINEPAL_MAX_AMOUNT_PAISA) {
      throw new GatewayError("APINepal amount must be between 100 and 100000000 paisa (NPR 1 to NPR 1000000)", "INVALID_AMOUNT", this.name);
    }
    if (input.orderId.length > 40) {
      throw new GatewayError("APINepal orderId must be at most 40 characters", "VALIDATION_ERROR", this.name);
    }
    assertSecureUrl(input.returnUrl, "success URL");
    const cancelUrl = this.options.cancelUrl;
    if (cancelUrl) assertSecureUrl(cancelUrl, "cancel URL");
    const idempotencyKey = createOptions.idempotencyKey;
    if (idempotencyKey !== undefined && !idempotencyKey.trim()) {
      throw new GatewayError("APINepal idempotencyKey must be a non-empty string", "VALIDATION_ERROR", this.name);
    }

    const body: Record<string, unknown> = {
      ...(this.options.amountFormat === "npr" ? { amount: input.amount / 100 } : { amount_paisa: input.amount }),
      identifier: input.orderId,
      currency: input.currency ?? "NPR",
      success_url: input.returnUrl,
      ...(cancelUrl ? { cancel_url: cancelUrl } : {}),
      ...(this.options.webhookUrl ? { ipn_url: this.options.webhookUrl } : {}),
      ...(input.customer && (input.customer.name || input.customer.email || input.customer.phone) ? {
        customer: {
          ...(input.customer.name ? { first_name: input.customer.name } : {}),
          ...(input.customer.email ? { email: input.customer.email } : {}),
          ...(input.customer.phone ? { mobile: input.customer.phone } : {}),
        },
      } : {}),
    };
    const response = await this.request("POST", "/payments", body, idempotencyKey);
    const data = unwrapPayment(response, this.name);
    const amount = getAmountPaisa(data);
    if (data.identifier !== input.orderId || amount !== input.amount || (data.currency !== undefined && data.currency !== "NPR")) {
      throw new GatewayError("APINepal checkout does not match the expected order or amount", "PAYMENT_MISMATCH", this.name);
    }
    if (!data.checkout_url) throw new GatewayError("APINepal response is missing checkout_url", "INVALID_PROVIDER_RESPONSE", this.name);
    assertCheckoutUrl(data.checkout_url);
    return toPayment(data, amount);
  }

  verifyPayment(paymentId: string, providerData?: Record<string, string | number | boolean | null>): Promise<Payment> {
    return this.getPayment(paymentId, providerData);
  }

  async getPayment(paymentId: string, providerData?: Record<string, string | number | boolean | null>): Promise<Payment> {
    if (!paymentId.trim()) throw new GatewayError("APINepal payment ID is required", "VALIDATION_ERROR", this.name);
    if (!providerData || typeof providerData.paymentId !== "string" || typeof providerData.orderId !== "string"
      || typeof providerData.amount !== "number" || !Number.isSafeInteger(providerData.amount)
      || providerData.amount < 100 || providerData.amount > APINEPAL_MAX_AMOUNT_PAISA) {
      throw new GatewayError("APINepal verification requires persisted paymentId, orderId, and amount from Payment.providerData", "MISSING_PROVIDER_DATA", this.name);
    }
    if (providerData.paymentId !== paymentId) {
      throw new GatewayError("APINepal payment ID does not match persisted checkout data", "PAYMENT_MISMATCH", this.name);
    }
    const response = await this.request("GET", `/payments/${encodeURIComponent(paymentId)}`);
    const data = unwrapPayment(response, this.name);
    const amount = getAmountPaisa(data);
    if (data.id !== paymentId) throw new GatewayError("APINepal payment ID does not match the requested payment", "PAYMENT_MISMATCH", this.name);
    if ((data.identifier !== undefined && data.identifier !== providerData.orderId)
      || amount !== providerData.amount || (data.currency !== undefined && data.currency !== "NPR")) {
      throw new GatewayError("APINepal payment does not match the expected order or amount", "PAYMENT_MISMATCH", this.name);
    }
    if (data.checkout_url) assertCheckoutUrl(data.checkout_url);
    return toPayment(data, amount, providerData.orderId);
  }

  async verifyWebhook(
    rawBody: string | Uint8Array,
    signatureHeader: string | null | undefined,
    secret: string,
    options: ApinepalWebhookVerifyOptions = {},
  ): Promise<ApinepalWebhookEvent> {
    if (!secret.startsWith("whsec_") || secret.length <= "whsec_".length) {
      throw new GatewayError("APINepal webhook secret must be a non-empty whsec_ secret", "VALIDATION_ERROR", this.name);
    }
    const parts = parseSignatureHeader(signatureHeader ?? "");
    if (!parts.timestamp || !/^\d+$/.test(parts.timestamp) || parts.signatures.length === 0) {
      throw new GatewayError("APINepal webhook signature header is invalid", "INVALID_SIGNATURE", this.name);
    }
    const timestamp = Number(parts.timestamp);
    const now = options.now ?? Date.now() / 1000;
    const tolerance = options.toleranceSeconds ?? 300;
    if (!Number.isFinite(now) || !Number.isFinite(tolerance) || tolerance < 0 || Math.abs(now - timestamp) > tolerance) {
      throw new GatewayError("APINepal webhook timestamp is outside the allowed tolerance", "INVALID_SIGNATURE", this.name);
    }
    const body = typeof rawBody === "string" ? new TextEncoder().encode(rawBody) : rawBody;
    const expected = createHmac("sha256", secret).update(parts.timestamp).update(".").update(body).digest();
    const valid = parts.signatures.some((signature) => {
      if (!/^[\da-f]{64}$/i.test(signature)) return false;
      const received = Buffer.from(signature, "hex");
      return received.length === expected.length && timingSafeEqual(received, expected);
    });
    if (!valid) throw new GatewayError("APINepal webhook signature is invalid", "INVALID_SIGNATURE", this.name);
    let event: unknown;
    try { event = JSON.parse(new TextDecoder().decode(body)); }
    catch (cause) { throw new GatewayError("APINepal webhook body is invalid JSON", "INVALID_PROVIDER_RESPONSE", this.name, { cause }); }
    if (!isWebhookEvent(event)) throw new GatewayError("APINepal webhook event is malformed", "INVALID_PROVIDER_RESPONSE", this.name);
    return event;
  }

  private async request(method: "GET" | "POST", path: string, body?: Record<string, unknown>, idempotencyKey?: string): Promise<unknown> {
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
      throw new GatewayError("APINepal API request failed", "NETWORK_ERROR", this.name, { cause });
    }
    let data: unknown;
    try { data = await response.json(); }
    catch (cause) { throw new GatewayError("APINepal returned invalid JSON", "INVALID_PROVIDER_RESPONSE", this.name, { cause }); }
    if (!response.ok) {
      const code = isRecord(data) && typeof data.code === "string" ? data.code : `HTTP ${response.status}`;
      throw new GatewayError(`APINepal API request failed (${code})`, "PROVIDER_API_ERROR", this.name);
    }
    return data;
  }
}

function unwrapPayment(value: unknown, provider: string): ApinepalPaymentResponse {
  const candidate = isRecord(value) && isRecord(value.data) ? value.data : value;
  if (!isRecord(candidate) || typeof candidate.id !== "string" || !candidate.id
    || typeof candidate.status !== "string" || !candidate.status
    || (candidate.identifier !== undefined && typeof candidate.identifier !== "string")
    || (candidate.checkout_url !== undefined && typeof candidate.checkout_url !== "string")) {
    throw new GatewayError("APINepal returned a malformed payment response", "INVALID_PROVIDER_RESPONSE", provider);
  }
  return candidate as ApinepalPaymentResponse;
}

function getAmountPaisa(payment: ApinepalPaymentResponse): number {
  const fromPaisa = payment.amount_paisa;
  const fromNpr = payment.amount;
  const paisaValid = typeof fromPaisa === "number" && Number.isSafeInteger(fromPaisa) && fromPaisa >= 100 && fromPaisa <= APINEPAL_MAX_AMOUNT_PAISA;
  const nprPaisa = typeof fromNpr === "number" && Number.isFinite(fromNpr) ? fromNpr * 100 : Number.NaN;
  const nprValid = Number.isSafeInteger(nprPaisa) && nprPaisa >= 100 && nprPaisa <= APINEPAL_MAX_AMOUNT_PAISA;
  const hasPaisa = fromPaisa !== undefined;
  const hasNpr = fromNpr !== undefined;
  if ((!hasPaisa && !hasNpr) || (hasPaisa && !paisaValid) || (hasNpr && !nprValid)
    || (paisaValid && nprValid && fromPaisa !== nprPaisa)) {
    throw new GatewayError("APINepal response is missing a valid exact amount in paisa", "INVALID_PROVIDER_RESPONSE", "apinepal");
  }
  return hasPaisa ? fromPaisa! : nprPaisa;
}

function toPayment(data: ApinepalPaymentResponse, amount: number, orderId = data.identifier!): Payment {
  return {
    provider: "apinepal",
    merchantReference: orderId,
    providerReference: data.id,
    amount,
    currency: "NPR",
    status: normalizeStatus(data.status),
    ...(data.checkout_url ? { checkout: { type: "redirect" as const, url: data.checkout_url } } : {}),
    providerData: { paymentId: data.id, orderId, amount },
    raw: data,
  };
}

function normalizeStatus(status: string): Payment["status"] {
  switch (status) {
    case "pending": return "pending";
    case "success": return "completed";
    case "failed": return "failed";
    default: throw new GatewayError(`APINepal returned unknown payment status: ${status}`, "INVALID_PROVIDER_RESPONSE", "apinepal");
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

function isWebhookEvent(value: unknown): value is ApinepalWebhookEvent {
  return isRecord(value) && typeof value.event === "string" && isRecord(value.data);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertSecureUrl(value: string, field: string): void {
  try { assertHttpsUrl(value, "apinepal", field); }
  catch (cause) { throw new GatewayError(`APINepal ${field} must be a valid HTTPS URL without embedded credentials`, "VALIDATION_ERROR", "apinepal", { cause }); }
}

function assertCheckoutUrl(value: string): void {
  try { assertHttpsUrl(value, "apinepal", "checkout URL"); }
  catch (cause) { throw new GatewayError("APINepal returned an insecure checkout URL; HTTPS is required", "INVALID_PROVIDER_RESPONSE", "apinepal", { cause }); }
}
