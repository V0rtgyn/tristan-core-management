// Kode warna serat optik TIA-598-C (12 warna dasar, berulang per tube).
export const FIBER_COLORS = [
  "blue", "orange", "green", "brown", "slate", "white",
  "red", "black", "yellow", "violet", "rose", "aqua",
];

export const COLOR_HEX = {
  blue: "#2f6bff",
  orange: "#ff8a2a",
  green: "#22c55e",
  brown: "#8b5e34",
  slate: "#64748b",
  white: "#f1f5f9",
  red: "#ef4444",
  black: "#111827",
  yellow: "#facc15",
  violet: "#a855f7",
  rose: "#fb7185",
  aqua: "#22d3ee",
};

export const COLOR_LABEL = {
  blue: "Biru",
  orange: "Oranye",
  green: "Hijau",
  brown: "Coklat",
  slate: "Abu-abu",
  white: "Putih",
  red: "Merah",
  black: "Hitam",
  yellow: "Kuning",
  violet: "Ungu",
  rose: "Merah muda",
  aqua: "Aqua",
};

export function coreColor(number) {
  const idx = ((Number(number) || 1) - 1) % 12;
  return FIBER_COLORS[idx];
}

export function tubeOf(number, fibersPerTube = 12) {
  return Math.floor((Number(number) - 1) / fibersPerTube) + 1;
}

export function coreColorByTube(tubeNumber, positionInTube = 0) {
  return FIBER_COLORS[((Number(tubeNumber) || 1) - 1 + positionInTube) % 12];
}
