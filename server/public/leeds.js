// Real Leeds geography used by the admin presets and the game map.
//
// Coordinates were looked up in OpenStreetMap through Nominatim on 2027-01-01; elevations come
// from Open-Meteo's Copernicus DEM service on the same day. Keep this file data-only: the browser
// client imports it, and tests can import it without a DOM.
//
// Nominatim: https://nominatim.openstreetmap.org/
// Elevation: https://open-meteo.com/en/docs/elevation-api

/** Landmarks along the Leeds route, west to east and back north. */
export const LEEDS_PLACES = Object.freeze([
  {
    id: "woodhouse-moor",
    name: "Woodhouse Moor",
    short: "Woodhouse Moor",
    kind: "park",
    lat: 53.8111368,
    lon: -1.561102,
    elevationMetres: 91,
  },
  {
    id: "university",
    name: "University of Leeds",
    short: "University",
    kind: "university",
    lat: 53.8065718,
    lon: -1.5557853,
    elevationMetres: 84,
  },
  {
    id: "parkinson",
    name: "Parkinson Building",
    short: "Parkinson",
    kind: "landmark",
    lat: 53.8078043,
    lon: -1.5527068,
    elevationMetres: 92,
  },
  {
    id: "brotherton",
    name: "Brotherton Library",
    short: "Brotherton",
    kind: "library",
    lat: 53.8079672,
    lon: -1.5537968,
    elevationMetres: 92,
  },
  {
    id: "general-infirmary",
    name: "Leeds General Infirmary",
    short: "LGI",
    kind: "hospital",
    lat: 53.8023621,
    lon: -1.5547655,
    elevationMetres: 50,
  },
  {
    id: "town-hall",
    name: "Leeds Town Hall",
    short: "Town Hall",
    kind: "landmark",
    lat: 53.8002679,
    lon: -1.5497207,
    elevationMetres: 49,
  },
  {
    id: "millennium-square",
    name: "Millennium Square",
    short: "Millennium Sq",
    kind: "square",
    lat: 53.8015401,
    lon: -1.54826,
    elevationMetres: 49,
  },
  {
    id: "first-direct-arena",
    name: "First Direct Arena",
    short: "Arena",
    kind: "venue",
    lat: 53.8034152,
    lon: -1.5421481,
    elevationMetres: 60,
  },
  {
    id: "train-station",
    name: "Leeds Railway Station",
    short: "Train station",
    kind: "station",
    lat: 53.7952356,
    lon: -1.547738,
    elevationMetres: 33,
  },
  {
    id: "green-room",
    name: "Green Room",
    short: "Green Room",
    kind: "venue",
    lat: 53.7962789,
    lon: -1.5494516,
    elevationMetres: 46,
  },
  {
    id: "trinity",
    name: "Trinity Leeds",
    short: "Trinity",
    kind: "shopping",
    lat: 53.7966537,
    lon: -1.5438464,
    elevationMetres: 51,
  },
  {
    id: "corn-exchange",
    name: "Leeds Corn Exchange",
    short: "Corn Exchange",
    kind: "landmark",
    lat: 53.7959331,
    lon: -1.5401845,
    elevationMetres: 46,
  },
  {
    id: "kirkgate-market",
    name: "Leeds Kirkgate Market",
    short: "Kirkgate",
    kind: "market",
    lat: 53.7972328,
    lon: -1.5383141,
    elevationMetres: 36,
  },
  {
    id: "victoria-gate",
    name: "Victoria Gate",
    short: "Victoria Gate",
    kind: "shopping",
    lat: 53.7982599,
    lon: -1.5384908,
    elevationMetres: 36,
  },
  {
    id: "eastgate",
    name: "Eastgate",
    short: "Eastgate",
    kind: "street",
    lat: 53.7988276,
    lon: -1.5357855,
    elevationMetres: 30,
  },
  {
    id: "hyde-park",
    name: "Hyde Park",
    short: "Hyde Park",
    kind: "neighbourhood",
    lat: 53.8124314,
    lon: -1.5678569,
    elevationMetres: 64,
  },
  {
    id: "hyde-park-picture-house",
    name: "Hyde Park Picture House",
    short: "Picture House",
    kind: "cinema",
    lat: 53.8120583,
    lon: -1.5694212,
    elevationMetres: 63,
  },
]);

/** The order the route visits the landmarks, as asked for: university, city, station, Hyde Park. */
export const LEEDS_ROUTE_IDS = Object.freeze([
  "university",
  "parkinson",
  "general-infirmary",
  "town-hall",
  "millennium-square",
  "first-direct-arena",
  "eastgate",
  "kirkgate-market",
  "victoria-gate",
  "corn-exchange",
  "trinity",
  "green-room",
  "train-station",
  "hyde-park-picture-house",
  "hyde-park",
  "woodhouse-moor",
]);

/** Camera frame that keeps every landmark in view with a little breathing room. */
export const LEEDS_VIEW = Object.freeze({
  center: { lat: 53.8037, lon: -1.5526 },
  west: -1.5735,
  east: -1.5325,
  south: 53.7925,
  north: 53.8165,
});

/** Starting points offered in the admin panel. Radius is the elimination circle in metres. */
export const ADMIN_AREA_PRESETS = Object.freeze([
  {
    id: "woodhouse-moor",
    label: "Woodhouse Moor",
    lat: 53.8111,
    lon: -1.5611,
    radiusMetres: 280,
  },
  {
    id: "university",
    label: "University of Leeds",
    lat: 53.8066,
    lon: -1.5558,
    radiusMetres: 500,
  },
  {
    id: "city-centre",
    label: "Leeds city centre",
    lat: 53.7975,
    lon: -1.545,
    radiusMetres: 900,
  },
  {
    id: "leeds-route",
    label: "Full Leeds route",
    lat: 53.8037,
    lon: -1.5526,
    radiusMetres: 1600,
  },
]);

export function findPlace(id) {
  return LEEDS_PLACES.find((place) => place.id === id) || null;
}

export function findAreaPreset(id) {
  return ADMIN_AREA_PRESETS.find((preset) => preset.id === id) || null;
}

/** Route coordinates in visit order, ready for a GeoJSON LineString. */
export function leedsRouteCoordinates() {
  return LEEDS_ROUTE_IDS.map((id) => {
    const place = findPlace(id);
    return place ? [place.lon, place.lat] : null;
  }).filter(Boolean);
}
