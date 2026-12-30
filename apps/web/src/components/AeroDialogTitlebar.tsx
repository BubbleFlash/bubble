type Props = {
  title: string;
  titleId: string;
  closeLabel: string;
  closeDisabled?: boolean;
  onClose: () => void;
  help?: { label: string; onClick: () => void };
};

export default function AeroDialogTitlebar({ title, titleId, closeLabel, closeDisabled, onClose, help }: Props) {
  return (
    <header className="aero-dialog-frame__titlebar">
      <h2 id={titleId}>{title}</h2>
      <span className="aero-window-controls aero-dialog-frame__controls">
        {help && (
          <span className="aero-window-control aero-dialog-frame__help">
            <button type="button" onClick={event => {
              // WebKit does not focus a clicked button before opening the dialog.
              event.currentTarget.focus({ preventScroll: true });
              help.onClick();
            }} aria-haspopup="dialog" aria-label={help.label} title={help.label}>?</button>
          </span>
        )}
        <span className="aero-window-control aero-window-close">
          <button type="button" onClick={onClose} disabled={closeDisabled} aria-label={closeLabel} title="Закрыть">
            <i className="aero-control-close" aria-hidden="true" />
          </button>
        </span>
      </span>
    </header>
  );
}
