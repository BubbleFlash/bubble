import { createContext, useCallback, useContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useBeforeUnload, useBlocker } from "react-router-dom";
import { createPortal } from "react-dom";
import { useDialogBackdrop } from "../hooks/useDialogBackdrop";
import AeroDialogTitlebar from "./AeroDialogTitlebar";

// React Router supports a single blocker. Back should close the innermost editor first.
const NestedClose = createContext<{ current: (() => void) | null } | null>(null);

export function useNestedProfileClose(close: () => void) {
  const parent = useContext(NestedClose);
  useLayoutEffect(() => {
    if (!parent) return;
    parent.current = close;
    return () => { parent.current = null; };
  }, [parent, close]);
}

type Props = {
  title: string; className: string; busy: boolean; onClose: () => void;
};

export function ProfileFrame({ title, className, busy, onClose, children }: Props & { children: ReactNode }) {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const close = () => { if (!busy) onClose(); };
  const backdrop = useDialogBackdrop(close);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    element.querySelector<HTMLElement>('[aria-selected="true"], input, .profile-exit-actions button')?.focus({ preventScroll: true });
    return () => element.close();
  }, []);
  return createPortal(
    <dialog ref={dialog} className={"aero-dialog-frame profile-dialog " + className} aria-labelledby={titleId}
      {...backdrop} onCancel={event => {
        if (event.target !== event.currentTarget) return;
        event.stopPropagation();
        event.preventDefault();
        close();
      }}>
      <AeroDialogTitlebar title={title} titleId={titleId} closeLabel="Закрыть редактирование"
        onClose={close} closeDisabled={busy} />
      {children}
    </dialog>, document.querySelector(".aero-home .aero-window") ?? document.body);
}

export function ProfileExitPrompt({ stay, discard, save }: {
  stay: () => void; discard: () => void; save: () => void;
}) {
  return <ProfileFrame title="Несохранённые изменения" className="profile-exit" busy={false} onClose={stay}>
    <div className="aero-dialog-frame__body">
      <p>Сохранить изменения перед выходом?</p>
      <div className="profile-exit-actions">
        <button type="button" className="btn btn-ghost" onClick={stay}>Остаться</button>
        <button type="button" className="btn" onClick={discard}>Выйти без сохранения</button>
        <button type="button" className="btn btn-primary" onClick={save}>Сохранить</button>
      </div>
    </div>
  </ProfileFrame>;
}

export default function ProfileDialog({ dirty, save, children, ...frame }: Props & {
  dirty: boolean;
  save: () => Promise<boolean>;
  children: (cancel: () => void, submit: () => void) => ReactNode;
}) {
  const [leaving, setLeaving] = useState(false);
  const nested = useRef<(() => void) | null>(null);
  const blocker = useBlocker(useCallback(() => dirty || !!nested.current, [dirty]));
  useLayoutEffect(() => {
    if (blocker.state === "blocked" && nested.current) {
      blocker.reset();
      nested.current();
    }
  }, [blocker]);
  useBeforeUnload(useCallback(event => {
    if (dirty || nested.current) { event.preventDefault(); event.returnValue = ""; }
  }, [dirty]));
  const cancel = () => {
    if (frame.busy) return;
    if (dirty) setLeaving(true);
    else frame.onClose();
  };
  const stay = () => {
    setLeaving(false);
    if (blocker.state === "blocked") blocker.reset();
  };
  const finish = () => {
    if (blocker.state === "blocked") blocker.proceed();
    frame.onClose();
  };
  const submit = async () => {
    if (frame.busy) return;
    setLeaving(false);
    if (await save()) finish();
    else stay();
  };
  return <>
    <ProfileFrame {...frame} onClose={cancel}><NestedClose.Provider value={nested}>{children(cancel, submit)}</NestedClose.Provider></ProfileFrame>
    {!frame.busy && (leaving || (blocker.state === "blocked" && !nested.current)) &&
      <ProfileExitPrompt stay={stay} discard={finish} save={submit} />}
  </>;
}
