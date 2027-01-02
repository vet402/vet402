/** Observatory coordinates and IANA timezone from api.weather.gov/stations/<id> (fetched 2027-01-02). */

export type StationCode = "KSEA" | "KORD" | "KLAX" | "KSFO" | "KMIA" | "KBOS" | "KDEN";

export type StationPlace = {
  station: StationCode;
  latitude: number;
  longitude: number;
  timeZone: string;
};

export const STATION_PLACES: Record<StationCode, StationPlace> = {
  KSEA: { station: "KSEA", latitude: 47.44472, longitude: -122.31361, timeZone: "America/Los_Angeles" },
  KORD: { station: "KORD", latitude: 41.97972, longitude: -87.90444, timeZone: "America/Chicago" },
  KLAX: { station: "KLAX", latitude: 33.93806, longitude: -118.38889, timeZone: "America/Los_Angeles" },
  KSFO: { station: "KSFO", latitude: 37.61961, longitude: -122.36558, timeZone: "America/Los_Angeles" },
  KMIA: { station: "KMIA", latitude: 25.79056, longitude: -80.31639, timeZone: "America/New_York" },
  KBOS: { station: "KBOS", latitude: 42.36056, longitude: -71.01056, timeZone: "America/New_York" },
  KDEN: { station: "KDEN", latitude: 39.84658, longitude: -104.65622, timeZone: "America/Denver" },
};

const STATION_SET = new Set<string>(Object.keys(STATION_PLACES));

export function stationPlace(station: string): StationPlace | null {
  if (!STATION_SET.has(station)) return null;
  return STATION_PLACES[station as StationCode];
}
