import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { displayNameOf, type Page, type PollDTO, type PollVoterDTO } from "@commune/shared";
import { pollPath, type PollTarget } from "../hooks/usePollVote";
import { useDialogBackdrop } from "../hooks/useDialogBackdrop";
import { api, withQuery } from "../lib/api";
import AeroDialogTitlebar from "./AeroDialogTitlebar";
import Avatar from "./Avatar";

export default function PollVotersDialog({ target, poll, userId, onClose }: {
  target: PollTarget;
  poll: PollDTO;
  userId: string;
  onClose: () => void;
}) {
  const [option, setOption] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);
  const titleId = useId();
  const panelId = useId();
  const close = () => {
    dialog.current?.close();
    onClose();
  };
  const backdrop = useDialogBackdrop(close);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    tabs.current[0]?.focus({ preventScroll: true });
    return () => element.close();
  }, []);
  const path = pollPath(target);
  const query = useInfiniteQuery({
    queryKey: ["poll-voters", path, userId, option],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => api<Page<PollVoterDTO>>(withQuery(path + "/voters", { option: String(option), after: pageParam }), { signal }),
    getNextPageParam: last => last.nextCursor ?? undefined,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: "always",
  });
  const voters = [...new Map(query.data?.pages.flatMap(page => page.items).map(voter => [voter.id, voter]) ?? []).values()];

  return createPortal(<dialog ref={dialog} className="aero-dialog-frame poll-voters-dialog" aria-labelledby={titleId}
    {...backdrop}
    onPointerDown={event => { event.stopPropagation(); backdrop.onPointerDown(event); }}
    onPointerUp={event => { event.stopPropagation(); backdrop.onPointerUp(event); }}
    onContextMenu={event => event.stopPropagation()}
    onKeyDown={event => event.stopPropagation()}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); close(); }}
  >
    <AeroDialogTitlebar title="Проголосовавшие" titleId={titleId} closeLabel="Закрыть список голосов" onClose={close} />
    <div className="aero-dialog-frame__body poll-voters-dialog__body">
      <strong className="poll-voters-dialog__question" title={poll.question}>{poll.question}</strong>
      <div className="tabs feed-tabs poll-voters-dialog__tabs" role="tablist" aria-label="Варианты ответа">
        {poll.options.map(({ text }, index) => <button key={index} ref={element => { tabs.current[index] = element; }} id={`${panelId}-tab-${index}`}
          className={index === option ? "tab active" : "tab"} role="tab" type="button" aria-selected={index === option}
          aria-controls={panelId} tabIndex={index === option ? 0 : -1} title={text}
          onClick={() => setOption(index)}
          onKeyDown={event => {
            const count = poll.options.length;
            let next: number;
            switch (event.key) {
              case "ArrowLeft": next = (index + count - 1) % count; break;
              case "ArrowRight": next = (index + 1) % count; break;
              case "Home": next = 0; break;
              case "End": next = count - 1; break;
              default: return;
            }
            event.preventDefault();
            setOption(next);
            tabs.current[next]?.focus();
          }}><span>{text}</span></button>)}
      </div>
      <div key={option} id={panelId} role="tabpanel" aria-labelledby={`${panelId}-tab-${option}`} tabIndex={0} className="poll-voters-dialog__panel">
        {query.isLoading && <p className="muted" role="status">Загрузка…</p>}
        {query.error ? <div role="alert" className="error">{query.error.message} <button type="button" className="btn btn-ghost" onClick={() => void query.refetch()}>Повторить</button></div> : <>
          {query.isSuccess && !voters.length && !query.hasNextPage && <p className="muted">За этот вариант пока никто не проголосовал.</p>}
          <ul className="poll-voters-dialog__grid">
            {voters.map(voter => <li key={voter.id}>
              <Link to={`/u/${encodeURIComponent(voter.username)}`} onClick={close}>
                <Avatar username={voter.username} displayName={voter.displayName} url={voter.avatarUrl} frame={voter.avatarFrame} size={64} />
                <span>{displayNameOf(voter)}</span>
              </Link>
            </li>)}
          </ul>
          {query.hasNextPage && <button className="btn btn-ghost poll-voters-dialog__more" type="button" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>{query.isFetchingNextPage ? "Загрузка…" : "Показать ещё"}</button>}
        </>}
      </div>
      <div className="poll-voters-dialog__actions"><button type="button" className="btn" onClick={close}>Закрыть</button></div>
    </div>
  </dialog>, document.querySelector(".aero-home .aero-window") ?? document.body);
}
