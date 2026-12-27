export declare const NOTE_START = "<!-- vet402:start -->";
export declare const NOTE_END = "<!-- vet402:end -->";
/** Six lines with the markers and at most 90 words, because an agent loads them in each conversation. -L follows the 308 that folds `//`. ASCII, so the bytes are the same in every encoding init accepts. */
export declare const NOTE_LINES: readonly string[];
export type NoteState = {
    state: "none";
} | {
    state: "broken";
    reason: string;
} | {
    state: "ok";
    start: number;
    end: number;
    eol: string;
};
/** Where the note is. Anything but one start line followed by one end line is "broken". */
export declare function findNote(text: string): NoteState;
/** The file with the current note: replaced inside the markers, or appended after a blank line. */
export declare function withNote(text: string): string;
export declare function newFileWithNote(isMdc: boolean): string;
/** The file without the note. null: nothing is left that init did not write. */
export declare function withoutNote(text: string): string | null;
/** Control and direction characters in a file or a path must not repaint the screen the user agrees on. */
export declare function printable(s: string): string;
/** A unified diff of one change. null stands for a file that does not exist. */
export declare function renderDiff(name: string, before: string | null, after: string | null, context?: number): string;
