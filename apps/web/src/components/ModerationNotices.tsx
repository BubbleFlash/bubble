import { restrictionText } from "../lib/api";
import { useOwnModerationNotices } from "../hooks/useModeration";

const warningDate = (time: string) => new Date(time).toLocaleString("ru-RU");

export default function ModerationNotices() {
  const notices = useOwnModerationNotices(true);
  const warnings = notices.data?.warnings ?? [];
  const latest = warnings[0];
  const publishing = notices.data?.publishing;
  return (
    <>
      {latest && (
        <div className="notice moderation-notices">
          <p role="status">Предупреждение · {latest.reason} · {warningDate(latest.time)}</p>
          {warnings.length > 1 && <details>
            <summary>Все предупреждения ({warnings.length})</summary>
            <ol>
              {warnings.map((warning) => <li key={warning._id}>
                {warning.reason} · <time dateTime={warning.time}>{warningDate(warning.time)}</time>
              </li>)}
            </ol>
          </details>}
        </div>
      )}
      {publishing && (
        <p className="notice" role="status">
          Публикации запрещены ·{" "}
          {restrictionText({ ...publishing, kind: "publishing" })}
        </p>
      )}
    </>
  );
}
