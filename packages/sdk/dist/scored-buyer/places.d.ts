/** Observatory coordinates and IANA timezone from api.weather.gov/stations/<id> (fetched 2027-01-02). */
export type StationCode = "KSEA" | "KORD" | "KLAX" | "KSFO" | "KMIA" | "KBOS" | "KDEN";
export type StationPlace = {
    station: StationCode;
    latitude: number;
    longitude: number;
    timeZone: string;
};
export declare const STATION_PLACES: Record<StationCode, StationPlace>;
export declare function stationPlace(station: string): StationPlace | null;
