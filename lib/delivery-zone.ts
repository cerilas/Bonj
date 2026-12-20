export const BONJ_STORE_COORDS = {
  lat: 37.0568173,
  lng: 37.3215849,
} as const;

export type StoreOrderSettings = {
  deliveryEnabled: boolean;
  deliveryClosedMessage: string | null;
  deliveryRadiusMeters: number;
  storeLocation: {
    lat: number;
    lng: number;
  };
};

export function parseCoordinate(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    const cleaned = value.trim().replace(",", ".");
    if (!cleaned) return null;
    const num = Number(cleaned);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

export function isValidLatLng(lat: number | null, lng: number | null): boolean {
  if (lat === null || lng === null) return false;
  return lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180 && !(lat === 0 && lng === 0);
}

/**
 * Computes great-circle distance in whole meters using the Haversine formula.
 */
export function calculateHaversineDistanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const earthRadiusMeters = 6_371_000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(earthRadiusMeters * c);
}

export function formatDistanceTr(meters: number): string {
  const safeMeters = Math.max(0, Math.round(meters));
  if (safeMeters < 1000) {
    return `${safeMeters.toLocaleString("tr-TR")} m`;
  }
  const km = safeMeters / 1000;
  return `${km.toLocaleString("tr-TR", {
    minimumFractionDigits: km % 1 === 0 ? 0 : 1,
    maximumFractionDigits: 2,
  })} km`;
}
