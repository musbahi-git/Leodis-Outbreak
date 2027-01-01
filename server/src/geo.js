// Geographic helpers. Everything is in metres and degrees; no projection library.
//
// The game only needs two operations: how far apart two WGS84 points are, and where a point
// sits in a local metric frame centred on the play area. An equirectangular approximation is
// accurate to well under a metre over the few hundred metres a play area covers.

const EARTH_RADIUS_METRES = 6371008.8;
const DEG_TO_RAD = Math.PI / 180;

export function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

export function isValidLatitude(lat) {
  return isFiniteNumber(lat) && lat >= -90 && lat <= 90;
}

export function isValidLongitude(lon) {
  return isFiniteNumber(lon) && lon >= -180 && lon <= 180;
}

/** Great-circle distance in metres between two {lat, lon} points. */
export function distanceMetres(a, b) {
  const lat1 = a.lat * DEG_TO_RAD;
  const lat2 = b.lat * DEG_TO_RAD;
  const dLat = (b.lat - a.lat) * DEG_TO_RAD;
  const dLon = (b.lon - a.lon) * DEG_TO_RAD;
  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLon * sinLon;
  return 2 * EARTH_RADIUS_METRES * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Converts {lat, lon} to local metres relative to `origin`.
 * x is east, y is north — the same axes the Unity client uses.
 */
export function toLocalMetres(origin, point) {
  const latRad = origin.lat * DEG_TO_RAD;
  const x = (point.lon - origin.lon) * DEG_TO_RAD * EARTH_RADIUS_METRES * Math.cos(latRad);
  const y = (point.lat - origin.lat) * DEG_TO_RAD * EARTH_RADIUS_METRES;
  return { x, y };
}

/** Inverse of {@link toLocalMetres}. */
export function fromLocalMetres(origin, local) {
  const latRad = origin.lat * DEG_TO_RAD;
  const lat = origin.lat + (local.y / EARTH_RADIUS_METRES) / DEG_TO_RAD;
  const lon =
    origin.lon + (local.x / (EARTH_RADIUS_METRES * Math.cos(latRad))) / DEG_TO_RAD;
  return { lat, lon };
}

/** Rounds a coordinate for the wire. 6 dp is about 11 cm, far finer than GPS. */
export function roundCoord(value) {
  return Math.round(value * 1e6) / 1e6;
}

/** Rounds a duration in seconds for the wire. */
export function roundSeconds(value) {
  return Math.round(value * 10) / 10;
}
