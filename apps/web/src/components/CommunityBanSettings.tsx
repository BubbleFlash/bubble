import { useState } from "react";
import { useMutation, useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import type { CommunityBanDTO, CommunityDTO, CommunityMemberDTO, Page, ProfileDTO } from "@commune/shared";
import { Link } from "react-router-dom";
import { api, withQuery } from "../lib/api";
import { refreshCommunity } from "../hooks/useCommunities";
export default function CommunityBanSettings({ community, target }: { community: CommunityDTO; target?: CommunityMemberDTO }) {
  const qc = useQueryClient();
  const base = `/communities/${community.slug}/bans`;
  const key = ["community-bans", community.slug];
  const [username, setUsername] = useState(target?.username ?? "");
  const [duration, setDuration] = useState("");
  const [reason, setReason] = useState("");
  const list = useInfiniteQuery({ queryKey: key, initialPageParam: undefined as string | undefined, queryFn: ({ pageParam, signal }) => api<Page<CommunityBanDTO>>(withQuery(base, { after: pageParam }), { signal }), getNextPageParam: page => page.nextCursor ?? undefined, refetchInterval: 30000 });
  const items = list.data?.pages.flatMap(page => page.items);
  const refresh = async () => { await Promise.all([qc.invalidateQueries({ queryKey: key }), refreshCommunity(qc, community.slug)]); };
  const ban = useMutation({
    mutationFn: async () => {
      const user = target && target.username === username.trim() ? target : await api<ProfileDTO>(`/users/${encodeURIComponent(username.trim().replace(/^@/,""))}`);
      return api<void>(base + "/" + user.id, { method: "PUT", body: { until: duration ? new Date(Date.now() + Number(duration) * 60000).toISOString() : null, reason } });
    },
    onSuccess: async () => { setUsername(""); setReason(""); await refresh(); },
  });
  const lift = useMutation({ mutationFn: (id: string) => api<void>(base + "/" + id, { method: "DELETE" }), onSuccess: refresh });
  return <section className="community-management__permissions">
    <form className="community-management__fields" onSubmit={event => { event.preventDefault(); if (username.trim() && window.confirm("Заблокировать пользователя в группе? Он будет исключён из участников.")) ban.mutate(); }}>
      <label>ID профиля<input className="aero-input" value={username} required onChange={event => setUsername(event.target.value)} placeholder="username" /></label>
      <label>Срок<select className="aero-input" value={duration} onChange={event => setDuration(event.target.value)}>
        <option value="">Бессрочно</option><option value="60">1 час</option><option value="1440">1 день</option><option value="10080">1 неделя</option><option value="43200">30 дней</option>
      </select></label>
      <label>Причина (необязательно)<textarea className="aero-input" value={reason} maxLength={300} onChange={event => setReason(event.target.value)} /></label>
      <button className="aero-button" disabled={ban.isPending || !username.trim()}>Забанить</button>
    </form>
    {ban.error && <p className="error">{ban.error.message}</p>}
    <h3>Активные баны</h3>
    {list.isPending && <p>Загрузка…</p>}{list.error && <p className="error">{list.error.message}</p>}
    {items?.length === 0 && <p className="muted">Список пуст.</p>}
    {items?.map(item => <div key={item.user.id} className="row">
      <Link to={`/u/${item.user.username}`}>{item.user.displayName || item.user.username}</Link>
      <span>{item.until ? new Date(item.until).toLocaleString("ru-RU") : "Бессрочно"}{item.reason ? " · " + item.reason : ""}</span>
      <button className="aero-button" type="button" disabled={lift.isPending} onClick={() => lift.mutate(item.user.id)}>Снять бан</button>
    </div>)}
    {list.hasNextPage && <button className="aero-button" type="button" onClick={() => void list.fetchNextPage()}>Ещё</button>}
    {lift.error && <p className="error">{lift.error.message}</p>}
  </section>;
}
