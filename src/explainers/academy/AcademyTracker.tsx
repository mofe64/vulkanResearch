import { useEffect, useState } from "react";
import {
  CHALLENGES,
  LEARNING_TRACKS,
  PROGRESS_EVENT,
  readAcademyProgress,
  resetAcademyProgress,
  type AcademyProgress,
} from "../../lib/academy";
import "./academy.css";

export interface LessonMeta {
  key: string; // "<project>/<slug>"
  title: string;
  projectName: string;
  url: string;
}

interface Props {
  lessons: LessonMeta[];
  conceptCount: number;
}

export default function AcademyTracker({ lessons, conceptCount }: Props) {
  const [progress, setProgress] = useState<AcademyProgress>({ completedLessons: [], completedChallenges: [] });
  const [activeTrack, setActiveTrack] = useState(LEARNING_TRACKS[0].id);

  useEffect(() => {
    const sync = () => setProgress(readAcademyProgress());
    sync();
    window.addEventListener(PROGRESS_EVENT, sync);
    return () => window.removeEventListener(PROGRESS_EVENT, sync);
  }, []);

  const byKey = new Map(lessons.map((l) => [l.key, l]));
  const totalLessons = lessons.length;
  const doneLessons = lessons.filter((l) => progress.completedLessons.includes(l.key)).length;
  const doneChallenges = CHALLENGES.filter((c) => progress.completedChallenges.includes(c.id)).length;
  const pct = totalLessons > 0 ? Math.round((doneLessons / totalLessons) * 100) : 0;

  const track = LEARNING_TRACKS.find((t) => t.id === activeTrack) ?? LEARNING_TRACKS[0];

  return (
    <section className="acad-tracker" aria-label="Academy progress and guided learning tracks">
      <div className="acad-top">
        <div className="acad-meter-wrap">
          <div className="acad-meter-head">
            <span>
              Your progress: <b>{doneLessons} / {totalLessons}</b> lessons ·{" "}
              <b>{doneChallenges} / {CHALLENGES.length}</b> lab challenges
            </span>
            {(doneLessons > 0 || doneChallenges > 0) && (
              <button
                type="button"
                className="acad-reset"
                onClick={() => setProgress(resetAcademyProgress())}
              >
                Reset progress
              </button>
            )}
          </div>
          <div className="acad-bar" aria-hidden="true">
            <div className="acad-bar-fill" style={{ width: `${pct}%` }} />
          </div>
        </div>

        <div className="acad-actions">
          <a className="acad-link-btn" href="/learn/concepts/">
            Browse {conceptCount} robotics concepts →
          </a>
        </div>
      </div>

      <div className="acad-tabs" role="tablist" aria-label="Guided learning paths">
        {LEARNING_TRACKS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={activeTrack === t.id}
            className="acad-tab"
            onClick={() => setActiveTrack(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      <p className="acad-track-note">{track.tagline}</p>

      <ol className="acad-track-list">
        {track.lessons.map((k, idx) => {
          const item = byKey.get(k);
          if (!item) return null;
          const isDone = progress.completedLessons.includes(k);
          return (
            <li key={k}>
              <a href={item.url} className={`acad-track-step ${isDone ? "is-done" : ""}`}>
                <span className="acad-step-meta">
                  <span>
                    {idx + 1}. {item.projectName}
                  </span>
                  {isDone && <span className="done">Done ✓</span>}
                </span>
                <span className="acad-step-title">{item.title}</span>
                <span className="acad-step-go">{isDone ? "Review →" : "Start →"}</span>
              </a>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
