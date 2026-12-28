import { describe, expect, it } from "vitest";
import { createMemoryStore } from "../../api/_lib/memoryStore";
import { createRoomService } from "../../api/_lib/roomService";
import { handleRoomRequest } from "../../api/_lib/http";
import { redisCredentials } from "../../api/_lib/redisStore";
import type { RoomAction, RoomSnapshot } from "../../src/features/versus/protocol";

const RULES = "1/test/data";
const token = (digit: string): string => digit.repeat(32);
const [ANA, BEN, CAT] = [token("a"), token("b"), token("c")];

function setup() {
  let clock = 1_000_000;
  let seeds = 0;
  const service = createRoomService(createMemoryStore(), { now: () => clock, newSeed: () => `seed-${seeds += 1}` });
  const join = (who: string, name = "だれか", passphrase = "ひみつの駅", rules = RULES) =>
    service.handle({ op: "join", passphrase, token: who, name, rules });
  const joined = async (...args: Parameters<typeof join>): Promise<RoomSnapshot> => {
    const reply = await join(...args);
    if (!reply.ok) throw new Error(reply.error);
    return reply;
  };
  const act = (room: string, who: string, action: RoomAction) => service.handle({ op: "act", room, token: who, action });
  const poll = (room: string, who: string, since = 0) => service.handle({ op: "poll", room, token: who, since });
  const start = async (): Promise<string> => {
    const { room } = await joined(ANA, "あな");
    await joined(BEN, "べん");
    await act(room, ANA, { op: "ready", round: 0, ready: true });
    await act(room, BEN, { op: "ready", round: 0, ready: true });
    return room;
  };
  return { service, join, joined, act, poll, start, advance: (ms: number) => { clock += ms; } };
}

describe("two-player room service", () => {
  it("seats two devices by passphrase, refuses a third and lets a member back in", async () => {
    const { joined, join } = setup();
    expect((await joined(ANA)).seat).toBe(0);
    expect((await joined(BEN)).seat).toBe(1);
    expect(await join(CAT)).toEqual({ ok: false, error: "full" });
    expect((await joined(ANA)).seat).toBe(0);
    expect((await joined(CAT, "別室", "ちがう駅名")).seat).toBe(0);
  });

  it("treats full-width, upper-case and padded passphrases as the same room", async () => {
    const { joined } = setup();
    const first = await joined(ANA, "あな", "Yamanote 30");
    const second = await joined(BEN, "べん", " ＹＡＭＡＮＯＴＥ　３０ ");
    expect(second.room).toBe(first.room);
    expect(second.seat).toBe(1);
  });

  it("gives the last seat to only one of two simultaneous newcomers", async () => {
    const { joined, join } = setup();
    await joined(ANA);
    const replies = await Promise.all([join(BEN), join(CAT)]);
    expect(replies.filter((reply) => reply.ok)).toHaveLength(1);
    expect(replies.filter((reply) => !reply.ok && reply.error === "full")).toHaveLength(1);
  });

  it("starts only when both are ready, and a changed rule clears both marks", async () => {
    const { joined, act } = setup();
    const { room } = await joined(ANA);
    await joined(BEN);
    await act(room, ANA, { op: "ready", round: 0, ready: true });
    const changed = await act(room, BEN, { op: "settings", round: 0, settings: { mode: "race", goal: 10 } });
    expect(changed).toMatchObject({ ok: true, state: { status: "lobby", settings: { mode: "race", goal: 10 }, seats: [{ ready: false }, { ready: false }] } });
    await act(room, ANA, { op: "ready", round: 0, ready: true });
    expect(await act(room, BEN, { op: "ready", round: 0, ready: true }))
      .toMatchObject({ ok: true, state: { status: "playing", round: 1, seed: "seed-4", log: [] } });
  });

  it("stores a repeated decision once and orders both players' decisions", async () => {
    const { start, act } = setup();
    const room = await start();
    const roll = { op: "decide", round: 1, index: 0, d: { k: "roll", item: null } } as const;
    await Promise.all([act(room, ANA, roll), act(room, ANA, roll), act(room, BEN, roll)]);
    const reply = await act(room, ANA, { ...roll, round: 0 });
    expect(reply.ok && reply.state?.log.map((entry) => entry.seat).sort()).toEqual([0, 1]);
  });

  it("sends the state only when it changed since the polled version", async () => {
    const { start, poll } = setup();
    const room = await start();
    const first = await poll(room, ANA);
    if (!first.ok) throw new Error(first.error);
    expect(first.state?.status).toBe("playing");
    expect(await poll(room, ANA, first.version)).not.toHaveProperty("state");
  });

  it("never sends tokens or their hashes, and hides the room from non-members", async () => {
    const { start, poll } = setup();
    const room = await start();
    const text = JSON.stringify(await poll(room, ANA));
    expect(text).not.toContain(ANA);
    expect(text).not.toContain("tokenHashes");
    expect(await poll(room, CAT)).toEqual({ ok: false, error: "not-member" });
    expect(await poll("0".repeat(64), ANA)).toEqual({ ok: false, error: "not-member" });
  });

  it("frees only an absent player's seat, and the next device continues that game", async () => {
    const { start, act, advance, joined, poll } = setup();
    const room = await start();
    await act(room, BEN, { op: "decide", round: 1, index: 0, d: { k: "roll", item: null } });
    expect(await act(room, ANA, { op: "release" })).toEqual({ ok: false, error: "opponent-present" });
    advance(61_000);
    expect(await act(room, ANA, { op: "release" })).toMatchObject({ ok: true });
    expect(await poll(room, BEN)).toEqual({ ok: false, error: "not-member" });
    expect(await joined(CAT, "新しい端末")).toMatchObject({ seat: 1, state: { status: "playing", round: 1, log: [{ seat: 1 }] } });
  });

  it("reports the other player as offline after a silence and online again after a poll", async () => {
    const { start, poll, advance } = setup();
    const room = await start();
    advance(31_000);
    expect(await poll(room, ANA)).toMatchObject({ opponentOnline: false });
    await poll(room, BEN);
    expect(await poll(room, ANA)).toMatchObject({ opponentOnline: true });
  });

  it("starts a rematch in the same room with a new seed, and leaving frees the seat", async () => {
    const { start, act, joined } = setup();
    const room = await start();
    await act(room, ANA, { op: "ready", round: 1, ready: true });
    const again = await act(room, BEN, { op: "ready", round: 1, ready: true });
    expect(again).toMatchObject({ ok: true, state: { status: "playing", round: 2, log: [] } });
    await act(room, BEN, { op: "leave" });
    // Someone new does not inherit the game of a player who quit.
    expect(await joined(CAT)).toMatchObject({ seat: 1, state: { status: "lobby", log: [] } });
  });

  it("returns to the lobby when the deployed rules or data changed", async () => {
    const { start, joined } = setup();
    await start();
    expect(await joined(ANA, "あな", "ひみつの駅", "1/other/data")).toMatchObject({ state: { status: "lobby", rules: "1/other/data" } });
  });
});

describe("room HTTP endpoint", () => {
  const post = (body: string) => new Request("http://localhost/api/room", { method: "POST", body });
  const service = createRoomService(createMemoryStore());

  it.each([
    ["not JSON", "{"],
    ["an unknown operation", JSON.stringify({ op: "drop", token: ANA })],
    ["a short passphrase", JSON.stringify({ op: "join", passphrase: "abc", token: ANA, name: "a", rules: RULES })],
    ["an unlisted goal", JSON.stringify({ op: "act", room: "0".repeat(64), token: ANA, action: { op: "settings", round: 0, settings: { mode: "race", goal: 5 } } })],
    ["an unknown item", JSON.stringify({ op: "act", room: "0".repeat(64), token: ANA, action: { op: "decide", round: 1, index: 0, d: { k: "roll", item: { kind: "bomb", instanceId: "item-1" } } } })],
    ["an oversized body", JSON.stringify({ op: "join", passphrase: "x".repeat(5000), token: ANA, name: "a", rules: RULES })],
  ])("rejects %s", async (_label, body) => {
    const reply = await handleRoomRequest(post(body), service);
    expect(reply.status).toBe(400);
  });

  it("says so when no database is configured", async () => {
    const reply = await handleRoomRequest(post("{}"), null);
    expect(reply.status).toBe(503);
    expect(await reply.json()).toEqual({ ok: false, error: "not-configured" });
  });

  it("accepts both names the database variables may have", () => {
    expect(redisCredentials({ KV_REST_API_URL: "u", KV_REST_API_TOKEN: "t" })).toEqual({ url: "u", token: "t" });
    expect(redisCredentials({ UPSTASH_REDIS_REST_URL: "u", UPSTASH_REDIS_REST_TOKEN: "t" })).toEqual({ url: "u", token: "t" });
    expect(redisCredentials({ KV_REST_API_URL: "u" })).toBeNull();
  });
});
