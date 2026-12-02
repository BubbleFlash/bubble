import Icon from "./Icon";
import { SEARCH_QUERY_MAX_LENGTH } from "@commune/shared";
import type { FormEvent } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";

/** Header search field. Submitting goes to /search?q=... */
export default function SearchBox() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const query = params.get("q") ?? "";

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const q = String(new FormData(e.currentTarget).get("q") ?? "").trim();
    if (q.length < 2) return;
    const alreadySearching = pathname === "/search";
    const type = alreadySearching && params.get("type") === "posts" ? "&type=posts" : "";
    navigate(`/search?q=${encodeURIComponent(q)}${type}`, { replace: alreadySearching && q === query });
  };

  return (
    <form className="search-box" role="search" onSubmit={submit}>
      <span className="search-field-icon"><Icon name="search" size={16} /></span>
      <input
        key={query}
        type="search"
        name="q"
        defaultValue={query}
        placeholder="Поиск людей и записей"
        aria-label="Поиск людей и записей"
        maxLength={SEARCH_QUERY_MAX_LENGTH}
      />
    </form>
  );
}
