import type { IncomingMessage, ServerResponse } from "node:http";
import type { Connect, Plugin } from "vite";
import { handleRoomRequest } from "../api/_lib/http.ts";
import { createMemoryStore } from "../api/_lib/memoryStore.ts";
import { createRedisStore, redisCredentials } from "../api/_lib/redisStore.ts";
import { createRoomService } from "../api/_lib/roomService.ts";

const ROOM_PATH = "/api/room";

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Serves the room API in `vite dev` and `vite preview`, where Vercel's
 * functions do not run. Rooms live in memory unless Redis is configured.
 */
export function roomApi(): Plugin {
  const mount = (middlewares: Connect.Server): void => {
    const credentials = redisCredentials(process.env);
    const service = createRoomService(credentials ? createRedisStore(credentials) : createMemoryStore(),
      // Tests need matches of a known length; the deployed function has no such switch.
      process.env.ROOM_TEST_SEED ? { newSeed: () => process.env.ROOM_TEST_SEED! } : {});
    middlewares.use(ROOM_PATH, (request: IncomingMessage, response: ServerResponse) => {
      void (async () => {
        if (request.method !== "POST") {
          response.writeHead(405).end();
          return;
        }
        const reply = await handleRoomRequest(
          new Request(`http://localhost${ROOM_PATH}`, { method: "POST", body: await readBody(request) }), service);
        response.writeHead(reply.status, Object.fromEntries(reply.headers));
        response.end(await reply.text());
      })().catch(() => response.writeHead(500).end());
    });
  };
  return {
    name: "room-api",
    configureServer(server) { mount(server.middlewares); },
    configurePreviewServer(server) { mount(server.middlewares); },
  };
}
