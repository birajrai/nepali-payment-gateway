export function normalizeHttpsBaseUrl(value: string, provider: string): string {
  const url = parseHttpsUrl(value, provider, "base URL");
  if (url.search || url.hash) throw new TypeError(`${provider} base URL must not contain a query or fragment`);
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

export function assertHttpsUrl(value: string, provider: string, field: string): void {
  parseHttpsUrl(value, provider, field);
}

function parseHttpsUrl(value: string, provider: string, field: string): URL {
  let url: URL;
  try { url = new URL(value); }
  catch { throw new TypeError(`${provider} ${field} must be a valid HTTPS URL`); }
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new TypeError(`${provider} ${field} must use HTTPS and must not contain embedded credentials`);
  }
  return url;
}
