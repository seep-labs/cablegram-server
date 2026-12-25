import { createHmac } from "node:crypto";
import { isIPv6 } from "node:net";
import type { PGlite } from "@electric-sql/pglite";
import { coreConfig } from "../config.ts";

/**
 * One IPv6 customer usually holds a whole /64, so its addresses count as one; otherwise each request could use a new one.
 * IPv4-mapped addresses count as the IPv4 address. Anything else is returned unchanged.
 */
export function addressGroup(value: string): string {
  const address = value.split("%")[0]!;
  if (!isIPv6(address)) return value;
  // The URL parser writes every spelling of an address the same way, with IPv4 tails in hex.
  const [head = "", tail] = new URL(`http://[${address}]`).hostname.slice(1, -1).split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = tail === undefined ? left : [...left, ...Array<string>(8 - left.length - right.length).fill("0"), ...right];
  if (groups.slice(0, 5).every((g) => g === "0") && groups[5] === "ffff") {
    const [a, b] = [parseInt(groups[6]!, 16), parseInt(groups[7]!, 16)];
    return `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
  }
  return `${groups.slice(0, 4).join(":")}::/64`;
}

/** A rate-limit key that names what is counted without storing the raw identifier or IP address itself. */
export function limitKey(kind: string, value: string): string {
  return `${kind}:${createHmac("sha256", coreConfig.pinPepper).update(`rate:${kind}:${addressGroup(value)}`).digest("hex").slice(0, 32)}`;
}

/**
 * Counts one hit in a fixed window kept in the database, so a restart doesn't reset it. Returns the seconds to wait
 * when the window already holds [limit] hits; the refused hit isn't counted.
 */
export async function hit(db: PGlite, key: string, limit: number, windowSeconds: number): Promise<{ retryAfter: number } | null> {
  const windowMs = windowSeconds * 1000;
  const start = new Date(Math.floor(Date.now() / windowMs) * windowMs);
  const r = await db.query<{ hits: number }>(
    `INSERT INTO auth_rate_limits (key, window_start, hits) VALUES ($1, $2, 1)
     ON CONFLICT (key, window_start) DO UPDATE SET hits = auth_rate_limits.hits + 1
       WHERE auth_rate_limits.hits < $3
     RETURNING hits`,
    [key, start.toISOString(), limit],
  );
  if (r.rows.length > 0) return null;
  return { retryAfter: Math.max(1, Math.ceil((start.getTime() + windowMs - Date.now()) / 1000)) };
}

/** Throws 429 with `retry_after` when any of the limits is reached. */
export async function enforce(db: PGlite, limits: { key: string; limit: number; windowSeconds: number }[], error = "rate_limited") {
  for (const l of limits) {
    const refused = await hit(db, l.key, l.limit, l.windowSeconds);
    if (refused) throw Object.assign(new Error(error), { statusCode: 429, extra: { retry_after: refused.retryAfter } });
  }
}

type RequestLike = { headers: Record<string, string | string[] | undefined>; socket: { remoteAddress?: string } };

/**
 * The caller's address. A reverse proxy reports it in a header, so headers are trusted on connections from loopback,
 * or from any peer when TRUST_PROXY=true (the server is then reachable only through the proxy, as in the Compose example).
 * Otherwise anyone could write the header themselves.
 *
 * CLIENT_IP_HEADER names the one header the proxy always overwrites. Without it, the last X-Forwarded-For entry is used:
 * that is the one the nearest proxy added, while earlier entries, and an X-Real-IP the proxy passes through (Caddy does),
 * can be made up by the caller. X-Real-IP counts only when the proxy sends no X-Forwarded-For at all.
 */
export function clientIp(req: RequestLike): string {
  const remote = req.socket.remoteAddress ?? "unknown";
  const loopback = remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
  if (!loopback && !coreConfig.trustProxy) return remote;
  const last = (name: string) => {
    const value = req.headers[name];
    return (Array.isArray(value) ? value.join(",") : value)?.split(",").at(-1)?.trim() || undefined;
  };
  if (coreConfig.clientIpHeader) return last(coreConfig.clientIpHeader) ?? remote;
  return last("x-forwarded-for") ?? last("x-real-ip") ?? remote;
}
