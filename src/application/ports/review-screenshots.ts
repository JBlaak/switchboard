/** The pictures a story's screens were taken in, in the data dir. */
export interface ReviewScreenshots {
    /** A file's bytes; null when it is not there, or not inside the folder. */
    read(folder: string, name: string): Uint8Array | null;
}
