import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { FastifyInstance } from "fastify";
import {
  addressGroup,
  buildCoreApp,
  claimOwnSession,
  claimPin,
  clientIp,
  coreConfig,
  createCoreTestDb,
  issueSetupCode,
  migrateCore,
  signPhone,
  startPairing,
} from "../../packages/server-core/src/index.ts";

type Phone = { access_token: string; refresh_token: string; household_id: string; user_id: string; device_id: string };
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

async function withApp(run: (app: FastifyInstance, db: PGlite) => Promise<void>) {
  const db = await createCoreTestDb();
  const app = await buildCoreApp(db);
  try {
    await run(app, db);
  } finally {
    await app.close();
    await db.close();
  }
}

/** Signs a phone in with a setup code; every call adds another phone to the same household. */
async function addPhone(app: FastifyInstance, db: PGlite, extra: Record<string, unknown> = {}): Promise<Phone> {
  const { code } = await issueSetupCode(db);
  const res = await app.inject({ method: "POST", url: "/api/auth/setup/claim", payload: { code, ...extra } });
  assert.equal(res.statusCode, 201, res.body);
  return res.json() as Phone;
}

async function pairTv(app: FastifyInstance, phone: Phone) {
  const start = (await app.inject({ method: "POST", url: "/api/auth/device", payload: { deviceName: "TV" } })).json() as {
    session_id: string; pin: string; pairing_token: string;
  };
  const claim = await app.inject({
    method: "POST", url: "/api/auth/device/claim", headers: bearer(phone.access_token), payload: { pin: start.pin },
  });
  assert.equal(claim.statusCode, 200, claim.body);
  const poll = await app.inject({
    method: "GET", url: `/api/auth/device/${start.session_id}`, headers: { authorization: `Pairing ${start.pairing_token}` },
  });
  return poll.json() as { access_token: string; device_id: string };
}

async function startJoin(app: FastifyInstance, name: string) {
  const res = await app.inject({ method: "POST", url: "/api/auth/join-requests", payload: { device_name: name } });
  assert.equal(res.statusCode, 201, res.body);
  return res.json() as { id: string; short_code: string; poll_secret: string };
}

const me = async (app: FastifyInstance, token: string) =>
  (await app.inject({ method: "GET", url: "/api/me", headers: bearer(token) })).statusCode;

test("a waiting TV's PIN is never given to a second TV", async () => {
  const db = await createCoreTestDb();
  try {
    const pins = ["111111", "111111", "111111", "222222"];
    const first = await startPairing(db, "Attacker", null, () => "111111");
    const second = await startPairing(db, "Victim", null, () => pins.shift()!);
    assert.equal(first.pin, "111111");
    assert.equal(second.pin, "222222");
    await assert.rejects(() => startPairing(db, "Third", null, () => "111111"), /pairing_unavailable/);

    // Once it lapses, the PIN can be used again, and names the new TV only.
    await db.query(`UPDATE pairing_sessions SET expires_at = NOW() - INTERVAL '1 second' WHERE id = $1`, [first.id]);
    const reused = await startPairing(db, "Later", null, () => "111111");
    const waiting = await db.query<{ id: string }>(
      `SELECT id FROM pairing_sessions WHERE status = 'pending' AND device_name IN ('Attacker', 'Later')`,
    );
    assert.deepEqual(waiting.rows.map((r) => r.id), [reused.id]);
  } finally {
    await db.close();
  }
});

test("the upgrade closes duplicate waiting PINs and keeps the others", async () => {
  const db = await createCoreTestDb();
  try {
    await db.exec(`DROP INDEX pairing_sessions_pending_pin; DELETE FROM schema_migrations WHERE module = 'core' AND version = 3;`);
    const add = (pin: string) => db.query(
      `INSERT INTO pairing_sessions (id, pin_lookup, pairing_token_hash, status, expires_at)
       VALUES ($1, $2, 'x', 'pending', NOW() + INTERVAL '5 minutes')`, [randomUUID(), pin]);
    for (const pin of ["same", "same", "alone"]) await add(pin);
    await migrateCore(db);
    const left = await db.query<{ pin_lookup: string }>(`SELECT pin_lookup FROM pairing_sessions WHERE status = 'pending'`);
    assert.deepEqual(left.rows, [{ pin_lookup: "alone" }]);
    await assert.rejects(() => add("alone"), /duplicate key/);
  } finally {
    await db.close();
  }
});

test("two phones claiming one PIN at once pair a single TV", async () => {
  await withApp(async (app, db) => {
    const phone = await addPhone(app, db);
    const { pin } = await startPairing(db, "TV");
    const results = await Promise.allSettled([
      claimPin(db, phone.household_id, pin, "A"),
      claimPin(db, phone.household_id, pin, "B"),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
    const tvs = await db.query(`SELECT id FROM devices WHERE kind = 'tv'`);
    assert.equal(tvs.rows.length, 1);
  });
});

test("a TV can be claimed inside a sign-in's own transaction, and goes with it when that fails", async () => {
  await withApp(async (app, db) => {
    const phone = await addPhone(app, db);
    const tvs = async () => (await db.query(`SELECT id FROM devices WHERE kind = 'tv'`)).rows.length;
    const { id } = await startPairing(db, "TV");
    await assert.rejects(db.transaction(async (tx) => {
      await claimOwnSession(tx, phone.household_id, id, "TV");
      throw new Error("sign-in failed");
    }), /sign-in failed/);
    assert.equal(await tvs(), 0);
    await db.transaction((tx) => claimOwnSession(tx, phone.household_id, id, "TV"));
    assert.equal(await tvs(), 1);
  });
});

test("pairing requests are limited per address, and a forged header does not get around it", async () => {
  await withApp(async (app) => {
    const start = (forged: string, proxy = "203.0.113.7") => app.inject({
      method: "POST", url: "/api/auth/device", payload: {},
      headers: { "x-real-ip": forged, "x-forwarded-for": `${forged}, ${proxy}` },
    });
    for (let i = 0; i < 120; i += 1) assert.equal((await start(`10.0.0.${i}`)).statusCode, 201);
    const refused = await start("10.0.1.1");
    assert.equal(refused.statusCode, 429);
    assert.equal(refused.json().error, "rate_limited");
    assert.ok(refused.json().retry_after > 0);
    assert.equal((await start("10.0.1.1", "203.0.113.8")).statusCode, 201);
  });
});

test("pairing one's own TV does not reset the wrong-PIN limit", async () => {
  await withApp(async (app, db) => {
    const phone = await addPhone(app, db);
    // No TV is waiting with this PIN: a waiting one takes any other.
    const guess = () => app.inject({
      method: "POST", url: "/api/auth/device/claim", headers: bearer(phone.access_token), payload: { pin: "000000" },
    });
    for (let i = 0; i < 7; i += 1) assert.equal((await guess()).statusCode, 400);
    const own = await startPairing(db, "Own TV", null, () => "123456");
    await claimPin(db, phone.household_id, own.pin, "Own TV");
    assert.equal((await guess()).statusCode, 400);
    assert.equal((await guess()).statusCode, 429);
  });
});

test("the caller's address comes from the proxy, not from the caller", () => {
  const from = (headers: Record<string, string>, remoteAddress = "127.0.0.1") => clientIp({ headers, socket: { remoteAddress } });
  assert.equal(from({ "x-real-ip": "1.1.1.1", "x-forwarded-for": "2.2.2.2, 3.3.3.3" }), "3.3.3.3");
  assert.equal(from({ "x-real-ip": "1.1.1.1" }), "1.1.1.1");
  assert.equal(from({}), "127.0.0.1");
  assert.equal(from({ "x-forwarded-for": "3.3.3.3" }, "198.51.100.1"), "198.51.100.1");
  coreConfig.clientIpHeader = "cf-connecting-ip";
  try {
    assert.equal(from({ "cf-connecting-ip": "4.4.4.4", "x-forwarded-for": "3.3.3.3" }), "4.4.4.4");
    assert.equal(from({ "x-forwarded-for": "3.3.3.3", "x-real-ip": "1.1.1.1" }), "127.0.0.1");
  } finally {
    coreConfig.clientIpHeader = undefined;
  }
});

test("IPv6 addresses of one customer share a limit", () => {
  assert.equal(addressGroup("2001:db8:1:2::1"), addressGroup("2001:0DB8:1:2:ffff:1:2:3"));
  assert.notEqual(addressGroup("2001:db8:1:2::1"), addressGroup("2001:db8:1:3::1"));
  assert.equal(addressGroup("::ffff:192.0.2.1"), "192.0.2.1");
  assert.equal(addressGroup("192.0.2.1"), "192.0.2.1");
  assert.equal(addressGroup("::1"), "0:0:0:0::/64");
  assert.equal(addressGroup("someone@example.com"), "someone@example.com");
});

test("removing a TV or phone answers 204 and ends its access at once", async () => {
  await withApp(async (app, db) => {
    const owner = await addPhone(app, db);
    const lost = await addPhone(app, db);
    const tv = await pairTv(app, owner);
    // These calls also fill the cached check, which must not keep a removed device alive.
    for (const token of [tv.access_token, lost.access_token]) assert.equal(await me(app, token), 200);
    const join = await startJoin(app, "Thief's second phone");

    for (const id of [tv.device_id, lost.device_id]) {
      const res = await app.inject({ method: "DELETE", url: `/api/devices/${id}`, headers: bearer(owner.access_token) });
      assert.equal(res.statusCode, 204, res.body);
    }
    for (const token of [tv.access_token, lost.access_token]) assert.equal(await me(app, token), 401);
    const refresh = await app.inject({ method: "POST", url: "/api/auth/refresh", payload: { refresh_token: lost.refresh_token } });
    assert.equal(refresh.statusCode, 401);
    const approve = await app.inject({
      method: "POST", url: `/api/auth/join-requests/${join.id}/approve`, headers: bearer(lost.access_token),
      payload: { short_code: join.short_code },
    });
    assert.equal(approve.statusCode, 401);
    assert.equal(await me(app, owner.access_token), 200);
  });
});

test("signing out answers 204 and ends the access token; a refreshed token stays tied to its phone", async () => {
  await withApp(async (app, db) => {
    const owner = await addPhone(app, db);
    const phone = await addPhone(app, db);
    const refreshed = (await app.inject({
      method: "POST", url: "/api/auth/refresh", payload: { refresh_token: phone.refresh_token },
    })).json() as Phone;
    assert.equal(await me(app, refreshed.access_token), 200);
    const out = await app.inject({ method: "POST", url: "/api/auth/logout", payload: { refresh_token: refreshed.refresh_token } });
    assert.equal(out.statusCode, 204, out.body);
    assert.equal(await me(app, refreshed.access_token), 401);
    assert.equal(await me(app, owner.access_token), 200);
    // Tokens issued before the upgrade name no device and run out by themselves.
    assert.equal(await me(app, await signPhone(owner.user_id, owner.household_id)), 200);
  });
});

test("where last activity is recorded, removing the last device still resets it", async () => {
  await withApp(async (app, db) => {
    const phone = await addPhone(app, db);
    await db.exec(`ALTER TABLE households ADD COLUMN last_active_at TIMESTAMPTZ DEFAULT NOW();
                   ALTER TABLE users ADD COLUMN last_active_at TIMESTAMPTZ DEFAULT NOW();`);
    const res = await app.inject({ method: "DELETE", url: `/api/devices/${phone.device_id}`, headers: bearer(phone.access_token) });
    assert.equal(res.statusCode, 204, res.body);
    const r = await db.query(`SELECT h.last_active_at AS h, u.last_active_at AS u FROM households h JOIN users u ON u.household_id = h.id`);
    assert.deepEqual(r.rows, [{ h: null, u: null }]);
  });
});

test("registering a phone again does not sign it out", async () => {
  await withApp(async (app, db) => {
    const phone = await addPhone(app, db, { hardware_id: "same-phone" });
    const res = await app.inject({
      method: "POST", url: "/api/devices/phone", headers: bearer(phone.access_token), payload: { hardware_id: "same-phone" },
    });
    assert.equal(res.statusCode, 201, res.body);
    assert.equal(await me(app, phone.access_token), 200);
  });
});

test("the approving phone sees the new phone's code, and needs it when several phones are waiting", async () => {
  await withApp(async (app, db) => {
    const owner = await addPhone(app, db);
    const headers = bearer(owner.access_token);
    const approve = (id: string, payload: Record<string, unknown> = {}) =>
      app.inject({ method: "POST", url: `/api/auth/join-requests/${id}/approve`, headers, payload });

    const mine = await startJoin(app, "My phone");
    const stranger = await startJoin(app, "My phone");
    const pending = (await app.inject({ method: "GET", url: "/api/auth/join-requests/pending", headers })).json() as {
      requests: { id: string; short_code: string }[];
    };
    assert.equal(pending.requests.find((r) => r.id === mine.id)?.short_code, mine.short_code);

    const blind = await approve(stranger.id);
    assert.equal(blind.statusCode, 409);
    assert.equal(blind.json().error, "short_code_required");
    assert.equal((await approve(mine.id, { short_code: mine.short_code })).statusCode, 200);

    // Released phone apps send no code: that still works for the only phone waiting.
    assert.equal((await approve(stranger.id)).statusCode, 200);

    const strict = await startJoin(app, "Tablet");
    coreConfig.requireJoinCode = true;
    try {
      assert.equal((await approve(strict.id)).json().error, "short_code_required");
      assert.equal((await approve(strict.id, { short_code: strict.short_code })).statusCode, 200);
    } finally {
      coreConfig.requireJoinCode = false;
    }
    const kept = await db.query(`SELECT 1 FROM phone_join_requests WHERE short_code IS NOT NULL`);
    assert.equal(kept.rows.length, 0);
  });
});
