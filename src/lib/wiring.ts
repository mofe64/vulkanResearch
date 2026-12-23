export type WireGroup = "power" | "servos" | "logic" | "head";

export const partNumber = (name: string) => name.toLowerCase().replace(/^[a-z]+\d*-/, "").split(/[-_ ]/)[0];

export interface WireSpec {
  id: string;
  group: WireGroup;
  label: string;
  color: number;
  /** Ordered GLB partNumber() waypoints (at least 2). Optional [dx, dy, dz] offset in model-mm-ish units. */
  waypoints: { part: string; offsetMm?: [number, number, number] }[];
}

// S72 DESIGN.md, Power and wiring. Each branch starts at the fused splice.
// A path is continuous. Separate entries keep the two regulators in parallel.
const powerParts = {
  battery: "Battery", fuse: "10 A fuse", xt60: "XT60 splice", ubec1: "UBEC 1", ubec2: "UBEC 2",
  pi: "Pi 5", adapter1: "Adapter 1", adapter2: "Adapter 2",
};

function powerPath(parts: (keyof typeof powerParts)[], cable: string, detail: string, leaveUnplugged = false) {
  return {
    id: `rr-power-${parts.join("-")}`,
    group: "power" as const,
    color: 0xc93b2b,
    label: parts.map((id) => powerParts[id]).join(" → "),
    waypoints: parts.map((part) => ({ part })),
    cable, detail, leaveUnplugged,
  };
}

export const ROADRUNNER_POWER = [
  powerPath(["battery", "fuse", "xt60"], "XT60 + 16 AWG", "Fuse on the red (+) lead, splice in the right side bay"),
  powerPath(["xt60", "ubec1"], "16 AWG / XT60", "Front right, 5.2 V output"),
  powerPath(["xt60", "ubec2"], "16 AWG / XT60", "Front left, 7.4 V output"),
  powerPath(["ubec1", "pi"], "2-pin Dupont", "Pi pins 4 (5 V) and 6 or 9 (GND)", true),
  powerPath(["ubec2", "adapter1"], "16 AWG", "Adapter 1 screw terminal (rear left, 7.4 V)", true),
  powerPath(["xt60", "adapter2"], "16 AWG", "Adapter 2 screw terminal (rear right, fused battery voltage)", true),
];

export const WIRING_HARNESSES: Record<"orion" | "roadrunner-mini", WireSpec[]> = {
  orion: [
    {
      id: "orion-6v-power",
      group: "power",
      label: "6 V Servo Board Power (from rear inlet)",
      color: 0xc93b2b,
      waypoints: [
        { part: "05", offsetMm: [-15, 0, 0] },
        { part: "servoboard" },
      ],
    },
    {
      id: "orion-pi-usbc",
      group: "power",
      label: "5 V USB-C Pi Power (from rear inlet)",
      color: 0xc93b2b,
      waypoints: [
        { part: "05", offsetMm: [15, 0, 0] },
        { part: "pi" },
      ],
    },
    {
      id: "orion-servo-chain",
      group: "servos",
      label: "6 V Serial Servo Bus (ID 1 -> 2 -> 3 -> 4 -> 5)",
      color: 0xd0592a,
      waypoints: [
        { part: "servoboard" },
        { part: "servoyaw" },
        { part: "servoshoulder" },
        { part: "servoelbow" },
        { part: "servowrist" },
        { part: "servoneck" },
      ],
    },
    {
      id: "orion-usb-logic",
      group: "logic",
      label: "USB Data (Pi <-> Servo Board & Mic Array)",
      color: 0x2266bb,
      waypoints: [
        { part: "servoboard" },
        { part: "pi" },
        { part: "mic" },
      ],
    },
    {
      id: "orion-head-cam",
      group: "head",
      label: "Camera Ribbon & LED/Speaker (Head -> Pi)",
      color: 0x4b5563,
      waypoints: [
        { part: "camera" },
        { part: "led" },
        { part: "speaker" },
        { part: "servoneck", offsetMm: [0, 0, -18] },
        { part: "servowrist", offsetMm: [0, 0, -16] },
        { part: "servoelbow", offsetMm: [0, 0, -16] },
        { part: "servoshoulder", offsetMm: [0, 0, -16] },
        { part: "06" },
        { part: "pi" },
      ],
    },
  ],
  "roadrunner-mini": [
    ...ROADRUNNER_POWER,
    {
      id: "rr-bus1-legs",
      group: "servos",
      label: "Bus 1 · Adapter 1 -> Hips (3-6)",
      color: 0xd0592a,
      waypoints: [
        { part: "adapter1" },
        { part: "hiprl" },
        { part: "hipfl" },
        { part: "hipfr" },
        { part: "hiprr" },
      ],
    },
    {
      id: "rr-bus1-head",
      group: "servos",
      label: "Bus 1 · Adapter 1 -> Head Yaw (2) & Pitch (1)",
      color: 0xd0592a,
      waypoints: [
        { part: "adapter1" },
        { part: "yawservo" },
        { part: "pitchservo" },
      ],
    },
    {
      id: "rr-bus2-wheels",
      group: "servos",
      label: "Bus 2 · Adapter 2 -> Wheel L (11) & Wheel R (12) [Isolated]",
      color: 0x9a3412,
      waypoints: [
        { part: "adapter2" },
        { part: "wheelservol" },
        { part: "wheelservor" },
      ],
    },
    {
      id: "rr-logic-imu",
      group: "logic",
      label: "I2C · Pi 5 -> IMU",
      color: 0x2266bb,
      waypoints: [
        { part: "pi" },
        { part: "imu" },
      ],
    },
    {
      id: "rr-logic-usb",
      group: "logic",
      label: "USB Data (Pi -> Adapter 1, Adapter 2, OAK-D Lite)",
      color: 0x2266bb,
      waypoints: [
        { part: "adapter1" },
        { part: "pi" },
        { part: "adapter2" },
      ],
    },
    {
      id: "rr-head-oak",
      group: "head",
      label: "USB 3 Camera Cable (Pi -> OAK-D Lite)",
      color: 0x4b5563,
      waypoints: [
        { part: "pi" },
        { part: "yawservo", offsetMm: [0, 0, -15] },
        { part: "oak" },
      ],
    },
  ],
};
