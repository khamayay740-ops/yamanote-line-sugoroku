// Vercel function behind /api/room. Setup: docs/manual/multiplayer/deploy.md
import { handleRoomRequest } from "./_lib/http.js";
import { createRedisStore, redisCredentials } from "./_lib/redisStore.js";
import { createRoomService } from "./_lib/roomService.js";

const credentials = redisCredentials(process.env);
const service = credentials ? createRoomService(createRedisStore(credentials)) : null;

export function POST(request: Request): Promise<Response> {
  return handleRoomRequest(request, service);
}
