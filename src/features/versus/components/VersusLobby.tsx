import { useId, useState } from "react";
import { GOAL_OPTIONS, type MatchMode, type MatchSettings, otherSeat, type Seat } from "../protocol";
import type { VersusRoom } from "../useVersusRoom";

export const MODE_LABELS: Readonly<Record<MatchMode, string>> = { together: "いっしょに進む", race: "早い者勝ち" };

const MODE_DETAILS: Readonly<Record<MatchMode, string>> = {
  together: "2人が同時に振り、そろったら一斉に動きます。どちらかがゴールしたターンで終わります。",
  race: "相手を待たずに各自で進みます。先にゴールした人の勝ちです。",
};

const COPIED_MESSAGE_MS = 3_000;

interface VersusLobbyProps {
  readonly room: VersusRoom;
  readonly inviteUrl: string;
  readonly passphrase: string;
  readonly offline: boolean;
  readonly sending: boolean;
  readonly message: string | null;
  readonly onSettings: (settings: MatchSettings) => void;
  readonly onReady: (ready: boolean) => void;
  readonly onRelease: () => void;
  readonly onTitle: () => void;
  readonly onLeave: () => void;
}

function seatStatus(seat: Seat | null, online: boolean): string {
  if (!seat || seat.vacant) return "入室待ち";
  if (!online) return "接続が切れています";
  return seat.ready ? "準備OK" : "準備中";
}

function InviteLink({ url, passphrase }: { url: string; passphrase: string }): React.JSX.Element {
  const [status, setStatus] = useState<string | null>(null);
  const announce = (text: string): void => {
    setStatus(text);
    window.setTimeout(() => setStatus(null), COPIED_MESSAGE_MS);
  };
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(url);
      announce("コピーしました。");
    } catch {
      announce("コピーできませんでした。合言葉を直接伝えてください。");
    }
  };
  const share = async (): Promise<void> => {
    try {
      await navigator.share({ text: "山手線すごろくで対戦しよう", url });
    } catch {
      // The share sheet was closed.
    }
  };
  return (
    <section className="versus-invite" aria-label="招待">
      <p>合言葉：<strong>{passphrase}</strong></p>
      <div className="versus-invite__actions">
        <button type="button" onClick={() => void copy()}>招待リンクをコピー</button>
        {typeof navigator.share === "function" && <button type="button" onClick={() => void share()}>送る</button>}
      </div>
      <p className="versus-invite__status" role="status">{status}</p>
    </section>
  );
}

/** Before a game: who is here, which rules, and both players' ready marks. */
export function VersusLobby(props: VersusLobbyProps): React.JSX.Element {
  const { room, sending, message } = props;
  const { state, seat } = room;
  const { settings } = state;
  const id = useId();
  const own = state.seats[seat];
  const rival = state.seats[otherSeat(seat)];
  const rivalHere = rival !== null && !rival.vacant;
  return (
    <main className="title-screen versus-screen" aria-labelledby={`${id}-title`}>
      <div className="title-screen__card versus-card">
        <h1 id={`${id}-title`}>対戦の準備</h1>
        {message && <p className="title-screen__notice" role="status">{message}</p>}
        <ul className="versus-seats">
          <li className="versus-seat versus-seat--self">
            <strong>{own?.name}</strong><span>あなた・{seatStatus(own, true)}</span>
          </li>
          <li className="versus-seat versus-seat--rival">
            <strong>{rivalHere ? rival.name : "相手"}</strong><span>{seatStatus(rival, room.opponentOnline)}</span>
          </li>
        </ul>
        {!rivalHere && <InviteLink url={props.inviteUrl} passphrase={props.passphrase} />}
        {rivalHere && room.opponentReleasable && (
          <button type="button" disabled={sending} onClick={props.onRelease}>相手の席を空ける</button>
        )}
        <fieldset className="versus-choice" disabled={sending}>
          <legend>進め方</legend>
          {(["together", "race"] as const).map((mode) => (
            <label key={mode}>
              <input type="radio" name={`${id}-mode`} checked={settings.mode === mode}
                onChange={() => props.onSettings({ ...settings, mode })} />
              <span>{MODE_LABELS[mode]}</span>
            </label>
          ))}
        </fieldset>
        <p className="versus-choice__detail">{MODE_DETAILS[settings.mode]}</p>
        <fieldset className="versus-choice" disabled={sending}>
          <legend>ゴール</legend>
          {GOAL_OPTIONS.map((goal) => (
            <label key={goal}>
              <input type="radio" name={`${id}-goal`} checked={settings.goal === goal}
                onChange={() => props.onSettings({ ...settings, goal })} />
              <span>{goal}区間</span>
            </label>
          ))}
        </fieldset>
        <p className="versus-choice__detail">{settings.goal === 30
          ? "山手線の全30区間を通り、新橋に着くとゴールです。"
          : `山手線を${settings.goal}区間通るとゴールです。どの区間でもかまいません。`}</p>
        <div className="versus-card__actions">
          <button type="button" className={own?.ready ? "" : "button-primary"} disabled={sending}
            onClick={() => props.onReady(!own?.ready)}>{own?.ready ? "準備を取り消す" : "準備OK"}</button>
          <p className="versus-card__lead" role="status">{props.offline ? "接続し直しています…"
            : !rivalHere ? "相手の入室を待っています。"
            : own?.ready ? `${rival.name}さんの準備を待っています。`
            : "2人とも「準備OK」を押すと始まります。"}</p>
          <div className="versus-card__exits">
            <button type="button" onClick={props.onTitle}>タイトルへ</button>
            <button type="button" onClick={props.onLeave}>退室する</button>
          </div>
        </div>
      </div>
    </main>
  );
}
