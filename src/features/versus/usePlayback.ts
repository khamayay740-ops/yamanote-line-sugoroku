import { useCallback, useEffect, useMemo, useState } from "react";
import type { DisplayedProgress } from "../game/animation/displayedProgress";
import { displayedProgress } from "../game/animation/displayedProgress";
import type { LivePosition } from "../game/animation/livePosition";
import type { GeometryIndex } from "../game/animation/movePath";
import { MAX_MOVE_DURATION_MS } from "../game/animation/timeline";
import { useMoveAnimation } from "../game/animation/useMoveAnimation";
import type { MoveEvent, RailwayNetwork } from "../game/engine";
import type { MoveAnimation } from "../game/gameSession";
import type { ItemGameState } from "../../types/network";
import { type Match, type MovedTurn, revealPlayer } from "./match";
import type { SeatIndex } from "./protocol";

/** The die is readable before the train leaves. */
const DICE_SHOW_MS = 900;

export interface Playback {
  readonly progress: DisplayedProgress;
  readonly livePosition: LivePosition;
  /** Items, line and direction to show; those of the departure until the move has been seen. */
  readonly shown: ItemGameState;
  /** The last movement seen to its end. */
  readonly settled: MovedTurn | null;
  readonly playing: MovedTurn | null;
}

function moveEvents(moved: MovedTurn): MoveEvent[] {
  return moved.events.filter((event): event is MoveEvent => event.type === "segment-traversed" ||
    event.type === "goal-reached" || event.type === "endpoint-reached" || event.type === "landing-resolved");
}

/**
 * Animate one player's newly revealed movements. Movements that were already
 * there when the screen opened are not replayed; if several arrived at once,
 * only the latest is.
 */
export function usePlayback(
  match: Match, seat: SeatIndex, network: RailwayNetwork, geometry: GeometryIndex, stepMs: number,
): Playback {
  const revealed = useMemo(() => revealPlayer(match, seat), [match, seat]);
  const { moved } = revealed;
  // Tied to the game, so a rematch on the same screen starts from its own first turn.
  const [seen, setSeen] = useState({ seed: match.seed, turn: moved?.turn ?? 0 });
  const seenTurn = seen.seed === match.seed ? seen.turn : 0;
  const playing = moved && moved.turn > seenTurn ? moved : null;
  const turn = playing?.turn ?? 0;
  const record = playing?.record;
  const animation = useMemo<MoveAnimation | null>(() => playing && {
    sessionId: seat, turn, fromStationId: playing.record.fromStationId, events: moveEvents(playing), maxDurationMs: MAX_MOVE_DURATION_MS,
    // `playing` is rebuilt on every replay; the record of a turn is not.
  }, [record, seat, turn]);
  const { seed } = match;
  const [departed, setDeparted] = useState({ seed: "", turn: 0 });
  const instant = stepMs <= 0;
  useEffect(() => {
    if (turn === 0) return;
    const timer = window.setTimeout(() => setDeparted({ seed, turn }), instant ? 0 : DICE_SHOW_MS);
    return () => window.clearTimeout(timer);
  }, [seed, turn, instant]);
  const finish = useCallback((finished: MoveAnimation) => setSeen((previous) => ({
    seed, turn: previous.seed === seed ? Math.max(previous.turn, finished.turn) : finished.turn,
  })), [seed]);
  const { view, livePosition } = useMoveAnimation(animation, network, geometry, stepMs, finish,
    { startAllowed: departed.seed === seed && departed.turn >= turn });
  const progress = useMemo(() => displayedProgress(revealed.arrived, network, view), [revealed, network, view]);
  return {
    progress, livePosition, playing, settled: playing ? null : moved,
    shown: playing ? playing.before : revealed.arrived,
  };
}
