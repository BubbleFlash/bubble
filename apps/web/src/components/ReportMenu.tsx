import { useEffect, useId, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "react-router-dom";
import type { AvatarFrame, ReportReason } from "@commune/shared";
import { api } from "../lib/api";
import { useAuth } from "../store/auth";
import Avatar from "./Avatar";
import NavigationIcon from "./NavigationIcon";
import FeedPinButton from "./FeedPinButton";
import { REASON_LABELS } from "./ReportForm";

type Report = {
  _id: string;
  kind: "post" | "comment" | "wallpaper" | "frame";
  reason: ReportReason;
  createdAt: string;
  post?: string;
  canPinPost?: boolean;
  reporter?: { username: string; displayName?: string; avatarUrl?: string | null; avatarFrame?: AvatarFrame | null };
  author?: { username: string; displayName?: string };
  target?: { content?: string; name?: string };
  snapshot?: { content?: string };
};
type Reports = { items: Report[]; nextCursor: string | null };

export default function ReportMenu() {
  const { user, confirmed } = useAuth();
  const location = useLocation();
  const [openedAt, setOpenedAt] = useState<typeof location | null>(null);
  const open = openedAt === location;
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const reports = useQuery({
    queryKey: ["moderation", "reports", "all", "open", undefined],
    queryFn: () => api<Reports>("/moderation/reports?kind=all&status=open"),
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
  });
  const review = useQuery({
    queryKey: ["moderation", "review-count", user?.id, user?.role],
    queryFn: ({ signal }) => api<{ count: number }>("/moderation/review-count", { signal }),
    enabled: confirmed && (user?.role === "admin" || user?.role === "moderator"),
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
  });
  useEffect(() => {
    if (openedAt && !open) setOpenedAt(null);
  }, [open, openedAt]);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpenedAt(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      setOpenedAt(null);
      if (root.current?.contains(document.activeElement)) button.current?.focus();
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  const count = reports.data?.items.length ?? 0;
  const reviewCount = review.data?.count ?? 0;
  const total = count + reviewCount;
  const badge = total > 99 ? "99+" : reports.data?.nextCursor ? `${total}+` : total;
  const description = [count > 0 && `Открытых жалоб: ${reports.data?.nextCursor ? "более 30" : count}`,
    reviewCount > 0 && `Материалов на проверке: ${reviewCount}`].filter(Boolean).join(". ");
  return <div className="notification-menu" ref={root} onBlur={(event) => {
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpenedAt(null);
  }}>
    <button type="button" ref={button} className="icon-btn" aria-label="Жалобы пользователей"
      aria-description={description || undefined}
      aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={() => { if (open) setOpenedAt(null); else { setOpenedAt(location); void reports.refetch(); if (confirmed) void review.refetch(); } }}>
      <NavigationIcon name="flag" size={22} />
      {total > 0 && <span aria-hidden="true" className="badge">{badge}</span>}
    </button>
    {open && <section className="notification-popup" id={id} aria-label="Последние жалобы">
      {reviewCount > 0 && <Link className="notification-popup-link" to="/moderation?tab=review" onClick={() => setOpenedAt(null)}>
        Материалы на проверке · {reviewCount}
      </Link>}
      <div className="notification-filter"><strong>Открытые жалобы</strong></div>
      <div className="notification-list notification-list-compact report-popup-list">
        {reports.isLoading && <p role="status">Загрузка…</p>}
        {reports.isError && <p className="error" role="alert">{reports.error.message} <button type="button" className="link-btn" onClick={() => void reports.refetch()}>Повторить</button></p>}
        {reports.isSuccess && count === 0 && <p className="muted">Открытых жалоб нет.</p>}
        {reports.data?.items.map((report) => <div className="feed-pin-preview" key={report.kind + report._id}><Link className="notification report-popup-item"
          to={`/moderation?report=${report._id}&kind=${report.kind}`} onClick={() => setOpenedAt(null)}>
          {report.reporter && <Avatar username={report.reporter.username} displayName={report.reporter.displayName} url={report.reporter.avatarUrl} frame={report.reporter.avatarFrame} size={32} trackOnline />}
          <span><strong>{REASON_LABELS[report.reason]}</strong><br />
            {report.kind === "post" ? "Запись" : report.kind === "comment" ? "Комментарий" : report.kind === "frame" ? "Рамка аватара" : "Фон"} · {report.reporter?.displayName || report.reporter?.username || "Аккаунт удалён"}
            {report.author && <> → {report.author.displayName || report.author.username}</>}
            {(report.target?.content || report.target?.name || report.snapshot?.content) && <span className="report-popup-preview">{report.target?.content || report.target?.name || report.snapshot?.content}</span>}
          </span>
          <time className="muted" dateTime={report.createdAt}>{new Date(report.createdAt).toLocaleDateString("ru-RU")}</time>
        </Link>{report.canPinPost && report.post && <FeedPinButton postId={report.post} />}</div>)}
      </div>
      <Link className="notification-popup-link" to="/moderation" onClick={() => setOpenedAt(null)}>Открыть все жалобы</Link>
    </section>}
  </div>;
}
