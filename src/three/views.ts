export type TourViewId = "living" | "dining" | "kitchen" | "master" | "bed3" | "bed2" | "balcony";

export interface TourWindow {
  position: [number, number, number];
  target: [number, number, number];
  width: number;
  height: number;
  intensity: number;
  color?: number;
}

export interface TourViewDef {
  windows: TourWindow[];
  exposure?: number;
}

export const TOUR_VIEWS: Record<TourViewId, TourViewDef> = {
  living: {
    exposure: 1.04,
    windows: [
      { position: [-6.45, 1.9, -6.0], target: [-4, 1.6, -6.0], width: 3.3, height: 3.3, intensity: 4.6 },
      { position: [-4.15, 2.2, -8.5], target: [-4.15, 1.6, -6], width: 2.8, height: 2.6, intensity: 4.5 },
    ],
  },
  dining: {
    exposure: 1.07,
    windows: [
      { position: [-6.45, 2.15, -0.8], target: [-4.2, 1.5, -0.8], width: 1.35, height: 2.4, intensity: 5.4 },
    ],
  },
  kitchen: {
    exposure: 1.04,
    windows: [
      { position: [-3.48, 2.2, 8.5], target: [-3.48, 1.6, 6.2], width: 1.45, height: 2.1, intensity: 5 },
    ],
  },
  master: {
    exposure: 1.04,
    windows: [
      { position: [4.1, 2.2, -8.5], target: [4.1, 1.6, -5.8], width: 2.9, height: 2.3, intensity: 6 },
      { position: [6.5, 2.1, -5.5], target: [4.5, 1.6, -5.5], width: 1.0, height: 2.0, intensity: 3 },
    ],
  },
  bed3: {
    exposure: 1.06,
    windows: [
      { position: [6.45, 2.18, 1.7], target: [4.6, 1.6, 1.7], width: 2.1, height: 2.35, intensity: 2.2 },
    ],
  },
  bed2: {
    exposure: 1.06,
    windows: [
      { position: [4.35, 2.2, 8.5], target: [4.35, 1.6, 6.4], width: 2.8, height: 2.3, intensity: 5 },
      { position: [6.5, 2.05, 5.7], target: [4.7, 1.6, 5.7], width: 1.8, height: 2.1, intensity: 3.5 },
    ],
  },
  balcony: {
    windows: [],
    exposure: 1.12,
  },
};

