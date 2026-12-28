import { useEffect, useRef } from "react";
import { type Match, movedTurns } from "../match";
import { otherSeat, type SeatIndex } from "../protocol";

interface MatchResultPanelProps {
  readonly match: Match;
  readonly seat: SeatIndex;
  readonly rivalName: string;
  readonly rivalGone: boolean;
  readonly ready: boolean;
  readonly rivalReady: boolean;
  readonly sending: boolean;
  readonly message: string | null;
  readonly onRematch: () => void;
  readonly onLobby: () => void;
  readonly onLeave: () => void;
}

/** The outcome, under the final scoreboard; the map keeps showing where both ended. */
export function MatchResultPanel(props: MatchResultPanelProps): React.JSX.Element {
  const { match, seat, rivalName, rivalGone, ready, rivalReady } = props;
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { headingRef.current?.focus({ preventScroll: true }); }, []);
  const winner = match.result?.winner ?? null;
  const headline = winner === null ? "引き分け" : winner === seat ? "あなたの勝ち！" : `${rivalName}さんの勝ち`;
  const clearer = winner ?? seat;
  const turns = movedTurns(match.players[clearer]);
  const detail = winner === null ? `2人とも${turns}ターン目にゴールしました。`
    : `${clearer === seat ? "あなた" : `${rivalName}さん`}が${turns}ターン目にゴールしました。`;
  const status = props.message ?? (rivalGone ? "相手は退室しました。"
    : ready ? `${rivalName}さんの返事を待っています。`
    : rivalReady ? `${rivalName}さんが再戦を待っています。` : "");
  return (
    <section className="versus-result" aria-labelledby="versus-result-title" data-winner={winner ?? "draw"} data-seat={seat}
      data-rival={otherSeat(seat)}>
      <h2 ref={headingRef} id="versus-result-title" tabIndex={-1}>{headline}</h2>
      <p>{detail}</p>
      <p role="status" className="versus-panel__status">{status}</p>
      <button type="button" className="button-primary versus-result__rematch" disabled={ready || rivalGone || props.sending}
        onClick={props.onRematch}>もう一度</button>
      <div className="versus-card__exits">
        <button type="button" disabled={props.sending} onClick={props.onLobby}>ルールを変える</button>
        <button type="button" onClick={props.onLeave}>退室する</button>
      </div>
    </section>
  );
}
