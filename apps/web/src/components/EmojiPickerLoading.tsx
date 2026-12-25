import { Sk } from "./Skeleton";

export default function EmojiPickerLoading({ id, onClose }: { id: string; onClose: () => void }) {
  return <section className="chat-emoji aero-panel chat-emoji--loading" id={id} aria-label="Панель эмодзи" aria-busy="true">
    <span className="sk-sr" role="status">Загрузка эмодзи</span>
    <header>
      <Sk className="chat-emoji__loading-search" h={32} />
      <button className="btn btn-ghost" type="button" onClick={onClose} aria-label="Закрыть эмодзи">×</button>
    </header>
    <nav className="chat-emoji__categories" aria-hidden="true">
      {Array.from({ length: 9 }, (_, index) => <span className="chat-emoji__loading-category" key={index}><Sk w={18} h={18} circle /></span>)}
    </nav>
    <div className="chat-emoji__results" aria-hidden="true">
      <Sk className="chat-emoji__loading-heading" w={124} h={12} />
      <div className="chat-emoji__grid">
        {Array.from({ length: 120 }, (_, index) => <span key={index} className="chat-emoji__loading-cell"><Sk w={20} h={20} circle /></span>)}
      </div>
    </div>
  </section>;
}
