import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RailwayData } from "../../data/loaders";
import type { Edition } from "../editions/types";
import type { RailwayNetwork } from "../game/engine";
import { createPresentationResolver } from "../game/presentationResolver";
import { getBrowserStorage } from "../game/store/browserStorage";
import type { StorageLike } from "../game/store/persistence";
import { MatchScreen } from "./components/MatchScreen";
import { VersusEntry } from "./components/VersusEntry";
import { VersusLobby } from "./components/VersusLobby";
import { createMatchRules, type Match, type MatchRules, replayMatch, rulesKey } from "./match";
import { PROTOCOL_VERSION } from "./protocol";
import { failureText, type RoomFailure } from "./roomClient";
import { useVersusRoom } from "./useVersusRoom";
import { deviceToken, inviteUrl, readMembership, type VersusMembership, writeMembership } from "./versusStorage";

interface VersusAppProps {
  readonly data: RailwayData;
  readonly network: RailwayNetwork;
  readonly edition: Edition;
  /** Passphrase of the invite link that opened the page. */
  readonly invitation: string | null;
  readonly onExit: () => void;
}

interface VersusRoomScreenProps {
  readonly membership: VersusMembership;
  readonly data: RailwayData;
  readonly network: RailwayNetwork;
  readonly rules: MatchRules;
  readonly storage: StorageLike | null;
  readonly onFailure: (failure: RoomFailure) => void;
  readonly onTitle: () => void;
  readonly onLeave: () => void;
}

const BUILD_MISMATCH = "2人のページの版が違います。2人とも再読み込みしてください。";

function VersusRoomScreen({ membership, data, network, rules, storage, onFailure, onTitle, onLeave }: VersusRoomScreenProps): React.JSX.Element {
  const [token] = useState(() => deviceToken(storage));
  const key = rulesKey(rules, PROTOCOL_VERSION);
  const controls = useVersusRoom({ passphrase: membership.passphrase, name: membership.name, token, rules: key });
  const { room, failure, leave } = controls;
  useEffect(() => { if (failure) onFailure(failure); }, [failure, onFailure]);

  const replayed = useRef<Match | null>(null);
  const state = room?.state ?? null;
  const match = useMemo(() => {
    if (!state || state.rules !== key) return null;
    replayed.current = replayMatch(replayed.current, state, rules);
    return replayed.current;
  }, [state, key, rules]);
  const uiPresentation = data.manifest.ok ? data.manifest.value.uiPresentation : undefined;
  const presentation = useMemo(() => createPresentationResolver(network, uiPresentation), [network, uiPresentation]);
  const leaveRoom = useCallback(() => {
    void leave();
    onLeave();
  }, [leave, onLeave]);

  const message = controls.notice ? failureText(controls.notice) : null;
  if (!room || !state || state.rules !== key) {
    return (
      <main className="title-screen versus-screen" aria-label="2人で対戦">
        <div className="title-screen__card versus-card">
          <p role="status">{room ? BUILD_MISMATCH : controls.offline ? "接続できません。つなぎ直しています…" : "部屋に入っています…"}</p>
          <div className="versus-card__exits">
            {room && <button type="button" className="button-primary" onClick={() => window.location.reload()}>再読み込み</button>}
            <button type="button" onClick={onTitle}>タイトルへ</button>
          </div>
        </div>
      </main>
    );
  }
  if (!match) {
    return <VersusLobby room={room} inviteUrl={inviteUrl(window.location.origin, membership.passphrase)} passphrase={membership.passphrase}
      offline={controls.offline} sending={controls.sending} message={message} onSettings={controls.setSettings} onReady={controls.setReady}
      onRelease={controls.releaseOpponent} onTitle={onTitle} onLeave={leaveRoom} />;
  }
  return <MatchScreen match={match} room={room} controls={controls} message={message} rules={rules} data={data} network={network}
    presentation={presentation} storage={storage} onTitle={onTitle} onLeave={leaveRoom} />;
}

/** The two-player game. It has its own storage keys and never touches the solo save or records. */
export function VersusApp({ data, network, edition, invitation, onExit }: VersusAppProps): React.JSX.Element {
  const storage = useMemo(getBrowserStorage, []);
  const rules = useMemo(() => createMatchRules(edition.config, network), [edition.config, network]);
  const [remembered] = useState(() => readMembership(storage));
  const [membership, setMembership] = useState<VersusMembership | null>(() =>
    remembered && (invitation === null || invitation === remembered.passphrase) ? { ...remembered, active: true } : null);
  const [error, setError] = useState<string | null>(null);
  const [last, setLast] = useState({ passphrase: invitation ?? remembered?.passphrase ?? "", name: remembered?.name ?? "" });
  useEffect(() => { if (membership) writeMembership(storage, membership); }, [membership, storage]);

  const enter = useCallback((passphrase: string, name: string) => {
    setError(null);
    setLast({ passphrase, name });
    setMembership({ passphrase, name, active: true });
  }, []);
  const fail = useCallback((failure: RoomFailure) => {
    writeMembership(storage, null);
    setMembership(null);
    setError(failureText(failure));
  }, [storage]);
  const title = useCallback(() => {
    if (membership) writeMembership(storage, { ...membership, active: false });
    onExit();
  }, [membership, storage, onExit]);
  const leave = useCallback(() => {
    writeMembership(storage, null);
    onExit();
  }, [storage, onExit]);

  if (!membership) {
    return <VersusEntry initialPassphrase={last.passphrase} initialName={last.name} invited={invitation !== null} error={error}
      onEnter={enter} onBack={onExit} />;
  }
  return <VersusRoomScreen membership={membership} data={data} network={network} rules={rules} storage={storage}
    onFailure={fail} onTitle={title} onLeave={leave} />;
}
