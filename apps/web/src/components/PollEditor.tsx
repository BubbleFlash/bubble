import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { DEFAULT_POLL_RESULTS_VISIBILITY, POLL_MAX_OPTIONS, POLL_OPTION_MAX_LENGTH, POLL_QUESTION_MAX_LENGTH, pollInputSchema, type PollInput } from "@commune/shared";
import { useDialogBackdrop } from "../hooks/useDialogBackdrop";
import { pluralRu } from "../lib/plural";
import AeroDialogTitlebar from "./AeroDialogTitlebar";
import Icon from "./Icon";

type LocalDeadline = { date: string; time: string };
const pad = (value: number) => String(value).padStart(2, "0");

function localDeadline(date: Date): LocalDeadline {
  return {
    date: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    time: `${pad(date.getHours())}:${pad(date.getMinutes())}`,
  };
}

function toDeadline(value: LocalDeadline | undefined): string | undefined {
  if (!value?.date || !/^\d{1,2}:\d{1,2}$/.test(value.time)) return undefined;
  const [hour, minute] = value.time.split(":").map(Number);
  if (hour! > 23 || minute! > 59) return undefined;
  const time = `${pad(hour!)}:${pad(minute!)}`;
  const date = new Date(`${value.date}T${time}`);
  if (!Number.isFinite(date.getTime())) return undefined;
  const roundTrip = localDeadline(date);
  return roundTrip.date === value.date && roundTrip.time === time ? date.toISOString() : undefined;
}

const monthFormat = new Intl.DateTimeFormat("ru-RU", { month: "long", year: "numeric" });
const dateFormat = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", year: "numeric" });
const dayMonthFormat = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long" });
const shortDateFormat = new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric" });
const weekdays = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
const hours = Array.from({ length: 24 }, (_, i) => pad(i));
const minutes = Array.from({ length: 60 }, (_, i) => pad(i));

function availableTimes(date: string, now: number) {
  return hours.map(hour => minutes.filter(minute => {
    const instant = toDeadline({ date, time: hour + ":" + minute });
    return instant !== undefined && Date.parse(instant) > now;
  }));
}

function TimeField({ label, value, max, onChange, onStep }: {
  label: string;
  value: string;
  max: number;
  onChange: (value: string) => void;
  onStep: (direction: number) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const step = useRef(onStep);
  const gesture = useRef<{ id: number; y: number; moved: boolean }>();
  useEffect(() => { step.current = onStep; }, [onStep]);
  useEffect(() => {
    const element = input.current!;
    const wheel = (event: WheelEvent) => {
      if (!event.deltaY) return;
      event.preventDefault();
      step.current(event.deltaY < 0 ? 1 : -1);
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, []);
  return <input ref={input} className="aero-input poll-deadline__time-field" type="text" inputMode="numeric"
    aria-label={label} role="spinbutton" aria-valuemin={0} aria-valuemax={max}
    aria-valuenow={/^\d{1,2}$/.test(value) && Number(value) <= max ? Number(value) : undefined}
    value={value} maxLength={2}
    onChange={event => onChange(event.target.value.replace(/\D/g, "").slice(0, 2))}
    onBlur={() => { if (/^\d{1,2}$/.test(value) && Number(value) <= max) onChange(pad(Number(value))); }}
    onFocus={event => event.currentTarget.select()}
    onKeyDown={event => {
      if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        event.preventDefault();
        onStep(event.key === "ArrowUp" ? 1 : -1);
      }
    }}
    onPointerDown={event => {
      if (event.pointerType !== "touch") return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      gesture.current = { id: event.pointerId, y: event.clientY, moved: false };
    }}
    onPointerMove={event => {
      const current = gesture.current;
      if (!current || current.id !== event.pointerId) return;
      const count = Math.trunc((current.y - event.clientY) / 28);
      if (!count) return;
      current.y -= count * 28;
      current.moved = true;
      onStep(count);
    }}
    onPointerUp={event => {
      const current = gesture.current;
      gesture.current = undefined;
      if (current?.id === event.pointerId && !current.moved) event.currentTarget.focus();
    }}
    onPointerCancel={() => { gesture.current = undefined; }}
  />;
}

function DeadlinePicker({ value, onChange, now }: {
  value: LocalDeadline;
  onChange: (value: LocalDeadline) => void;
  now: number;
}) {
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [month, setMonth] = useState(() => new Date(value.date + "T12:00:00"));
  const calendar = useRef<HTMLDialogElement>(null);
  const calendarTitle = useId();
  const closeCalendar = () => { calendar.current?.close(); setCalendarOpen(false); };
  const calendarBackdrop = useDialogBackdrop(closeCalendar);
  useEffect(() => {
    if (!calendarOpen) return;
    const element = calendar.current!;
    element.showModal();
    return () => element.close();
  }, [calendarOpen]);
  const today = localDeadline(new Date(now)).date;
  const selectedDate = new Date(value.date + "T12:00:00");
  const dateLabel = selectedDate.getFullYear() === new Date(now).getFullYear() ? dayMonthFormat.format(selectedDate) : shortDateFormat.format(selectedDate);
  const first = new Date(month.getFullYear(), month.getMonth(), 1, 12);
  const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const offset = (first.getDay() + 6) % 7;
  const [hour, minute] = value.time.split(":") as [string, string];
  const available = useMemo(() => availableTimes(value.date, now), [value.date, now]);
  const dayAvailable = (date: string) => {
    if (date < today) return false;
    return date > today || (date === value.date ? available : availableTimes(date, now)).some(items => items.length);
  };
  function chooseDay(date: string) {
    const times = availableTimes(date, Date.now());
    const nextHour = hour !== "" && times[Number(hour)]?.length ? Number(hour) : times.findIndex(items => items.length);
    if (nextHour === -1) return;
    const validMinutes = times[nextHour]!;
    onChange({ date, time: pad(nextHour) + ":" + (validMinutes.includes(minute) ? minute : validMinutes[0]) });
    closeCalendar();
  }
  function changeTime(nextHour: string, nextMinute: string) {
    onChange({ ...value, time: nextHour + ":" + nextMinute });
  }
  function moveHours(direction: number) {
    const validHours = hours.filter((_, index) => available[index]?.length);
    if (!validHours.length) return;
    const sign = Math.sign(direction);
    const currentHour = Number(hour);
    let next = validHours.indexOf(pad(currentHour));
    if (next === -1) {
      next = sign > 0
        ? validHours.findIndex(item => Number(item) > currentHour)
        : validHours.map(Number).filter(item => item < currentHour).length - 1;
      if (next === -1) next = sign > 0 ? 0 : validHours.length - 1;
      direction -= sign;
    }
    const count = validHours.length;
    const nextHour = validHours[((next + direction) % count + count) % count]!;
    const validMinutes = available[Number(nextHour)]!;
    const currentMinute = pad(Number(minute));
    changeTime(nextHour, validMinutes.includes(currentMinute) ? currentMinute : validMinutes[0]!);
  }
  function moveMinutes(direction: number) {
    const valid = available.flatMap((items, h) => items.map(m => h * 60 + Number(m)));
    if (!valid.length) return;
    const current = Number(hour) * 60 + Number(minute);
    const target = ((current + direction * 10) % 1440 + 1440) % 1440;
    const next = direction > 0 ? valid.find(item => item >= target) ?? valid[0]! : valid.filter(item => item <= target).at(-1) ?? valid.at(-1)!;
    changeTime(pad(Math.floor(next / 60)), pad(next % 60));
  }
  return <div className="poll-editor__deadline">
    <div className="poll-deadline__date">
      <span>Дата</span>
      <button className="aero-button poll-deadline__date-button" type="button" aria-label="Выбрать дату" title={dateFormat.format(selectedDate)} aria-expanded={calendarOpen} onClick={() => {
        setMonth(new Date(value.date + "T12:00:00"));
        setCalendarOpen(true);
      }}>{dateLabel}<Icon name="chevron-down" size={16} /></button>
    </div>
    <div className="poll-deadline__time">
      <span>Время</span>
      <div className="poll-deadline__time-fields">
        <TimeField label="Часы" value={hour} max={23} onChange={item => changeTime(item, minute)} onStep={moveHours} />
        <span aria-hidden="true">:</span>
        <TimeField label="Минуты" value={minute} max={59} onChange={item => changeTime(hour, item)} onStep={moveMinutes} />
      </div>
    </div>
    {calendarOpen && <dialog ref={calendar} className="aero-dialog-frame poll-calendar-dialog" aria-labelledby={calendarTitle} {...calendarBackdrop} onCancel={event => {
      event.preventDefault();
      event.stopPropagation();
      closeCalendar();
    }}>
      <AeroDialogTitlebar title="Календарь" titleId={calendarTitle} closeLabel="Закрыть календарь" onClose={closeCalendar} />
      <section className="aero-dialog-frame__body poll-calendar">
      <div className="poll-calendar__header">
        <button className="btn btn-ghost" type="button" aria-label="Предыдущий месяц" disabled={localDeadline(first).date.slice(0, 7) <= today.slice(0, 7)} onClick={() => setMonth(new Date(first.getFullYear(), first.getMonth() - 1, 1, 12))}>‹</button>
        <strong aria-live="polite">{monthFormat.format(first)}</strong>
        <button className="btn btn-ghost" type="button" aria-label="Следующий месяц" onClick={() => setMonth(new Date(first.getFullYear(), first.getMonth() + 1, 1, 12))}>›</button>
      </div>
      <div className="poll-calendar__grid">
        {weekdays.map(day => <span className="muted" key={day}>{day}</span>)}
        {Array.from({ length: offset }, (_, i) => <span key={`blank-${i}`} />)}
        {Array.from({ length: days }, (_, i) => {
          const date = new Date(first.getFullYear(), first.getMonth(), i + 1, 12);
          const key = localDeadline(date).date;
          return <button className="btn btn-ghost" key={key} type="button" disabled={!dayAvailable(key)} aria-label={dateFormat.format(date)} aria-pressed={key === value.date} aria-current={key === today ? "date" : undefined} onClick={() => chooseDay(key)}>{i + 1}</button>;
        })}
        {Array.from({ length: 42 - offset - days }, (_, i) => <span key={`end-${i}`} aria-hidden="true" />)}
      </div>
      <div className="poll-calendar__actions"><button className="btn" type="button" onClick={closeCalendar}>Закрыть</button></div>
      </section>
    </dialog>}
    <small className={Date.parse(toDeadline(value) ?? "") > now ? "muted" : "error"}>{Date.parse(toDeadline(value) ?? "") > now ? "По вашему местному времени" : "Выберите будущую дату и время."}</small>
  </div>;
}

const deadlineFormat = new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeStyle: "short", hourCycle: "h23" });

function DeadlineDialog({ initial, now, onSave, onClose }: {
  initial?: LocalDeadline;
  now: number;
  onSave: (value: LocalDeadline | undefined) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(() => initial ?? localDeadline(new Date(Date.now() + 60 * 60_000)));
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const valid = Date.parse(toDeadline(draft) ?? "") > now;
  const close = () => { dialog.current?.close(); onClose(); };
  const backdrop = useDialogBackdrop(close);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  const save = (value: LocalDeadline | undefined) => {
    if (value && !(Date.parse(toDeadline(value) ?? "") > Date.now())) return;
    dialog.current?.close();
    onSave(value);
  };
  return <dialog ref={dialog} className="aero-dialog-frame poll-deadline-dialog" aria-labelledby={titleId} {...backdrop} onCancel={event => {
    event.preventDefault();
    event.stopPropagation();
    close();
  }}>
    <AeroDialogTitlebar title="Завершение опроса" titleId={titleId} closeLabel="Закрыть настройку завершения" onClose={close} />
    <div className="aero-dialog-frame__body poll-deadline-dialog__body">
      <DeadlinePicker value={draft} onChange={setDraft} now={now} />
      <div className="poll-deadline-dialog__actions">
        <button className="btn btn-ghost" type="button" onClick={() => save(undefined)}>Без срока</button>
        <div>
          <button className="btn btn-ghost" type="button" onClick={close}>Отмена</button>
          <button className="btn btn-primary" type="button" disabled={!valid} onClick={() => save(draft)}>Сохранить</button>
        </div>
      </div>
    </div>
  </dialog>;
}

export function PollAttachment({ value, onEdit, onRemove, disabled }: {
  value: PollInput;
  onEdit: () => void;
  onRemove: () => void;
  disabled: boolean;
}) {
  return <div className="poll-attachment" aria-label="Прикреплённый опрос">
    <Icon name="chart" size={22} />
    <div className="poll-attachment__info">
      <strong title={value.question}>{value.question}</strong>
      <small className="muted">Опрос · {value.options.length} {pluralRu(value.options.length, "вариант", "варианта", "вариантов")}</small>
      {value.closesAt && <small className="muted">До {new Date(value.closesAt).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short", hourCycle: "h23" })}</small>}
    </div>
    <button className="btn btn-ghost" type="button" aria-label="Редактировать опрос" title="Редактировать опрос" disabled={disabled} onClick={onEdit}><Icon name="pencil" size={18} /></button>
    <button className="btn btn-ghost" type="button" aria-label="Удалить опрос" title="Удалить опрос" disabled={disabled} onClick={onRemove}><Icon name="close" size={18} /></button>
  </div>;
}

export default function PollEditor({ initial, onSave, onClose }: {
  initial?: PollInput;
  onSave: (value: PollInput) => void;
  onClose: () => void;
}) {
  const [value, onChange] = useState<PollInput>(() => initial ?? { question: "", options: [""] });
  const [answers, setAnswers] = useState(() => {
    const options = initial?.options ?? [""];
    return [...options, ...(initial && options.length < POLL_MAX_OPTIONS ? [""] : [])].map((text, id) => ({ id, text }));
  });
  const nextAnswerId = useRef(answers.length);
  const [deadlineOpen, setDeadlineOpen] = useState(false);
  const [deadline, setDeadline] = useState<LocalDeadline | undefined>(() => {
    if (initial?.closesAt) return localDeadline(new Date(initial.closesAt));
    if (initial?.durationMinutes) return localDeadline(new Date(Date.now() + initial.durationMinutes * 60_000));
    return undefined;
  });
  const [now, setNow] = useState(() => Math.floor(Date.now() / 60_000) * 60_000);
  const timed = Boolean(deadline) || deadlineOpen;
  useEffect(() => {
    if (!timed) return;
    const timer = window.setInterval(() => setNow(Math.floor(Date.now() / 60_000) * 60_000), 1000);
    return () => window.clearInterval(timer);
  }, [timed]);
  const closesAt = toDeadline(deadline);
  const deadlineValid = !deadline || Boolean(closesAt && Date.parse(closesAt) > now);
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const question = useRef<HTMLInputElement>(null);
  const options = answers.map(answer => answer.text.trim()).filter(Boolean);
  const parsed = pollInputSchema.safeParse({ ...value, options, durationMinutes: undefined, closesAt, resultsVisibility: value.resultsVisibility === "afterClose" ? "afterClose" : DEFAULT_POLL_RESULTS_VISIBILITY });
  function updateAnswer(id: number, text: string) {
    const updated = answers.map(answer => answer.id === id ? { ...answer, text } : answer);
    if (updated.length < POLL_MAX_OPTIONS && updated.every(answer => answer.text.trim())) {
      updated.push({ id: nextAnswerId.current++, text: "" });
    }
    setAnswers(updated);
  }
  function removeEmptyAnswer(id: number) {
    setAnswers(current => current.length > 1 && current.at(-1)?.id !== id
      ? current.filter(answer => answer.id !== id || answer.text.trim()) : current);
  }
  function advanceOnEnter(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    const fields = Array.from(dialog.current?.querySelectorAll<HTMLInputElement>(".poll-editor__question input, .poll-editor__option input") ?? []);
    fields[fields.indexOf(event.currentTarget) + 1]?.focus();
  }
  function close() {
    dialog.current?.close();
    onClose();
  }
  const backdrop = useDialogBackdrop(close);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    question.current?.focus({ preventScroll: true });
    return () => element.close();
  }, []);
  return <dialog ref={dialog} className="aero-dialog-frame poll-dialog" aria-labelledby={titleId} {...backdrop} onCancel={(event) => {
    event.preventDefault();
    close();
  }}>
    <AeroDialogTitlebar title={initial ? "Редактирование опроса" : "Создание опроса"} titleId={titleId} closeLabel="Закрыть окно опроса" onClose={close} />
    <form className="aero-dialog-frame__body poll-dialog__body" onSubmit={(event) => {
      event.preventDefault();
      if (deadlineOpen) return;
      if (deadline && (!closesAt || Date.parse(closesAt) <= Date.now())) {
        // Refresh validation if the selected time passed while the dialog was open.
        setNow(Date.now());
        return;
      }
      if (parsed.success) {
        dialog.current?.close();
        onSave(parsed.data);
      }
    }}>
      <div className="poll-editor">
        <label className="poll-editor__question">Вопрос
          <input ref={question} className="aero-input" onKeyDown={advanceOnEnter} value={value.question} maxLength={POLL_QUESTION_MAX_LENGTH} onChange={(event) => onChange({ ...value, question: event.target.value })} />
        </label>
        <fieldset className="poll-editor__options">
          <legend>Варианты ответа</legend>
          {answers.map((answer, index) => <div key={answer.id} className="poll-editor__option">
            <input className="aero-input" aria-label={answer.text ? `Вариант ${index + 1}` : "Добавить ответ"} placeholder="Добавить ответ…" value={answer.text} maxLength={POLL_OPTION_MAX_LENGTH}
              onKeyDown={advanceOnEnter} onChange={event => updateAnswer(answer.id, event.target.value)} onBlur={() => removeEmptyAnswer(answer.id)} />
          </div>)}
          <small className="muted">{options.length} из {POLL_MAX_OPTIONS} вариантов</small>
        </fieldset>
        <fieldset className="poll-editor__settings">
          <legend>Настройки</legend>
          <label><input className="aero-checkbox" type="checkbox" checked={value.multiple ?? false} onChange={event => onChange({ ...value, multiple: event.target.checked })} /> Несколько ответов</label>
          <label><input className="aero-checkbox" type="checkbox" checked={value.anonymous ?? true} onChange={event => onChange({ ...value, anonymous: event.target.checked })} /> Анонимное голосование</label>
          <label><input className="aero-checkbox" type="checkbox" checked={value.allowRevote ?? true} onChange={event => onChange({ ...value, allowRevote: event.target.checked })} /> Разрешить отмену голоса</label>
          <button type="button" className="aero-button poll-editor__deadline-trigger" aria-haspopup="dialog" aria-label="Завершение опроса" onClick={() => { setNow(Date.now()); setDeadlineOpen(true); }}><span>Завершение</span><strong>{closesAt ? deadlineFormat.format(new Date(closesAt)) : "Без срока"}</strong><Icon name="chevron-down" size={16} /></button>
          {deadline && !deadlineValid && <small className="error">Выберите будущую дату завершения.</small>}
          <label><input className="aero-checkbox" type="checkbox" checked={value.resultsVisibility === "afterClose"} onChange={event => onChange({ ...value, resultsVisibility: event.target.checked ? "afterClose" : DEFAULT_POLL_RESULTS_VISIBILITY })} /> Скрыть результаты от участников до завершения</label>
        </fieldset>
        {!parsed.success && <small className="muted">Введите вопрос и минимум два варианта.</small>}
      </div>
      <div className="poll-dialog__actions">
        <button className="btn btn-ghost" type="button" onClick={close}>Отмена</button>
        <button className="btn" type="submit" disabled={!parsed.success || !deadlineValid}>{initial ? "Сохранить" : "Прикрепить опрос"}</button>
      </div>
    </form>
    {deadlineOpen && <DeadlineDialog initial={deadline} now={now} onSave={next => { setDeadline(next); setDeadlineOpen(false); }} onClose={() => setDeadlineOpen(false)} />}
  </dialog>;
}
