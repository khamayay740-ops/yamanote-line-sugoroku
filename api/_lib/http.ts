import type { RoomError, RoomResponse } from "../../src/features/versus/protocol.js";
import type { RoomService } from "./roomService.js";

const MAX_BODY_BYTES = 4_096;

const STATUS_BY_ERROR: Readonly<Record<RoomError, number>> = {
  "bad-request": 400,
  "not-member": 404,
  full: 409,
  "opponent-present": 409,
  busy: 503,
  "not-configured": 503,
};

function reply(body: RoomResponse): Response {
  return Response.json(body, {
    status: body.ok ? 200 : STATUS_BY_ERROR[body.error],
    headers: { "Cache-Control": "no-store" },
  });
}

/** The whole HTTP surface, shared by the Vercel function and the local dev server. */
export async function handleRoomRequest(request: Request, service: RoomService | null): Promise<Response> {
  if (!service) return reply({ ok: false, error: "not-configured" });
  let body: unknown;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) return reply({ ok: false, error: "bad-request" });
    body = JSON.parse(text);
  } catch {
    return reply({ ok: false, error: "bad-request" });
  }
  try {
    return reply(await service.handle(body));
  } catch (error) {
    // Details stay in the server log.
    console.error("Room request failed:", error instanceof Error ? error.message : error);
    return reply({ ok: false, error: "busy" });
  }
}
