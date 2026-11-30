import { useEffect, useState } from "react";
import { PROGRESS_EVENT, readAcademyProgress, toggleLessonComplete } from "../../lib/academy";
import "./academy.css";

interface Props {
  lessonKey: string;
}

export default function LessonCompleteButton({ lessonKey }: Props) {
  const [done, setDone] = useState(false);

  useEffect(() => {
    const sync = () => {
      setDone(readAcademyProgress().completedLessons.includes(lessonKey));
    };
    sync();
    window.addEventListener(PROGRESS_EVENT, sync);
    return () => window.removeEventListener(PROGRESS_EVENT, sync);
  }, [lessonKey]);

  return (
    <div className="acad-complete-row">
      <button
        type="button"
        className="acad-complete-btn"
        aria-pressed={done}
        onClick={() => {
          window.getSelection()?.removeAllRanges();
          const next = toggleLessonComplete(lessonKey);
          setDone(next.completedLessons.includes(lessonKey));
        }}
      >
        {done ? "Completed ✓" : "Mark lesson complete"}
      </button>
      <span className="acad-complete-hint">
        Saved locally in your browser for your progress checklist on <a href="/learn/">/learn</a>.
      </span>
    </div>
  );
}
