import type { ItemGameState } from "../../../types/network";
import type { RailwayNetwork } from "../../game/engine";
import { DiceFaceIcon } from "../../game/components/DiceFaceIcon";
import { ItemIcon } from "../../game/components/ItemIcon";
import { LineBadge } from "../../game/components/LineBadge";
import { PhraseText } from "../../game/components/PhraseText";
import { ITEM_SHORT_NAMES } from "../../game/itemPresentation";
import { lineBadgeFor } from "../../game/lineBadge";
import { directionLabel, stationName } from "../../game/presentation";
import type { PresentationResolver } from "../../game/presentationResolver";

const SLOT_COUNT = 3;

export interface ScoreboardPlayer {
  readonly name: string;
  readonly self: boolean;
  readonly status: string | null;
  readonly stationId: string;
  readonly ride: Pick<ItemGameState, "currentServiceId" | "direction">;
  readonly turn: number;
  readonly completed: number;
  readonly inventory: ItemGameState["inventory"];
  /** The last die shown; null before the first roll, "deadhead" for a turn without one. */
  readonly roll: number | "deadhead" | null;
}

interface ScoreboardProps {
  readonly players: readonly ScoreboardPlayer[];
  readonly goal: number;
  readonly network: RailwayNetwork;
  readonly presentation: PresentationResolver;
}

/** Both players side by side, always on screen: station, line, segments and items. */
export function Scoreboard({ players, goal, network, presentation }: ScoreboardProps): React.JSX.Element {
  return (
    <ul className="versus-board" aria-label="2人の状況">
      {players.map((player) => {
        const { currentServiceId, direction } = player.ride;
        const badge = lineBadgeFor(currentServiceId, presentation, network.servicesById.get(currentServiceId)?.color);
        return (
          <li key={player.self ? "self" : "rival"} className={`versus-player versus-player--${player.self ? "self" : "rival"}`}
            data-player={player.self ? "self" : "rival"} data-turn={player.turn}>
            <p className="versus-player__name">
              <strong>{player.name}</strong><span>{player.self ? "あなた" : player.status ?? "相手"}</span>
            </p>
            <p className="versus-player__station">
              <strong><PhraseText text={stationName(network, player.stationId, presentation)} /></strong>
              {player.roll === "deadhead" ? <span className="versus-player__deadhead">回送</span>
                : player.roll !== null && <>
                  <DiceFaceIcon face={player.roll} size={24} /><span className="visually-hidden">出目{player.roll}</span>
                </>}
            </p>
            <div className="versus-player__line">
              <LineBadge size="sm" model={badge} />
              <span className="versus-player__direction"><PhraseText text={directionLabel(network, currentServiceId, direction)} /></span>
            </div>
            <div className="versus-player__facts">
              <p className="versus-player__count">
                <strong>{player.completed}</strong>/{goal}<span className="visually-hidden">区間踏破</span>
                <small>{player.turn}ターン</small>
              </p>
              <ul className="versus-player__items" aria-label={`${player.name}のアイテム`}>
                {Array.from({ length: SLOT_COUNT }, (_, index) => {
                  const item = player.inventory[index];
                  return item
                    ? <li key={item.id} title={ITEM_SHORT_NAMES[item.kind]}>
                      <ItemIcon kind={item.kind} size={20} /><span className="visually-hidden">{ITEM_SHORT_NAMES[item.kind]}</span>
                    </li>
                    : <li key={`empty-${index}`} className="versus-player__empty" aria-hidden="true" />;
                })}
              </ul>
            </div>
            <progress className="versus-player__bar" max={goal} value={Math.min(player.completed, goal)} aria-hidden="true" />
          </li>
        );
      })}
    </ul>
  );
}
