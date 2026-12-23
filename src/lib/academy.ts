/**
 * Shared client + build-time definitions for the Open Research Academy:
 * guided tracks, concept categorization, interactive challenges, and SSR-safe localStorage progress.
 */

export const STORAGE_KEY = "vr-learn-progress";
export const PROGRESS_EVENT = "vr-academy-update";

export type ChallengeId = "fivebar-crouch" | "pendulum-survive" | "shove-recover" | "lag-diagnose";

export interface AcademyProgress {
  completedLessons: string[];
  completedChallenges: ChallengeId[];
}

export const CHALLENGES: { id: ChallengeId; title: string; lesson: string }[] = [
  { id: "fivebar-crouch", title: "Crouch five-bar leg to 85–95 mm safely", lesson: "roadrunner-mini/how-five-bar-legs-crouch" },
  { id: "pendulum-survive", title: "Survive PD shove with wheel deadband >= 0.03", lesson: "roadrunner-mini/how-rl-learns-to-balance" },
  { id: "shove-recover", title: "Keep drive_039 upright 3 s after a 0.20 N·s shove", lesson: "roadrunner-mini/how-rl-learns-to-balance" },
  { id: "lag-diagnose", title: "Reproduce hardware rock/buzz with fault injection", lesson: "roadrunner-mini/closing-the-sim-to-real-gap" },
];

export interface TrackSpec {
  id: string;
  label: string;
  tagline: string;
  lessons: string[]; // "<project>/<slug>"
}

export const LEARNING_TRACKS: TrackSpec[] = [
  {
    id: "start-from-zero",
    label: "Start from zero",
    tagline: "Start here if you're new. Meet both robots, move a 5-joint lamp, and see how its camera tracks faces.",
    lessons: [
      "orion/meet-orion",
      "roadrunner-mini/meet-road-runner-mini",
      "orion/how-orion-moves",
      "orion/how-orion-sees",
    ],
  },
  {
    id: "kinematics-motion",
    label: "How robots move",
    tagline: "Joints, motion curves, five-bar legs, and how timing makes a lamp feel alive.",
    lessons: [
      "orion/how-orion-moves",
      "roadrunner-mini/how-five-bar-legs-crouch",
      "orion/how-orion-becomes-a-character",
      "orion/how-orion-decides-to-act",
    ],
  },
  {
    id: "sim-to-real-rl",
    label: "Balance & reinforcement learning",
    tagline: "Balancing on two wheels, reward bugs in training, and why simulation doesn't match the real floor.",
    lessons: [
      "roadrunner-mini/meet-road-runner-mini",
      "roadrunner-mini/how-five-bar-legs-crouch",
      "roadrunner-mini/how-rl-learns-to-balance",
      "roadrunner-mini/closing-the-sim-to-real-gap",
    ],
  },
];

export const CONCEPT_CATEGORY_ORDER = [
  "Mechanics & Kinematics",
  "Control & RL",
  "Sensors & Filtering",
  "Vision & Voice",
  "Models & Evals",
  "Edge & Inference",
  "Systems & Hardware",
] as const;

export type ConceptCategory = (typeof CONCEPT_CATEGORY_ORDER)[number];

export const CONCEPT_CATEGORIES: Record<string, ConceptCategory> = {
  // Mechanics & Kinematics
  acceleration: "Mechanics & Kinematics",
  anchor: "Mechanics & Kinematics",
  "animation-principles": "Mechanics & Kinematics",
  apex: "Mechanics & Kinematics",
  backlash: "Mechanics & Kinematics",
  bearing: "Mechanics & Kinematics",
  "five-bar": "Mechanics & Kinematics",
  joint: "Mechanics & Kinematics",
  keyframe: "Mechanics & Kinematics",
  "law-of-cosines": "Mechanics & Kinematics",
  limit: "Mechanics & Kinematics",
  pose: "Mechanics & Kinematics",
  quintic: "Mechanics & Kinematics",
  radian: "Mechanics & Kinematics",
  trajectory: "Mechanics & Kinematics",
  velocity: "Mechanics & Kinematics",

  // Control & RL
  "actuator-lag": "Control & RL",
  "control-loop": "Control & RL",
  deadband: "Control & RL",
  "half-life": "Control & RL",
  "inverted-pendulum": "Control & RL",
  quirk: "Control & RL",
  "reinforcement-learning": "Control & RL",
  "reward-shaping": "Control & RL",
  "sim-to-real-gap": "Control & RL",
  situation: "Control & RL",
  "state-machine": "Control & RL",

  // Sensors & Filtering
  "butterworth-filter": "Sensors & Filtering",
  confidence: "Sensors & Filtering",
  encoder: "Sensors & Filtering",
  imu: "Sensors & Filtering",
  sample: "Sensors & Filtering",

  // Vision & Voice
  detector: "Vision & Voice",
  "echo-cancellation": "Vision & Voice",
  "field-of-view": "Vision & Voice",
  "language-model": "Vision & Voice",
  remark: "Vision & Voice",
  "speech-recognition": "Vision & Voice",
  "speech-synthesis": "Vision & Voice",
  track: "Vision & Voice",
  vad: "Vision & Voice",
  "wake-word": "Vision & Voice",

  // Systems & Hardware
  accelerator: "Systems & Hardware",
  compiler: "Systems & Hardware",
  latency: "Systems & Hardware",
  model: "Systems & Hardware",
  "raspberry-pi": "Systems & Hardware",
  runtime: "Systems & Hardware",
  servo: "Systems & Hardware",
};

const EMPTY_PROGRESS: AcademyProgress = { completedLessons: [], completedChallenges: [] };

export function readAcademyProgress(): AcademyProgress {
  if (typeof window === "undefined") return EMPTY_PROGRESS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return EMPTY_PROGRESS;
    const parsed = JSON.parse(raw) as Partial<AcademyProgress>;
    return {
      completedLessons: Array.isArray(parsed.completedLessons) ? parsed.completedLessons.filter((x): x is string => typeof x === "string") : [],
      completedChallenges: Array.isArray(parsed.completedChallenges) ? parsed.completedChallenges.filter((x): x is ChallengeId => typeof x === "string") : [],
    };
  } catch {
    return EMPTY_PROGRESS;
  }
}

function writeAcademyProgress(next: AcademyProgress): AcademyProgress {
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      window.dispatchEvent(new CustomEvent(PROGRESS_EVENT, { detail: next }));
    } catch {
      // ignore storage quota errors
    }
  }
  return next;
}

export function toggleLessonComplete(lessonKey: string): AcademyProgress {
  const cur = readAcademyProgress();
  const has = cur.completedLessons.includes(lessonKey);
  const completedLessons = has
    ? cur.completedLessons.filter((k) => k !== lessonKey)
    : [...cur.completedLessons, lessonKey];
  return writeAcademyProgress({ ...cur, completedLessons });
}

export function markChallengeComplete(id: ChallengeId): AcademyProgress {
  const cur = readAcademyProgress();
  if (cur.completedChallenges.includes(id)) return cur;
  return writeAcademyProgress({
    ...cur,
    completedChallenges: [...cur.completedChallenges, id],
  });
}

export function resetAcademyProgress(): AcademyProgress {
  return writeAcademyProgress(EMPTY_PROGRESS);
}
