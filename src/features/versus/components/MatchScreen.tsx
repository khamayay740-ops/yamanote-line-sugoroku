import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { RailwayData } from "../../../data/loaders";
import type { ItemKind, PreRollItemCommand } from "../../../types/network";
import { type MapFollow, RailwayMap } from "../../map/RailwayMap";
import type { MapProgress } from "../../map/railwayLayers";
import { buildGeometryIndex } from "../../game/animation/movePath";
import { ConfirmDialog } from "../../game/components/ConfirmDialog";
import { DiscardChoice } from "../../game/components/DiscardChoice";
import { InventoryPanel } from "../../game/components/InventoryPanel";
import { ItemUseDialog } from "../../game/components/ItemUseDialog";
import { RollAdjustment } from "../../game/components/RollAdjustment";
import { PhraseText } from "../../game/components/PhraseText";
import type { RailwayNetwork } from "../../game/engine";
import { ANIMATION_SPEEDS } from "../../game/gameConfig";
import { ITEM_DESCRIPTIONS } from "../../game/itemPresentation";
import { createItemSession, itemSessionView } from "../../game/itemSession";
import { adjustmentLandings, displayedHeading } from "../../game/mapGuidance";
import { activeItemEffectTexts, itemEventTexts, serviceName, stationName } from "../../game/presentation";
import type { PresentationResolver } from "../../game/presentationResolver";
import type { StorageLike } from "../../game/store/persistence";
import { useGameSettings } from "../../game/useGameSettings";
import { usePrefersReducedMotion } from "../../game/usePrefersReducedMotion";
import { completedCount, type Match, type MatchRules, movedTurns, nextStep, type Step } from "../match";
import { otherSeat } from "../protocol";
import { type Playback, usePlayback } from "../usePlayback";
import { useCountdown } from "../useCountdown";
import type { VersusRoom, VersusRoomControls } from "../useVersusRoom";
import { MatchResultPanel } from "./MatchResultPanel";
import { Scoreboard, type ScoreboardPlayer } from "./Scoreboard";

/** docs/manual/multiplayer/rules.md 「制限時間」; together mode only. */
const TIME_LIMIT_SECONDS = { roll: 20, adjust: 10, discard: 10 } as const;

const WAIT_TEXT: Readonly<Record<Extract<Step, { kind: "wait" }>["on"], string>> = {
  roll: "が振るのを待っています",
  adjust: "が出目を調整しています",
  discard: "が捨てるアイテムを選んでいます",
};

interface MatchScreenProps {
  readonly match: Match;
  readonly room: VersusRoom;
  readonly controls: VersusRoomControls;
  readonly message: string | null;
  readonly rules: MatchRules;
  readonly data: RailwayData;
  readonly network: RailwayNetwork;
  readonly presentation: PresentationResolver;
  readonly storage: StorageLike | null;
  readonly onTitle: () => void;
  readonly onLeave: () => void;
}

type Exit = "lobby" | "leave" | "release";

const EXIT_DIALOGS: Readonly<Record<Exit, { title: string; message: string; confirmLabel: string }>> = {
  lobby: { title: "この対戦をやめますか？", message: "2人とも準備の画面に戻り、この対戦は続けられなくなります。", confirmLabel: "やめる" },
  leave: { title: "退室しますか？", message: "席が空き、この対戦は続けられなくなります。あとで戻るときは「タイトルへ」を選んでください。", confirmLabel: "退室する" },
  release: { title: "相手の席を空けますか？", message: "相手の端末は部屋から外れます。同じ合言葉で入った人が、相手の続きから遊べます。", confirmLabel: "席を空ける" },
};

/** What a player last rolled, only once it may be shown. */
function shownRoll(match: Match, seat: 0 | 1, playback: Playback, step: Step): ScoreboardPlayer["roll"] {
  const { pending } = match.players[seat].game;
  const diceShown = match.settings.mode === "race" || step.kind === "adjust" || (step.kind === "wait" && step.on === "adjust");
  if (pending?.kind === "roll" && diceShown) return pending.rawRoll;
  const record = (playback.playing ?? playback.settled)?.record;
  if (!record) return null;
  return record.kind === "deadhead" ? "deadhead" : record.rawRoll;
}

export function MatchScreen(props: MatchScreenProps): React.JSX.Element {
  const { match, room, controls, rules, data, network, presentation, storage } = props;
  const { seat } = room;
  const rivalSeat = otherSeat(seat);
  const own = match.players[seat];
  const rivalPresence = room.state.seats[rivalSeat];
  const rivalGone = rivalPresence === null || rivalPresence.vacant;
  const rivalName = rivalPresence?.name ?? "相手";
  const { goal, mode } = match.settings;

  const { settings: { speedId, follow }, stopFollowing, resumeFollowing, beginAdjustmentPreview, endAdjustmentPreview } = useGameSettings(storage);
  const reducedMotion = usePrefersReducedMotion();
  const stepMs = reducedMotion ? 0 : ANIMATION_SPEEDS.find((speed) => speed.id === speedId)?.stepMs ?? 0;
  const geometry = useMemo(() => buildGeometryIndex(data.geometry.ok ? data.geometry.value : undefined), [data]);
  const ownPlayback = usePlayback(match, seat, network, geometry, stepMs);
  const rivalPlayback = usePlayback(match, rivalSeat, network, geometry, stepMs);
  // Together both trains run at once; in a race the rival's never holds you up.
  const animating = ownPlayback.playing !== null || (mode === "together" && rivalPlayback.playing !== null);

  const step = nextStep(match, seat);
  const finished = match.result !== null && ownPlayback.playing === null && rivalPlayback.playing === null;
  const decisionOpen = !animating && (step.kind === "adjust" || step.kind === "discard");
  const canRoll = !animating && step.kind === "roll" && !controls.sending;

  const [draftState, setDraftState] = useState<{ index: number; item: PreRollItemCommand } | null>(null);
  // A choice belongs to one decision; it lapses once that turn is rolled.
  const draft = draftState?.index === own.decisions ? draftState.item : null;
  const [itemDialog, setItemDialog] = useState<{ kind: "route-ticket" | "direction-ticket"; instanceId: string } | null>(null);
  const [openCardId, setOpenCardId] = useState<string | null>(null);
  const [exit, setExit] = useState<Exit | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [rivalFocus, setRivalFocus] = useState(0);
  const locked = !canRoll;

  const viewGame = decisionOpen ? own.game : ownPlayback.shown;
  const view = useMemo(() => {
    const session = createItemSession(rules.config, "", network, match.round, viewGame);
    const staged = draft && !decisionOpen ? { ...session, item: { ...session.item!, draft: { items: [draft] } } } : session;
    return itemSessionView(staged, network)!;
  }, [rules, network, match.round, viewGame, draft, decisionOpen]);

  useEffect(() => {
    if (!locked) return;
    setItemDialog(null);
    setOpenCardId(null);
  }, [locked]);

  const decideAt = own.decisions;
  const { decide } = controls;
  const roll = useCallback((item: PreRollItemCommand | null) => decide(decideAt, { k: "roll", item }), [decide, decideAt]);
  const chooseItem = (item: PreRollItemCommand): void => setDraftState({ index: decideAt, item });
  const useItem = (instanceId: string, kind: ItemKind, opener: HTMLElement): void => {
    if (locked) return;
    setOpenCardId(null);
    opener.focus({ preventScroll: true });
    if (kind === "route-ticket" || kind === "direction-ticket") setItemDialog({ kind, instanceId });
    else if (kind === "double" || kind === "rapid" || kind === "deadhead") chooseItem({ kind, instanceId });
  };

  // Nobody is kept waiting while the other phone sleeps, so the limits pause then.
  const limited = mode === "together" && room.opponentOnline && !rivalGone && !animating && !controls.offline;
  const timedStep = limited && (step.kind === "roll" || step.kind === "adjust" || step.kind === "discard") ? step.kind : null;
  const timeLeft = useCountdown(timedStep && `${match.seed}:${decideAt}:${timedStep}`,
    timedStep ? TIME_LIMIT_SECONDS[timedStep] : 0, () => {
      if (timedStep === "roll") roll(null);
      else if (timedStep === "adjust") decide(decideAt, { k: "adjust", adjustment: null });
      else if (own.game.pending?.kind === "discard") decide(decideAt, { k: "discard", instanceId: own.game.pending.item.id });
    });

  const { decision } = view;
  const landings = useMemo(() => {
    if (decision?.kind !== "adjust") return [];
    const position = { ...viewGame, currentServiceId: decision.resolvedRide.serviceId, direction: decision.resolvedRide.direction };
    return adjustmentLandings(position, decision.rawRoll, decision.choices, network, presentation);
  }, [decision, viewGame, network, presentation]);

  const { progress } = ownPlayback;
  const ride = decision?.kind === "adjust" ? decision.resolvedRide
    : ownPlayback.playing?.record.kind === "item-ride" ? ownPlayback.playing.record.resolvedRide
    : { serviceId: ownPlayback.shown.currentServiceId, direction: ownPlayback.shown.direction };
  const { serviceId: rideServiceId, direction: rideDirection } = ride;
  const mapProgress = useMemo<MapProgress>(() => ({
    completedFeatureIds: progress.completedSegmentIds.filter((id) => rules.requiredIds.has(id))
      .flatMap((id) => network.segmentsById.get(id)!.geometryFeatureIds),
    currentPosition: progress.position,
    highlightedServiceId: rideServiceId,
  }), [progress, rules, network, rideServiceId]);
  const markerBearing = useMemo(
    () => displayedHeading(progress, { serviceId: rideServiceId, direction: rideDirection }, network),
    [progress, rideServiceId, rideDirection, network],
  );
  const moved = movedTurns(own) > 0;
  const mapFollow = useMemo<MapFollow>(() => ({
    enabled: follow && moved, immediate: reducedMotion || ownPlayback.playing !== null,
    onUserCameraMove: stopFollowing, onResumeFollowing: resumeFollowing,
    onAdjustmentPreviewOpen: beginAdjustmentPreview, onAdjustmentPreviewClose: endAdjustmentPreview,
  }), [follow, moved, reducedMotion, ownPlayback.playing, stopFollowing, resumeFollowing, beginAdjustmentPreview, endAdjustmentPreview]);
  const ownCompleted = completedCount(progress.completedSegmentIds, rules.requiredIds);
  const returning = goal === rules.requiredIds.size && ownCompleted === goal;

  const player = (playerSeat: 0 | 1, playback: Playback): ScoreboardPlayer => ({
    name: room.state.seats[playerSeat]?.name ?? "相手",
    self: playerSeat === seat,
    status: playerSeat === seat ? null : rivalGone ? "退室" : room.opponentOnline ? null : "切断中",
    stationId: playback.progress.stationId,
    ride: playback.shown,
    turn: (playback.playing ?? playback.settled)?.turn ?? playback.shown.turn,
    completed: completedCount(playback.progress.completedSegmentIds, rules.requiredIds),
    inventory: playback.shown.inventory,
    roll: shownRoll(match, playerSeat, playback, step),
  });

  const settledRecord = ownPlayback.settled?.record;
  const news = settledRecord ? itemEventTexts(settledRecord.itemEvents, settledRecord.turn, network, presentation) : [];
  const effects = activeItemEffectTexts(ownPlayback.shown.effects, ownPlayback.shown.turn, network, presentation)
    .filter((text) => !news.some((entry) => entry.startsWith(text)));
  const status = controls.offline ? "通信が切れました。つなぎ直しています…"
    : rivalGone ? "相手の席が空いています。同じ合言葉で入り直すと続けられます。"
    : animating ? "移動しています"
    : step.kind === "wait" ? (room.opponentOnline ? `${rivalName}さん${WAIT_TEXT[step.on]}`
      : `${rivalName}さんの接続が切れています。戻るまで待っています。`)
    : returning ? "全区間を踏破しました。新橋に着くとゴールです。"
    : step.kind === "roll" ? "サイコロを振れます" : "";
  const panelRef = useRef<HTMLElement>(null);
  const adjusting = decisionOpen && step.kind === "adjust";
  // On phones the adjustment sheet lies over the panel's lower part: make that part as tall as the
  // sheet, so both players' status stays visible above it (versus.css).
  useLayoutEffect(() => {
    const panel = panelRef.current;
    const sheet = document.querySelector<HTMLElement>(".item-adjustment");
    if (!adjusting || !panel || !sheet) return;
    const fit = (): void => {
      const height = panel.getBoundingClientRect().bottom - sheet.getBoundingClientRect().top;
      panel.style.setProperty("--versus-sheet-height", `${Math.ceil(height)}px`);
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(sheet);
    return () => observer.disconnect();
  }, [adjusting]);
  const rollLabel = draft?.kind === "deadhead" ? "回送で移動" : draft ? "使って振る" : "サイコロを振る";

  return <>
    <main ref={panelRef} className="game-panel versus-panel" aria-label="対戦の操作" data-adjusting={adjusting || undefined} inert={adjusting}>
      <h1 className="visually-hidden">2人で対戦</h1>
      <Scoreboard players={[player(seat, ownPlayback), player(rivalSeat, rivalPlayback)]} goal={goal} network={network} presentation={presentation} />
      {finished && match.result ? (
        <MatchResultPanel match={match} seat={seat} rivalName={rivalName} rivalGone={rivalGone} ready={room.state.seats[seat]?.ready ?? false}
          rivalReady={rivalPresence?.ready ?? false} sending={controls.sending} message={controls.offline ? status : props.message}
          onRematch={() => controls.setReady(true)} onLobby={controls.backToLobby} onLeave={props.onLeave} />
      ) : (
        <div className="versus-panel__body">
          <div className="versus-panel__notes">
            <p role="status" className="versus-panel__status"><PhraseText text={props.message ?? status} /></p>
            {!animating && [...news, ...effects].length > 0 && <p className="versus-panel__news">
              <PhraseText text={[...news, ...effects].join("／")} /></p>}
          </div>
          {draft && canRoll && <div className="item-staged-summary">
            <p className="item-staged-summary__text"><span className="item-staged-summary__label">選択中：</span>
              <strong>{ITEM_DESCRIPTIONS[draft.kind].name}</strong>
              {draft.kind === "route-ticket" && <span>（{serviceName(network, draft.serviceId, presentation)}）</span>}
            </p>
            <button type="button" onClick={() => setDraftState(null)}>選択を解除</button>
          </div>}
          <div className="versus-panel__roll">
            <button type="button" className="game-panel__roll button-primary" aria-disabled={!canRoll}
              onClick={() => { if (canRoll) roll(draft); }}>
              {rollLabel}{canRoll && timeLeft !== null && <small>あと{timeLeft}秒</small>}
            </button>
          </div>
          <div className="versus-panel__lower">
            <InventoryPanel view={view} openItemId={openCardId} onOpenItemChange={setOpenCardId} onUse={useItem}
              itemUseLocked={locked} lockedLabel="いまは使えません" decisionOpen={decisionOpen} />
            <button type="button" className="versus-panel__menu" aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)}>メニュー</button>
          </div>
          {menuOpen && <div className="versus-menu" role="group" aria-label="メニュー">
            <button type="button" onClick={() => { setRivalFocus((key) => key + 1); setMenuOpen(false); }}>相手の駒を見る</button>
            {room.opponentReleasable && !rivalGone && <button type="button" onClick={() => setExit("release")}>相手の席を空ける</button>}
            <button type="button" onClick={props.onTitle}>タイトルへ（続きは残る）</button>
            <button type="button" onClick={() => setExit("lobby")}>この対戦をやめる</button>
            <button type="button" onClick={() => setExit("leave")}>退室する</button>
          </div>}
        </div>
      )}
      {itemDialog && <ItemUseDialog kind={itemDialog.kind} instanceId={itemDialog.instanceId} view={view} network={network}
        presentation={presentation} onChoose={(item) => { chooseItem(item); setItemDialog(null); }} onClose={() => setItemDialog(null)} />}
      {decisionOpen && decision?.kind === "discard" && <DiscardChoice key={decideAt} decision={decision}
        announcement={timeLeft === null ? "" : `時間切れになると、新しく拾ったアイテムを捨てます。あと${TIME_LIMIT_SECONDS.discard}秒以内に選んでください。`}
        onDiscard={(instanceId) => decide(decideAt, { k: "discard", instanceId })} />}
      {exit && <ConfirmDialog {...EXIT_DIALOGS[exit]} onCancel={() => setExit(null)} onConfirm={() => {
        setExit(null);
        setMenuOpen(false);
        if (exit === "lobby") controls.backToLobby();
        else if (exit === "release") controls.releaseOpponent();
        else props.onLeave();
      }} />}
    </main>
    {decisionOpen && decision?.kind === "adjust" && <RollAdjustment key={decideAt} decision={decision} landings={landings}
      onContinue={(adjustment) => decide(decideAt, { k: "adjust", adjustment })} />}
    {decisionOpen && timeLeft !== null && <p className="versus-timer" aria-hidden="true">あと{timeLeft}秒</p>}
    <p className="visually-hidden" role="status">{ownPlayback.settled
      ? `${ownPlayback.settled.turn}ターン目。あなたは${stationName(network, ownPlayback.progress.stationId, presentation)}、${rivalName}さんは${stationName(network, rivalPlayback.progress.stationId, presentation)}に着きました。` : ""}</p>
    <RailwayMap data={data} mode="game" targetServiceId={rules.config.targetServiceId} startStationId={rules.config.startStationId}
      presentation={presentation} progress={mapProgress} markerBearing={markerBearing}
      goalStationId={returning ? rules.config.startStationId : null}
      adjustmentCandidates={decisionOpen ? landings : undefined}
      livePosition={ownPlayback.livePosition} follow={mapFollow} panelKey={match.round}
      overviewKey={moved ? undefined : match.round}
      opponent={{ name: rivalName, position: rivalPlayback.progress.position, livePosition: rivalPlayback.livePosition, focusKey: rivalFocus }} />
  </>;
}
