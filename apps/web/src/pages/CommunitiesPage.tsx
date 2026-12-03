import { useMemo, useState } from "react";
import { RowsSkeleton } from "../components/Skeleton";
import type { FormEvent } from "react";
import { pluralRu } from "../lib/plural";
import { Link, useNavigate } from "react-router-dom";
import { createCommunitySchema } from "@commune/shared";
import { useCommunityDirectory, useCreateCommunity } from "../hooks/useCommunities";
import { useLoadMoreOnVisible } from "../hooks/useInfiniteScroll";
import Avatar from "../components/Avatar";

export default function CommunitiesPage() {
  const navigate = useNavigate();
  const [tab, setTab] = useState<"all" | "subscriptions" | "owned">("subscriptions");
  const [q, setQ] = useState("");
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ slug: "", name: "", description: "" });
  const [error, setError] = useState<string | null>(null);

  const search = q.trim();
  const create = useCreateCommunity();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const parsed = createCommunitySchema.safeParse(form);
    if (!parsed.success) {
      setError("Проверьте введённые данные");
      return;
    }
    create.mutate(parsed.data, {
      onSuccess: (c) => navigate(`/c/${c.slug}`),
      onError: (err) => setError(err.message),
    });
  };

  const set = (key: keyof typeof form) => (value: string) =>
    setForm((f) => ({ ...f, [key]: value }));

  return (
    <>
      <div className="row between">
        <h1 className="search-title">Группы</h1>
        <button className="btn" onClick={() => setCreating((c) => !c)}>
          {creating ? "Отмена" : "Создать группу"}
        </button>
      </div>

      {creating && (
        <form className="card auth" onSubmit={submit}>
          <label>

            Имя
            <input value={form.name} onChange={(e) => set("name")(e.target.value)} maxLength={48} />
          </label>
          <label>

            Адрес (буквы, цифры, подчёркивания)
            <input
              value={form.slug}
              onChange={(e) => set("slug")(e.target.value.toLowerCase())}
              maxLength={24}
              placeholder="например, typescript"
            />
          </label>
          <label>

            Описание
            <textarea
              value={form.description}
              onChange={(e) => set("description")(e.target.value)}
              maxLength={280}
              rows={3}
            />
          </label>
          {error && <p className="error">{error}</p>}
          <button className="btn block" disabled={create.isPending}>
            {create.isPending ? "Создание…" : "Создать группу"}
          </button>
        </form>
      )}

      <input
        className="community-search"
        type="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Найти группу"
        aria-label="Найти группу"
        maxLength={30}
      />

      <div className="tabs feed-tabs" role="tablist" aria-label="Группы">
        {(["all", "subscriptions", "owned"] as const).map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            className={`tab ${tab === t ? "active" : ""}`}
            onClick={() => setTab(t)}
          >
            {t === "all" ? "Все группы" : t === "subscriptions" ? "Подписки" : "Мои"}
          </button>
        ))}
      </div>

      <CommunityResults key={`${tab}:${search}`} tab={tab} search={search} />
    </>
  );
}

function CommunityResults({ tab, search }: { tab: "all" | "subscriptions" | "owned"; search: string }) {
  const list = useCommunityDirectory(search, tab);
  const groups = useMemo(() => Array.from(new Map(
    list.data?.pages.flatMap((page) => page.items.map((group) => [group.id, group] as const)),
  ).values()), [list.data]);
  const loadMore = () => void list.fetchNextPage({ cancelRefetch: false });
  const sentinel = useLoadMoreOnVisible(loadMore, list.hasNextPage && !list.isFetching && !list.isError);

  return (
    <>
      {list.isLoading && <RowsSkeleton count={5} avatar={40} card />}
      {list.isError && <p className="error center" role="alert">{list.error.message}</p>}
      {list.isLoadingError && <button type="button" className="btn btn-ghost block" onClick={() => void list.refetch()}>Повторить загрузку</button>}
      {list.isSuccess && groups.length === 0 && (
        <p className="muted center">
          {tab === "subscriptions" ? "Вы пока не вступили ни в одну группу." : tab === "owned" ? "У вас пока нет групп." : "Группы не найдены."}
        </p>
      )}
      {groups.map((c) => (
        <Link key={c.id} to={`/c/${c.slug}`} className="card person community-result">
          <Avatar username={c.slug} displayName={c.name} url={c.avatarUrl} size={40} preview />
          <div className="community-name">
            <strong>{c.name}</strong>
            <p className="muted">
              {c.memberCount} {pluralRu(c.memberCount, "участник", "участника", "участников")}
            </p>
          </div>
        </Link>
      ))}
      {list.hasNextPage && <div ref={sentinel} aria-hidden="true" />}
      {list.hasNextPage && (
        <button type="button" className="btn btn-ghost block" disabled={list.isFetching} onClick={loadMore}>
          {list.isFetchingNextPage ? "Загрузка…" : list.isFetchNextPageError ? "Повторить загрузку" : "Показать ещё"}
        </button>
      )}
    </>
  );
}
