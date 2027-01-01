/** Local calendar day [start_ms, end_ms) in UTC ms; both ends on the hour. */
export declare function localDayWindow(date: string, timeZone: string): {
    start_ms: number;
    end_ms: number;
} | null;
