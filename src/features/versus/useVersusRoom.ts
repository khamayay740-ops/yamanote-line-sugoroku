import { useCallback, useEffect, useRef, useState } from "react";
import type { Decision, MatchSettings, RoomAction, RoomSnapshot, RoomState, SeatIndex } from "./protocol";
import { type RoomFailure, type RoomReply, type SendRoomRequest, sendRoomRequest } from "./roomClient";

const ACTIVE_POLL_MS = 1_300;
const OFFLINE_POLL_MS = 3_000;
/** Nobody has moved for a while: slow down to save the free quota. */
const QUIET_POLL_MS = 4_000;
const QUIET_AFTER_MS = 3 * 60_000;
const MAX_ACTION_ATTEMPTS = 4;
const ACTION_RETRY_MS = 1_000;

export interface VersusRoom {
  readonly seat: SeatIndex;
  readonly state: RoomState;
  readonly opponentOnline: boolean;
  readonly opponentReleasable: boolean;
}

export interface VersusRoomControls {
  readonly room: VersusRoom | null;
  /** The last request failed for want of a connection; polling keeps trying. */
  readonly offline: boolean;
  /** The seat is gone (expired or freed) or joining failed: back to the entry form. */
  readonly failure: RoomFailure | null;
  readonly sending: boolean;
  /** A one-off refusal, e.g. freeing the seat of someone who is present. */
  readonly notice: RoomFailure | null;
  readonly setSettings: (settings: MatchSettings) => void;
  readonly setReady: (ready: boolean) => void;
  readonly decide: (index: number, decision: Decision) => void;
  readonly backToLobby: () => void;
  readonly releaseOpponent: () => void;
  readonly leave: () => Promise<void>;
}

interface UseVersusRoomOptions {
  readonly passphrase: string;
  readonly name: string;
  readonly token: string;
  readonly rules: string;
  readonly send?: SendRoomRequest;
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => { window.setTimeout(resolve, ms); });

/**
 * Join a room and stay in step with it. The server holds the whole game, so a
 * reload, a slept phone or a lost connection only delays the next poll. Polling
 * stops while the page is hidden and restarts at once when it is shown again.
 */
export function useVersusRoom({ passphrase, name, token, rules, send = sendRoomRequest }: UseVersusRoomOptions): VersusRoomControls {
  const [room, setRoom] = useState<VersusRoom | null>(null);
  const [offline, setOffline] = useState(false);
  const [failure, setFailure] = useState<RoomFailure | null>(null);
  const [notice, setNotice] = useState<RoomFailure | null>(null);
  const [sending, setSending] = useState(false);
  const live = useRef<{ id: string; version: number; round: number } | null>(null);
  const lastChange = useRef(0);
  const left = useRef(false);
  const busy = useRef(false);

  const accept = useCallback((snapshot: RoomSnapshot): void => {
    setOffline(false);
    const known = live.current?.version ?? -1;
    // Replies can overtake each other; an older one must never undo a newer state.
    if (snapshot.version < known) return;
    const { state } = snapshot;
    if (state) {
      if (snapshot.version > known) lastChange.current = Date.now();
      live.current = { id: snapshot.room, version: snapshot.version, round: state.round };
    }
    const { seat, opponentOnline, opponentReleasable } = snapshot;
    setRoom((previous) => {
      const next = state && snapshot.version > known ? state : previous?.state ?? state;
      if (!next) return previous;
      return previous && previous.state === next && previous.seat === seat && previous.opponentOnline === opponentOnline &&
        previous.opponentReleasable === opponentReleasable ? previous : { seat, state: next, opponentOnline, opponentReleasable };
    });
  }, []);

  const receive = useCallback((reply: RoomReply): void => {
    if (left.current) return;
    if (reply.ok) accept(reply);
    else if (reply.error === "offline" || reply.error === "busy") setOffline(true);
    else setFailure(reply.error);
  }, [accept]);

  useEffect(() => {
    left.current = false;
    let stopped = false;
    let timer = 0;
    let inFlight = false;
    const tick = async (): Promise<void> => {
      window.clearTimeout(timer);
      if (stopped || inFlight || left.current || document.visibilityState === "hidden") return;
      inFlight = true;
      const current = live.current;
      const reply = await send(current
        ? { op: "poll", room: current.id, token, since: current.version }
        : { op: "join", passphrase, name, token, rules });
      inFlight = false;
      if (stopped) return;
      receive(reply);
      if (!reply.ok && reply.error !== "offline" && reply.error !== "busy") return;
      const quiet = Date.now() - lastChange.current > QUIET_AFTER_MS;
      timer = window.setTimeout(() => void tick(), !reply.ok ? OFFLINE_POLL_MS : quiet ? QUIET_POLL_MS : ACTIVE_POLL_MS);
    };
    const wake = (): void => { if (document.visibilityState !== "hidden") void tick(); };
    void tick();
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("pageshow", wake);
    window.addEventListener("online", wake);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("pageshow", wake);
      window.removeEventListener("online", wake);
    };
  }, [passphrase, name, token, rules, send, receive]);

  const act = useCallback(async (action: RoomAction): Promise<void> => {
    const current = live.current;
    if (!current || busy.current) return;
    busy.current = true;
    setSending(true);
    setNotice(null);
    // Safe to repeat: the round and index make a request that already arrived a no-op.
    for (let attempt = 0; attempt < MAX_ACTION_ATTEMPTS; attempt += 1) {
      const reply = await send({ op: "act", room: current.id, token, action });
      if (!reply.ok && (reply.error === "offline" || reply.error === "busy")) {
        setOffline(true);
        await delay(ACTION_RETRY_MS);
        continue;
      }
      if (!reply.ok && reply.error === "opponent-present") setNotice(reply.error);
      else receive(reply);
      break;
    }
    busy.current = false;
    setSending(false);
  }, [receive, send, token]);

  const setSettings = useCallback((settings: MatchSettings) => {
    void act({ op: "settings", round: live.current?.round ?? 0, settings });
  }, [act]);
  const setReady = useCallback((ready: boolean) => {
    void act({ op: "ready", round: live.current?.round ?? 0, ready });
  }, [act]);
  const decide = useCallback((index: number, d: Decision) => {
    void act({ op: "decide", round: live.current?.round ?? 0, index, d });
  }, [act]);
  const backToLobby = useCallback(() => {
    void act({ op: "lobby", round: live.current?.round ?? 0 });
  }, [act]);
  const releaseOpponent = useCallback(() => { void act({ op: "release" }); }, [act]);
  const leave = useCallback(async () => {
    left.current = true;
    const current = live.current;
    if (current) await send({ op: "act", room: current.id, token, action: { op: "leave" } });
  }, [send, token]);

  return { room, offline, failure, sending, notice, setSettings, setReady, decide, backToLobby, releaseOpponent, leave };
}
