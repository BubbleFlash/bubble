import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { GAME_CATALOG_HELP_MAX_LENGTH, type GameCatalogHelp, type GameCatalogResponse, type GameLink, type GameLinkInput } from "@commune/shared";
import { api } from "../lib/api";
import { gameCatalogKey, useGameCatalog } from "../lib/games";
import { useImageDraft } from "../hooks/useImageDraft";
import AssetImage from "./AssetImage";

function GameForm({ game, disabled, onSave, onCancel }: {
  game?: GameLink;
  disabled: boolean;
  onSave: (input: GameLinkInput) => Promise<void>;
  onCancel: () => void;
}) {
  const [logoUrl, setLogoUrl] = useState(game?.logoUrl?.startsWith("https://") ? game.logoUrl : "");
  const [removeLogo, setRemoveLogo] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const draft = useImageDraft(false, 1);
  const file = draft.images[0];
  const existingLogo = !removeLogo && !file && game?.logoUrl;
  useEffect(() => { if (game) nameInput.current?.focus(); }, [game]);
  return (
    <form className="site-content-editor" onSubmit={(event) => {
      event.preventDefault();
      if (disabled || !draft.ready) return;
      const form = event.currentTarget;
      const data = new FormData(form);
      void onSave({
        name: String(data.get("name") ?? "").trim(),
        url: String(data.get("url") ?? "").trim(),
        logoUrl: file?.url ?? (logoUrl.trim() || (removeLogo ? null : undefined)),
      }).then(() => {
        if (game) return;
        form.reset();
        setLogoUrl("");
        draft.clear();
      }).catch(() => {
        // The parent displays the error. Keep the draft available for retry.
      });
    }}>
      <fieldset className="game-catalog-fields" disabled={disabled}>
        <label><span>Название игры</span><input ref={nameInput} name="name" defaultValue={game?.name} required maxLength={100} /></label>
        <label><span>Ссылка на игру</span><input name="url" type="url" defaultValue={game?.url} required maxLength={2048} /></label>
        <label>
          <span>HTTPS-ссылка на логотип (необязательно)</span>
          <input type="url" maxLength={2048} value={logoUrl} disabled={Boolean(file)} onChange={(event) => {
            setLogoUrl(event.target.value);
            setRemoveLogo(!event.target.value);
          }} />
        </label>
        <label>
          <span>Загрузить логотип</span>
          <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" onChange={(event) => {
            const selected = event.target.files?.[0];
            event.target.value = "";
            if (!selected) return;
            draft.clear();
            draft.add([selected]);
          }} />
        </label>
        {file && (
          <div className="row">
            <img className="game-catalog-logo" src={file.preview} width={64} height={64} alt="Новый логотип" />
            {file.pending && <span role="status">Загрузка…</span>}
            <button type="button" className="btn btn-outline" onClick={() => draft.clear()}>Убрать выбранный файл</button>
          </div>
        )}
        {existingLogo && (
          <div className="row">
            <AssetImage className="game-catalog-logo" src={existingLogo} width={64} height={64} alt="Логотип" referrerPolicy="no-referrer" />
            <button type="button" className="btn btn-outline" onClick={() => { setLogoUrl(""); setRemoveLogo(true); }}>Убрать логотип</button>
          </div>
        )}
        {(draft.error || file?.error) && <p className="error" role="alert">{draft.error ?? file?.error}</p>}
        {file?.error && <button type="button" className="btn btn-outline" onClick={() => draft.retry(file)}>Повторить загрузку</button>}
        <div className="row">
          <button className="btn" disabled={!draft.ready}>{game ? "Сохранить изменения" : "Добавить игру"}</button>
          {game && <button type="button" className="btn btn-outline" onClick={onCancel}>Отмена</button>}
        </div>
      </fieldset>
    </form>
  );
}

type CatalogChange = { input: GameLinkInput; id?: string } | { id: string; remove: true };

function GameHelpForm({ helpText }: GameCatalogHelp) {
  const cache = useQueryClient();
  const [draft, setDraft] = useState<string>();
  const save = useMutation({
    mutationFn: (text: string) => api<GameCatalogHelp>("/moderation/games/help", { method: "PUT", body: { helpText: text } }),
    onSuccess: async (saved) => {
      await cache.cancelQueries({ queryKey: gameCatalogKey });
      cache.setQueryData<GameCatalogResponse>(gameCatalogKey, (catalog) => catalog && { ...catalog, ...saved });
      setDraft(undefined);
      await cache.invalidateQueries({ queryKey: gameCatalogKey });
    },
  });
  const text = draft ?? helpText;
  return (
    <form className="site-content-editor" onSubmit={(event) => {
      event.preventDefault();
      save.mutate(text.trim());
    }}>
      <label>
        <span>Текст справки раздела</span>
        <textarea rows={7} maxLength={GAME_CATALOG_HELP_MAX_LENGTH} required value={text} disabled={save.isPending}
          onChange={(event) => { setDraft(event.target.value); save.reset(); }} />
      </label>
      <button className="btn" disabled={save.isPending || !text.trim() || text.trim() === helpText}>Сохранить справку</button>
      {save.isError && <p className="error" role="alert">{save.error.message}</p>}
      {save.isSuccess && <p role="status">Справка сохранена.</p>}
    </form>
  );
}

export default function GameCatalogSettings() {
  const games = useGameCatalog();
  const cache = useQueryClient();
  const [editing, setEditing] = useState<GameLink>();
  const save = useMutation({
    mutationFn: async (change: CatalogChange) => {
      const path = change.id ? "/moderation/games/" + change.id : "/moderation/games";
      if ("remove" in change) {
        await api(path, { method: "DELETE" });
        return "Игра удалена.";
      }
      await api<GameLink>(path, { method: change.id ? "PATCH" : "POST", body: change.input });
      return change.id ? "Изменения сохранены." : "Игра добавлена.";
    },
    onSuccess: (_message, change) => {
      if (change.id === editing?.id) setEditing(undefined);
      return cache.invalidateQueries({ queryKey: gameCatalogKey });
    },
  });

  return (
    <section className="card moderation-action">
      <h2>Каталог игр</h2>
      {games.data && <GameHelpForm helpText={games.data.helpText} />}
      <GameForm key={editing?.id ?? "new"} game={editing} disabled={save.isPending}
        onSave={async (input) => { await save.mutateAsync({ id: editing?.id, input }); }}
        onCancel={() => { setEditing(undefined); save.reset(); }} />
      {save.isError && <p role="alert" className="error">{save.error.message}</p>}
      {save.isSuccess && <p role="status">{save.data}</p>}
      {games.isPending && <p role="status">Загрузка списка игр…</p>}
      {games.isError && <p role="alert" className="error">Не удалось загрузить список игр.</p>}
      {games.data?.items.length === 0 && <p>В каталоге пока нет игр.</p>}
      {!!games.data?.items.length && (
        <ul className="game-catalog-list">
          {games.data.items.map((game) => (
            <li key={game.id}>
              <span>{game.name}</span>
              <div className="row">
                <button type="button" className="btn btn-outline" aria-label={`Редактировать «${game.name}»`} disabled={save.isPending}
                  onClick={() => { setEditing(game); save.reset(); }}>Редактировать</button>
                <button type="button" className="btn btn-outline" aria-label={`Удалить «${game.name}»`} disabled={save.isPending}
                  onClick={() => {
                    if (window.confirm(`Удалить игру «${game.name}» из каталога?`)) save.mutate({ id: game.id, remove: true });
                  }}>Удалить</button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
