import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import type { Page } from "@commune/shared";
import { api, withQuery } from "../lib/api";
import { refreshInteractionQueries } from "../hooks/useInteraction";
type Blocked = { id: string; username: string; displayName?: string };
export default function BlockedUsersSettings() {
  const qc = useQueryClient();
  const list = useInfiniteQuery({ queryKey: ["blocked-users"], initialPageParam: undefined as string | undefined, queryFn: ({ pageParam, signal }) => api<Page<Blocked>>(withQuery("/users/me/blocks", { after: pageParam }), { signal }), getNextPageParam: page => page.nextCursor ?? undefined });
  const items = list.data?.pages.flatMap(page => page.items);
  const unblock = useMutation({ mutationFn: (username: string) => api(`/users/${encodeURIComponent(username)}/block`, { method: "DELETE" }), onSuccess: () => refreshInteractionQueries(qc) });
  return <section className="card"><h3>Заблокированные пользователи</h3>
    {list.isPending && <p>Загрузка…</p>}
    {list.isError && <p className="error">{list.error.message}</p>}
    {items?.length === 0 && <p className="muted">Список пуст.</p>}
    {items?.map(user => <div className="row" key={user.id}><Link to={`/u/${user.username}`}>{user.displayName || user.username}</Link><button className="btn btn-ghost" type="button" disabled={unblock.isPending} onClick={() => unblock.mutate(user.username)}>Разблокировать</button></div>)}
    {list.hasNextPage && <button className="btn btn-ghost" type="button" onClick={() => void list.fetchNextPage()}>Ещё</button>}
    {unblock.isError && <p className="error">{unblock.error.message}</p>}
  </section>;
}
