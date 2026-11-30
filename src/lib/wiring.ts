export type WireGroup = "power" | "servos" | "logic" | "head";

export interface WireSpec {
  id: string;
  group: WireGroup;
  label: string;
  color: number;
  /** Ordered GLB partNumber() waypoints (at least 2). Optional [dx, dy, dz] offset in model-mm-ish units. */
  waypoints: { part: string; offsetMm?: [number, number, number] }[];
}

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
    {
      id: "rr-3s-power",
      group: "power",
      label: "3S Battery -> XT60 Splice -> 10 A Fuse -> UBEC 1 & 2",
      color: 0xc93b2b,
      waypoints: [
        { part: "battery" },
        { part: "xt60" },
        { part: "fuse" },
        { part: "ubec1" },
        { part: "ubec2" },
      ],
    },
    {
      id: "rr-wheels-power",
      group: "power",
      label: "Battery Direct -> Adapter 2 (Bus 2 Wheels)",
      color: 0xc93b2b,
      waypoints: [
        { part: "xt60" },
        { part: "adapter2" },
      ],
    },
    {
      id: "rr-bus1-legs",
      group: "servos",
      label: "Bus 1 · 7.4 V UBEC 2 -> Adapter 1 -> Hips (3-6) & Head (1-2)",
      color: 0xd0592a,
      waypoints: [
        { part: "ubec2" },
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
      id: "rr-logic-5v",
      group: "logic",
      label: "5.2 V UBEC 1 -> Pi 5 + USB to Adapters + I2C IMU",
      color: 0x2266bb,
      waypoints: [
        { part: "ubec1" },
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
