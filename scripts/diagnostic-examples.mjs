// 1 s for release, then 500 scored samples. Both test tones land on DFT bins.
export function roadRunnerCsv(sample) {
  const lines = ["t,wy,a3,a4,wl,wr,cmd_v,cmd_w,volts"];
  for (let i = 0; i <= 550; i++) {
    const t = i / 50;
    const { gyro = 0, action = 0, speed = 0 } = sample(t, i);
    lines.push([t, gyro, action, action, speed, speed, 0, 0, 12.4].join(","));
  }
  return lines.join("\n");
}

export const diagnosticExamples = {
  "wheel-effort.csv": roadRunnerCsv(() => ({ action: 0.3 })),
  "two-frequencies.csv": roadRunnerCsv((t) => ({
    gyro: 0.16 * Math.sin(2 * Math.PI * 10 * t) + 0.26 * Math.sin(2 * Math.PI * 22 * t),
  })),
  "rock-only.csv": roadRunnerCsv((t) => ({ gyro: 0.2 * Math.sin(2 * Math.PI * 3.5 * t) })),
  "buzz.csv": roadRunnerCsv((t) => ({ gyro: 0.2 * Math.sin(2 * Math.PI * 10 * t) })),
};
