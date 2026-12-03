import { useEffect, useId, useRef, useState } from "react";
import type { GameLink } from "@commune/shared";
import { useGameCatalog } from "../lib/games";
import { useDialogBackdrop } from "../hooks/useDialogBackdrop";
import AeroDialogTitlebar from "./AeroDialogTitlebar";
import AssetImage from "./AssetImage";
import Icon from "./Icon";

function GameLogo({ logoUrl }: Pick<GameLink, "logoUrl">) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="game-shortcut__logo" aria-hidden="true">
      {logoUrl && !failed
        ? <AssetImage src={logoUrl} alt="" width={64} height={64} referrerPolicy="no-referrer" onError={() => setFailed(true)} />
        : <Icon name="games" size={38} />}
    </span>
  );
}

export default function GameCatalogDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const helpDialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const helpTitleId = useId();
  const games = useGameCatalog();
  const dismiss = () => dialog.current?.close();
  const backdrop = useDialogBackdrop(dismiss);
  const dismissHelp = () => helpDialog.current?.close();
  const helpBackdrop = useDialogBackdrop(dismissHelp);

  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);

  return (<>
    <dialog ref={dialog} className="aero-dialog-frame game-catalog-dialog" aria-labelledby={titleId} onClose={onClose} {...backdrop}>
      <AeroDialogTitlebar title="Игры пользователей Bubble" titleId={titleId} closeLabel="Закрыть каталог игр" onClose={dismiss}
        help={{ label: "О разделе игр", onClick: () => helpDialog.current?.showModal() }} />
      <div className="aero-dialog-frame__body game-catalog-dialog__body">
        {games.isPending && <p role="status">Загрузка игр…</p>}
        {games.isError && (
          <div>
            <p className="error" role="alert">Не удалось загрузить каталог игр.</p>
            <button type="button" className="btn" onClick={() => void games.refetch()} disabled={games.isFetching}>Повторить</button>
          </div>
        )}
        {games.data?.items.length === 0 && <p>В каталоге пока нет игр.</p>}
        {!!games.data?.items.length && (
          <ul className="game-shortcuts">
            {games.data.items.map((game) => (
              <li key={game.id}>
                <a className="game-shortcut" href={game.url} target="_blank" rel="noopener noreferrer">
                  <GameLogo key={game.logoUrl} logoUrl={game.logoUrl} />
                  <span>{game.name}</span>
                </a>
              </li>
            ))}
          </ul>
        )}
      </div>
    </dialog>
    <dialog ref={helpDialog} className="aero-dialog-frame" aria-labelledby={helpTitleId} {...helpBackdrop}>
      <AeroDialogTitlebar title="О разделе игр" titleId={helpTitleId} closeLabel="Закрыть справку" onClose={dismissHelp} />
      <div className="aero-dialog-frame__body game-catalog-help__body" tabIndex={0} aria-label="Правила добавления игр" role="region">
        {games.data?.helpText && <p className="game-catalog-help__text">{games.data.helpText}</p>}
        {games.isPending && <p role="status">Загрузка справки…</p>}
        {!games.data?.helpText && games.isError && (
          <>
            <p className="error" role="alert">Не удалось загрузить справку.</p>
            <button type="button" className="btn" onClick={() => void games.refetch()} disabled={games.isFetching}>Повторить</button>
          </>
        )}
      </div>
    </dialog>
  </>);
}
