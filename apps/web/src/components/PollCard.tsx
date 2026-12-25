import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { PollDTO, InteractionDenial } from "@commune/shared";
import { usePollVote, pollPath, type PollTarget } from "../hooks/usePollVote";
import { showInteractionDenial } from "../lib/api";
import { useAuth } from "../store/auth";
import AeroProgress from "./AeroProgress";
import Icon from "./Icon";
import PollVotersDialog from "./PollVotersDialog";

const formatPercent = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });
const plural = new Intl.PluralRules("ru");
const voteCount = (count: number) => `${count} ${{ one: "голос", few: "голоса", many: "голосов", other: "голоса", zero: "голосов", two: "голоса" }[plural.select(count)]}`;

export default function PollCard({ poll, target, disabled = false, denial }: { poll: PollDTO; target: PollTarget; disabled?: boolean; denial?: InteractionDenial }) {
  const { user, confirmed } = useAuth();
  const qc = useQueryClient();
  const vote = usePollVote(target);
  const [choices, setChoices] = useState<number[]>([]);
  const [menu, setMenu] = useState(false);
  const [voters, setVoters] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const mine = poll.myVotes ?? (poll.myVote === null ? [] : [poll.myVote]);
  const closed = Boolean(poll.closed);
  useEffect(() => {
    if (!poll.closesAt || poll.closed) return;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
      const remaining = Date.parse(poll.closesAt!) - Date.now();
      if (remaining > 0) { timer = setTimeout(refresh, Math.min(remaining, 2147483647)); return; }
      for (const key of ["feed","post","search","thread","public"]) void qc.invalidateQueries({ queryKey: [key] });
      timer = setTimeout(refresh, 30_000);
    };
    refresh();
    return () => clearTimeout(timer);
  }, [poll.closesAt, poll.closed, qc]);
  useEffect(() => {
    if (!menu) return;
    const close = (e: PointerEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenu(false); };
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") setMenu(false); };
    document.addEventListener("pointerdown", close); document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", close); document.removeEventListener("keydown", escape); };
  }, [menu]);
  useEffect(() => { if (mine.length || closed) setChoices([]); }, [mine.length, closed]);
  const canInteract = Boolean(user && confirmed && !disabled);
  const canSelect = canInteract && !closed && mine.length === 0;
  const canCancel = canInteract && !closed && mine.length > 0 && poll.allowRevote !== false;
  const canClose = canInteract && !closed && poll.canClose;
  const canView = canInteract && Boolean(poll.canViewVoters);
  useEffect(() => { if (!canView) setVoters(false); }, [canView]);
  const hasActions = canCancel || canClose || canView;
  const visible = poll.resultsVisible !== false && poll.totalVotes !== undefined;
  const privateResults = visible && !closed && poll.resultsVisibility === "afterClose";
  const select = (i: number) => {
    if (denial) { showInteractionDenial(denial); return; }
    if (poll.canVote === false) return;
    if (poll.multiple) setChoices(current => current.includes(i) ? current.filter(n => n !== i) : [...current, i]);
    else vote.mutate({ options: [i] });
  };
  return <><section className="poll-card" aria-label="Опрос" onContextMenu={event => { if (hasActions) { event.preventDefault(); event.stopPropagation(); setMenu(true); } }}>
    <div className="poll-card__head">
      <strong className="poll-card__question"><Icon name="chart" size={17} /> {poll.question}</strong>
      {hasActions && <div ref={menuRef} className="poll-card__menu">
        <button className="btn btn-ghost" type="button" aria-label="Действия с опросом" aria-expanded={menu} onClick={() => setMenu(!menu)}>⋯</button>
        {menu && <div role="group" className="poll-card__menu-items">
          {canCancel && <button type="button" disabled={vote.isPending} onClick={() => { setMenu(false); if (denial) showInteractionDenial(denial); else vote.mutate("cancel"); }}>Отменить голос</button>}
          {canClose && <button type="button" disabled={vote.isPending} onClick={() => { setMenu(false); if (window.confirm("Завершить опрос?")) vote.mutate("close"); }}>Завершить опрос</button>}
          {canView && <button type="button" aria-haspopup="dialog" onClick={() => { setMenu(false); setVoters(true); }}>Посмотреть голоса</button>}
        </div>}
      </div>}
    </div>
    <small className="muted">{poll.anonymous === false ? "Открытый опрос" : "Анонимный опрос"}{poll.multiple ? " · Несколько ответов" : ""}{closed ? " · Завершён" : poll.closesAt ? ` · До ${new Date(poll.closesAt).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short", hourCycle: "h23" })}` : ""}</small>
    <div className="poll-card__options">
      {poll.options.map((option, i) => {
        const selected = mine.includes(i) || choices.includes(i);
        const percent = option.percent === undefined ? "" : `${formatPercent.format(option.percent)}%`;
        const contents = <>
          <span className="poll-card__choice">
            <span className="poll-card__option-label"><span>{option.text}</span>{selected && <Icon name="check" size={16} />}</span>
            {visible && <span className="poll-card__stats">{voteCount(option.votes ?? 0)} · {percent}</span>}
          </span>
          {visible && <AeroProgress label={option.text} value={option.percent ?? 0} valueText={percent} />}
        </>;
        return canInteract ? <button key={i} className="poll-card__option" type="button" data-selected={selected || undefined} aria-pressed={selected} disabled={!canSelect || vote.isPending} onClick={() => select(i)}>{contents}</button>
          : <div key={i} className="poll-card__option" data-selected={selected || undefined}>{contents}</div>;
      })}
    </div>
    {poll.multiple && canSelect && <button className="btn" type="button" disabled={!choices.length || vote.isPending} onClick={() => denial ? showInteractionDenial(denial) : vote.mutate({ options: choices })}>Проголосовать</button>}
    {visible ? <small className="muted" aria-live="polite">{voteCount(poll.totalVotes ?? 0)}{privateResults && " · До завершения результаты видите только вы"}</small> : <small className="muted">Результаты {poll.resultsVisibility === "afterClose" ? "после завершения" : "после голосования"}</small>}
    {vote.isError && <p className="error small" role="alert">{vote.error.message}</p>}
  </section>
  {voters && canView && user && <PollVotersDialog key={`${user.id}:${pollPath(target)}`} target={target} poll={poll} userId={user.id} onClose={() => {
    setVoters(false);
    menuRef.current?.querySelector("button")?.focus({ preventScroll: true });
  }} />}
  </>;
}
