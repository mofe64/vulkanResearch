import { useEffect, useMemo, useState } from "react";
import { CONCEPT_CATEGORY_ORDER, type ConceptCategory } from "../../lib/academy";
import "./academy.css";

export interface ConceptItem {
  id: string;
  term: string;
  short: string;
  category: ConceptCategory;
  usedIn: { title: string; url: string; project: string }[];
}

interface Props {
  concepts: ConceptItem[];
}

export default function ConceptMap({ concepts }: Props) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<string>("All");
  const [hashId, setHashId] = useState("");

  useEffect(() => {
    const syncHash = () => setHashId(window.location.hash.replace(/^#/, ""));
    syncHash();
    window.addEventListener("hashchange", syncHash);
    return () => window.removeEventListener("hashchange", syncHash);
  }, []);

  const activeCategories = useMemo(
    () => CONCEPT_CATEGORY_ORDER.filter((cat) => concepts.some((c) => c.category === cat)),
    [concepts],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return concepts.filter((c) => {
      if (category !== "All" && c.category !== category) return false;
      if (!q) return true;
      return (
        c.term.toLowerCase().includes(q) ||
        c.short.toLowerCase().includes(q) ||
        c.category.toLowerCase().includes(q)
      );
    });
  }, [concepts, query, category]);

  return (
    <div>
      <div className="cm-controls">
        <input
          type="search"
          className="cm-search"
          placeholder="Search terms (e.g. deadband, IMU, language model)…"
          aria-label="Filter concepts"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="cm-pills" role="group" aria-label="Concept category filter">
          {["All", ...activeCategories].map((cat) => (
            <button
              key={cat}
              type="button"
              className="cm-pill"
              aria-pressed={category === cat}
              onClick={() => setCategory(cat)}
            >
              {cat}
            </button>
          ))}
        </div>
      </div>

      <p className="cm-count">
        Showing {filtered.length} of {concepts.length} concepts
      </p>

      <div className="cm-grid">
        {filtered.map((c) => (
          <article key={c.id} id={c.id} className={`cm-card ${hashId === c.id ? "is-highlighted" : ""}`}>
            <span className="cm-cat">{c.category}</span>
            <h2>{c.term}</h2>
            <p>{c.short}</p>
            {c.usedIn.length > 0 && (
              <div className="cm-links">
                <span>Used in:</span>
                {c.usedIn.map((u) => (
                  <a key={u.url} href={u.url}>
                    {u.title}
                  </a>
                ))}
              </div>
            )}
          </article>
        ))}
      </div>
    </div>
  );
}
