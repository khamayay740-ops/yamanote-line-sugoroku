// Upstash Redis over its REST API: one HTTPS POST per command, no client library.
import type { RoomState } from "../../src/features/versus/protocol.js";
import { ROOM_TTL_SECONDS, type RoomStore } from "./store.js";

export interface RedisCredentials {
  readonly url: string;
  readonly token: string;
}

const REQUEST_TIMEOUT_MS = 8_000;

/** KEYS: room. ARGV: known version. Sends the state only when it changed. */
const READ_SCRIPT = `
local r = redis.call('HMGET', KEYS[1], 'v', 't0', 't1', 's0', 's1')
if not r[1] then return false end
local state = ''
if r[1] ~= ARGV[1] then state = redis.call('HGET', KEYS[1], 'd') end
return {r[1], r[2] or '', r[3] or '', r[4] or '0', r[5] or '0', state}`;

/** ARGV: expected version, next version, state, token hashes, TTL. */
const WRITE_SCRIPT = `
if (redis.call('HGET', KEYS[1], 'v') or '0') ~= ARGV[1] then return 0 end
redis.call('HSET', KEYS[1], 'v', ARGV[2], 'd', ARGV[3], 't0', ARGV[4], 't1', ARGV[5])
redis.call('EXPIRE', KEYS[1], ARGV[6])
return 1`;

/** ARGV: seat field, time, TTL. Never recreates an expired room. */
const TOUCH_SCRIPT = `
if redis.call('EXISTS', KEYS[1]) == 0 then return 0 end
redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
redis.call('EXPIRE', KEYS[1], ARGV[3])
return 1`;

/** Either name set: the Vercel integration writes KV_*, Upstash's own console suggests UPSTASH_*. */
export function redisCredentials(env: Readonly<Record<string, string | undefined>>): RedisCredentials | null {
  const url = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL;
  const token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url, token } : null;
}

export function createRedisStore({ url, token }: RedisCredentials): RoomStore {
  const evaluate = async (script: string, id: string, args: readonly string[]): Promise<unknown> => {
    const response = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(["EVAL", script, "1", `versus:v1:${id}`, ...args]),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const body = await response.json() as { result?: unknown; error?: string };
    if (!response.ok || body.error !== undefined) throw new Error(`Redis command failed (${response.status}): ${body.error ?? "unknown"}`);
    return body.result;
  };
  return {
    async read(id, knownVersion = 0) {
      const result = await evaluate(READ_SCRIPT, id, [String(knownVersion)]);
      if (!Array.isArray(result)) return null;
      const [version, first, second, seen0, seen1, state] = result.map(String) as [string, string, string, string, string, string];
      return {
        version: Number(version),
        state: state === "" ? null : JSON.parse(state) as RoomState,
        tokenHashes: [first, second],
        lastSeen: [Number(seen0), Number(seen1)],
      };
    },
    async write(id, expected, { version, state, tokenHashes }) {
      const args = [String(expected), String(version), JSON.stringify(state), ...tokenHashes, String(ROOM_TTL_SECONDS)];
      return Number(await evaluate(WRITE_SCRIPT, id, args)) === 1;
    },
    async touch(id, seat, now) {
      await evaluate(TOUCH_SCRIPT, id, [`s${seat}`, String(now), String(ROOM_TTL_SECONDS)]);
    },
  };
}
