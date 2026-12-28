import type { RoomStore, StoredRoom } from "./store.js";

/** For `npm run dev`, `npm run preview` and tests; rooms vanish with the process. */
export function createMemoryStore(): RoomStore {
  const rooms = new Map<string, StoredRoom>();
  return {
    async read(id, knownVersion) {
      const room = rooms.get(id);
      if (!room) return null;
      return room.version === knownVersion ? { ...room, state: null } : room;
    },
    async write(id, expected, next) {
      const current = rooms.get(id);
      if ((current?.version ?? 0) !== expected) return false;
      rooms.set(id, { ...next, lastSeen: current?.lastSeen ?? [0, 0] });
      return true;
    },
    async touch(id, seat, now) {
      const room = rooms.get(id);
      if (!room) return;
      rooms.set(id, { ...room, lastSeen: seat === 0 ? [now, room.lastSeen[1]] : [room.lastSeen[0], now] });
    },
  };
}
