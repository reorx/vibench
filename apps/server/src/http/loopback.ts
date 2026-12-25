import type { IncomingMessage } from 'node:http';

/**
 * Estimate whether the dispatcher is on this Mac from the peer address, Host and forwarding headers.
 * Pairing and the gateway use this to choose an address or device. Headers cannot establish identity.
 */
export function fromThisMachine(request: IncomingMessage): boolean {
  const forwarded = String(request.headers['x-forwarded-for'] ?? '').split(',').map((address) => address.trim()).filter(Boolean);
  return isLoopbackAddress(request.socket.remoteAddress) && isLoopbackName(request.headers.host) && forwarded.every(isLoopbackAddress);
}

/** Of the env Hono gives a handler. What comes through a tunnel has no node request: it is from somewhere else. */
export function isLocalRequest(env: unknown): boolean {
  const incoming = (env as { incoming?: IncomingMessage } | undefined)?.incoming;
  return !!incoming && fromThisMachine(incoming);
}

function isLoopbackAddress(address: string | undefined): boolean {
  const ip = address?.replace(/^::ffff:/i, '');
  return ip === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(ip ?? '');
}

/** Whether a Host header names this machine, whatever the port. */
function isLoopbackName(host: string | undefined): boolean {
  const name = host === undefined ? undefined : URL.parse(`http://${host}`)?.hostname;
  if (name === undefined) return false;
  return name === 'localhost' || name.endsWith('.localhost') || name === '[::1]' || isLoopbackAddress(name);
}
