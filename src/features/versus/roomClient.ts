import type { RoomError, RoomRequest, RoomResponse } from "./protocol";

const ROOM_URL = "/api/room";
const REQUEST_TIMEOUT_MS = 12_000;

export type RoomReply = RoomResponse | { readonly ok: false; readonly error: "offline" };
export type RoomFailure = RoomError | "offline";
export type SendRoomRequest = (request: RoomRequest) => Promise<RoomReply>;

export const sendRoomRequest: SendRoomRequest = async (request) => {
  try {
    const response = await fetch(ROOM_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const body = await response.json() as RoomResponse;
    return typeof body.ok === "boolean" ? body : { ok: false, error: "offline" };
  } catch {
    return { ok: false, error: "offline" };
  }
};

const FAILURE_TEXT: Readonly<Record<RoomFailure, string>> = {
  "bad-request": "入力内容を確認してください。",
  full: "この部屋はすでに2人います。別の合言葉を使ってください。",
  "not-member": "この部屋にはもう入っていません。期限が切れたか、席が空けられました。合言葉で入り直してください。",
  "opponent-present": "相手はまだ接続しています。少し待ってからもう一度試してください。",
  busy: "サーバーが混み合っています。少し待ってからもう一度試してください。",
  "not-configured": "対戦サーバーがまだ設定されていません。公開手順の「Upstash」の項目を確認してください。",
  offline: "通信できません。電波の状態を確認してください。",
};

export function failureText(failure: RoomFailure): string {
  return FAILURE_TEXT[failure];
}
