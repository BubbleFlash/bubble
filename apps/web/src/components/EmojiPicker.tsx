import { useEffect, useRef, useState } from "react";
import russianData from "emojibase-data/ru/compact.json";
import shortcodes from "emojibase-data/en/shortcodes/joypixels.json";
import { emojiOrder } from "../lib/emojiOrder";
import EmojiPickerLoading from "./EmojiPickerLoading";

const categories = [
  { id: "people", label: "Люди", icon: "😀" },
  { id: "nature", label: "Природа", icon: "🐻" },
  { id: "food", label: "Еда и напитки", icon: "🍔" },
  { id: "activity", label: "Виды деятельности", icon: "⚽" },
  { id: "travel", label: "Путешествия", icon: "🚗" },
  { id: "objects", label: "Объекты", icon: "💡" },
  { id: "symbols", label: "Символы", icon: "❤️" },
  { id: "flags", label: "Флаги", icon: "🏁" },
] as const;

const russian: Record<string, string> = {
  grinning: "улыбка", joy: "смех слезы", heart_eyes: "влюбленность", wink: "подмигивание",
  thinking_face: "размышление", cry: "грусть слезы", sob: "плач", sunglasses: "очки",
  "+1": "палец вверх лайк", "-1": "палец вниз", clap: "аплодисменты", wave: "привет пока",
  pray: "спасибо пожалуйста", muscle: "сила", cat: "кот кошка", dog: "собака",
  bear: "медведь", fox_face: "лиса", frog: "лягушка", butterfly: "бабочка",
  cherry_blossom: "цветок", rainbow: "радуга", ocean: "волна", sunny: "солнце",
  apple: "яблоко", strawberry: "клубника", lemon: "лимон", pizza: "пицца",
  hamburger: "бургер", sushi: "суши", cake: "торт", cookie: "печенье", coffee: "кофе",
  heart: "сердце любовь", blue_heart: "синее сердце", green_heart: "зеленое сердце",
  broken_heart: "разбитое сердце", sparkles: "блестки искры", star: "звезда",
  fire: "огонь", tada: "праздник", bubbles: "пузыри пузырь",
};

const normalize = (value: string) => value.toLocaleLowerCase("ru").replaceAll("ё", "е").replaceAll("\ufe0f", "");
const translations = new Map(russianData.map((item) => [normalize(item.unicode), item]));
const groups = categories.map((group) => ({
  ...group,
  entries: emojiOrder[group.id].trim().split(/\s+/).map((value) => {
    const item = translations.get(normalize(value));
    const label = item?.label ?? value;
    const codes = item && shortcodes[item.hexcode];
    const names = Array.isArray(codes) ? codes : [codes ?? ""];
    const terms = [value, label, ...(item?.tags ?? []), ...names, ...names.map((name) => russian[name])];
    return { value, label, search: normalize(terms.join(" ")).replaceAll("_", " ") };
  }),
}));
const emojiByValue = new Map(groups.flatMap((group) => group.entries.map((entry) => [normalize(entry.value), entry] as const)));

function readUsage(key: string): Record<string, number> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "{}");
    if (!value || typeof value !== "object") return {};
    return Object.fromEntries(Object.entries(value).filter(([emoji, count]) =>
      emojiByValue.has(normalize(emoji)) && Number.isSafeInteger(count) && count > 0)
      .map(([emoji, count]) => [normalize(emoji), count]));
  } catch {
    return {};
  }
}

export default function EmojiPicker({ id, userId, onSelect, onClose }: {
  id: string;
  userId: string;
  onSelect: (emoji: string) => boolean;
  onClose: () => void;
}) {
  const key = `bubble.emoji-usage.${userId}`;
  // Keep the same targets under the pointer until this picker is reopened.
  const [frequent] = useState(() => {
    const usage = readUsage(key);
    return Object.keys(usage).sort((a, b) => usage[b]! - usage[a]!).slice(0, 24)
      .map(value => emojiByValue.get(value)!);
  });
  const [active, setActive] = useState(frequent.length ? "frequent" : "people");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const search = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const sections = useRef(new Map<string, HTMLElement>());

  useEffect(() => {
    let active = true;
    const finish = () => { if (active) setLoading(false); };
    // A slow or unavailable web font must not block selection or hide the text.
    const timeout = window.setTimeout(finish, 3000);
    void document.fonts.load('24px "Bubble Emoji"', "😀©️").then(finish, finish);
    return () => { active = false; window.clearTimeout(timeout); };
  }, []);
  useEffect(() => {
    if (!loading && window.matchMedia("(pointer: fine)").matches) search.current?.focus({ preventScroll: true });
  }, [loading]);

  const terms = normalize(query.trim()).split(/[\s_]+/).filter(Boolean);
  const visibleGroups = groups.map((group) => ({
    ...group,
    entries: terms.length ? group.entries.filter((entry) => terms.every((term) => entry.search.includes(term))) : group.entries,
  })).filter((group) => group.entries.length > 0);

  const select = (emoji: string) => {
    if (!onSelect(emoji)) return;
    const code = normalize(emoji);
    const usage = readUsage(key);
    usage[code] = (usage[code] ?? 0) + 1;
    try { localStorage.setItem(key, JSON.stringify(usage)); } catch { /* Storage is optional. */ }
  };
  const scrollTo = (category: string) => {
    setQuery("");
    setActive(category);
    requestAnimationFrame(() => {
      const container = results.current;
      const target = sections.current.get(category);
      if (container && target) {
        const top = target.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
        const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        container.scrollTo({ top, behavior: reducedMotion ? "instant" : "smooth" });
      }
    });
  };
  const onScroll = () => {
    const container = results.current;
    if (!container || terms.length) return;
    let current = "people";
    for (const [category, section] of sections.current) {
      if (section.getBoundingClientRect().top <= container.getBoundingClientRect().top + 12) current = category;
    }
    setActive(current);
  };
  const renderEntries = (entries: typeof groups[number]["entries"]) => <div className="chat-emoji__grid">
    {entries.map((entry) => <button key={entry.value} type="button" className="btn btn-ghost" aria-label={entry.label} title={entry.label} onClick={() => select(entry.value)}>{entry.value}</button>)}
  </div>;

  if (loading) return <EmojiPickerLoading id={id} onClose={onClose} />;

  return (
    <section className="chat-emoji aero-panel" id={id} aria-label="Панель эмодзи">
      <header>
        <input ref={search} type="search" aria-label="Поиск эмодзи" placeholder="Поиск эмодзи" value={query} onChange={(event) => {
          setQuery(event.target.value);
          if (results.current) results.current.scrollTop = 0;
        }} />
        <button className="btn btn-ghost" type="button" onClick={onClose} aria-label="Закрыть эмодзи">×</button>
      </header>
      <nav className="chat-emoji__categories" aria-label="Категории эмодзи">
        <button type="button" className="btn btn-ghost" aria-label="Часто используемые" title="Часто используемые" aria-pressed={active === "frequent" && !terms.length} onClick={() => scrollTo("frequent")}>🕘</button>
        {groups.map((group) => <button type="button" className="btn btn-ghost" key={group.id} aria-label={group.label} title={group.label} aria-pressed={active === group.id && !terms.length} onClick={() => scrollTo(group.id)}>{group.icon}</button>)}
      </nav>
      <div ref={results} className="chat-emoji__results" aria-label="Эмодзи" onScroll={onScroll}>
        {!terms.length && <section ref={(node) => { if (node) sections.current.set("frequent", node); else sections.current.delete("frequent"); }}>
          <h3>Часто используемые</h3>
          {frequent.length ? renderEntries(frequent) : <p className="muted">Здесь появятся часто используемые эмодзи.</p>}
        </section>}
        {visibleGroups.map((group) => <section key={group.id} ref={(node) => { if (node) sections.current.set(group.id, node); else sections.current.delete(group.id); }}>
          <h3>{group.label}</h3>
          {renderEntries(group.entries)}
        </section>)}
        {!visibleGroups.length && <p className="muted" role="status">Эмодзи не найдены.</p>}
        <p className="chat-emoji__credit">Графика <a href="https://github.com/jdecked/twemoji" target="_blank" rel="noopener noreferrer">Twemoji</a> от Twitter, Inc. и участников, адаптирована для шрифта · <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a></p>
      </div>
    </section>
  );
}
