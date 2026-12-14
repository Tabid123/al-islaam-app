// Per-checkout capability: never put the secret in a URL, an order row or logs.
const attemptKey = (reference: string) => 'al-islaam:retry:attempt:' + reference;
const orderKey = (id: string) => 'al-islaam:retry:order:' + id;
const valid = (value: string | null): value is string => !!value && /^[0-9a-f]{64}$/.test(value);
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
export async function prepareOrderRetryToken(reference: string) {
  const key = attemptKey(reference);
  let token = localStorage.getItem(key);
  if (!valid(token)) {
    token = hex(crypto.getRandomValues(new Uint8Array(32)));
    localStorage.setItem(key, token);
  }
  const hash = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))));
  return hash;
}
export function rememberOrderRetryToken(reference: string, orderId?: string) {
  if (!orderId) return;
  const token = localStorage.getItem(attemptKey(reference));
  if (valid(token)) {
    // Persist the order binding before clearing the checkout reference.
    if (!valid(localStorage.getItem(orderKey(orderId)))) localStorage.setItem(orderKey(orderId), token);
  }
}
export function getOrderRetryToken(orderId: string) {
  const token = localStorage.getItem(orderKey(orderId));
  return valid(token) ? token : null;
}
export function forgetOrderRetryAttempt(reference: string) {
  localStorage.removeItem(attemptKey(reference));
}
