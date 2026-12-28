import { type FormEvent, useId, useLayoutEffect, useRef, useState } from "react";
import {
  isPassphraseLengthValid, MAX_NAME_LENGTH, MAX_PASSPHRASE_LENGTH, MIN_PASSPHRASE_LENGTH, normalizeName, normalizePassphrase,
} from "../protocol";

interface VersusEntryProps {
  readonly initialPassphrase: string;
  readonly initialName: string;
  readonly invited: boolean;
  readonly error: string | null;
  readonly onEnter: (passphrase: string, name: string) => void;
  readonly onBack: () => void;
}

/** Passphrase form; an invite link arrives with the passphrase already filled in. */
export function VersusEntry({ initialPassphrase, initialName, invited, error, onEnter, onBack }: VersusEntryProps): React.JSX.Element {
  const id = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [passphrase, setPassphrase] = useState(initialPassphrase);
  const [name, setName] = useState(initialName);
  const [problem, setProblem] = useState<string | null>(null);
  useLayoutEffect(() => { headingRef.current?.focus({ preventScroll: true }); }, []);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const cleanName = normalizeName(name);
    if (!isPassphraseLengthValid(normalizePassphrase(passphrase))) {
      setProblem(`合言葉は${MIN_PASSPHRASE_LENGTH}〜${MAX_PASSPHRASE_LENGTH}文字で入力してください。`);
    } else if (cleanName === "") {
      setProblem("名前を入力してください。");
    } else {
      onEnter(passphrase.trim(), cleanName);
    }
  };
  const message = problem ?? error;
  return (
    <main className="title-screen versus-screen" aria-labelledby={`${id}-title`}>
      <form className="title-screen__card versus-card" onSubmit={submit} noValidate>
        <h1 ref={headingRef} id={`${id}-title`} tabIndex={-1}>2人で対戦</h1>
        <p className="versus-card__lead">{invited
          ? "対戦に招待されています。名前を入れて入室してください。"
          : "2人で同じ合言葉を入れると、同じ部屋に入ります。ログインは不要です。"}</p>
        {message && <p className="title-screen__notice title-screen__notice--error" role="alert">{message}</p>}
        <label className="versus-field">
          <span>合言葉</span>
          <input value={passphrase} maxLength={MAX_PASSPHRASE_LENGTH} autoComplete="off" autoCapitalize="none" spellCheck={false}
            aria-describedby={`${id}-hint`} onChange={(event) => { setPassphrase(event.currentTarget.value); setProblem(null); }} />
        </label>
        <p id={`${id}-hint`} className="versus-field__hint">
          {MIN_PASSPHRASE_LENGTH}文字以上。合言葉を知っている人は入室できるので、ほかの人に当てられにくい言葉にしてください。
        </p>
        <label className="versus-field">
          <span>あなたの名前（{MAX_NAME_LENGTH}文字まで）</span>
          <input value={name} maxLength={MAX_NAME_LENGTH} autoComplete="nickname"
            onChange={(event) => { setName(event.currentTarget.value); setProblem(null); }} />
        </label>
        <div className="versus-card__actions">
          <button type="submit" className="button-primary">入室する</button>
          <button type="button" onClick={onBack}>タイトルへ戻る</button>
        </div>
      </form>
    </main>
  );
}
