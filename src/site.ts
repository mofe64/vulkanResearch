// Site-wide settings in one place.
export const RESEARCH_AREAS = [
  {
    id: "physical-ai",
    name: "Physical & Embodied AI",
    status: "Active",
    summary:
      "Open-source robots we design, build, and train ourselves, from balance policies to local voice and vision.",
  },
  {
    id: "local-ai",
    name: "Edge & Local AI",
    status: "Next up",
    summary:
      "Running and tuning open models on regular desktop GPUs and small boards like the Raspberry Pi.",
  },
  {
    id: "llm-evals",
    name: "LLM Evaluations",
    status: "Next up",
    summary:
      "Testing how language models actually think by putting them in games and hands-on tasks instead of static quizzes.",
  },
] as const;

export type ResearchAreaId = (typeof RESEARCH_AREAS)[number]["id"];

export const AREA_LABELS: Record<ResearchAreaId | "lab", string> = {
  "physical-ai": "Physical & Embodied AI",
  "local-ai": "Edge & Local AI",
  "llm-evals": "LLM Evaluations",
  lab: "Lab",
};

export const SITE = {
  name: "Vulkan Research",
  description:
    "An independent lab working on physical AI, local models, and LLM evals, all built in the open.",
  url: "https://vulkanresearch.com",
  image: "/og.png", // 1200×630 card used when a link is shared
  github: "https://github.com/mofe64", // may move to a lab organisation later
};
