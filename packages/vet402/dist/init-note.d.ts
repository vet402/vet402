export declare const NOTE_START = "<!-- vet402:start -->";
export declare const NOTE_END = "<!-- vet402:end -->";
/**
 * Six lines with the markers, kept short because an agent loads them in each conversation. ASCII, so the bytes
 * are the same in every encoding init accepts. -L follows the 308 that folds `//`. Single quotes: the URL comes
 * from a seller, and a shell runs `$(...)` in a bare or double-quoted word.
 */
export declare const NOTE_LINES: readonly string[];
/** Ends the last text line in a file that init made. --remove deletes a file only when it finds this. */
export declare const CREATED = " This file was made by `vet402 init`.";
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
/** The file without the note. null: init made the file, and nothing else is in it. */
export declare function withoutNote(text: string): string | null;
/** true when the file ends inside a code block or a comment that is not closed: what is appended lands in it. */
export declare function endsInside(text: string): boolean;
/** Control and direction characters in a file or a path must not repaint the screen the user agrees on. */
export declare function printable(s: string): string;
/** A unified diff of one change. null stands for a file that does not exist. */
export declare function renderDiff(name: string, before: string | null, after: string | null, context?: number): string;
