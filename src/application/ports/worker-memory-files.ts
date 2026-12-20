/**
 * Where workers' memory files live (#571): `workers/<worker>/<file>` under
 * the data dir. Plain Markdown the user may edit in any editor, so every read
 * goes to the file; nothing is cached.
 */
import type {JobId} from '../../domain/workforce/catalogue';

export interface WorkerMemoryFiles {
    /** The worker's memory files' names (`general.md`, `owner-repo.md`), sorted; none when its folder is missing. */
    list(worker: JobId): string[];
    /** A file's text, or null when it does not exist or cannot be read. */
    read(worker: JobId, file: string): string | null;
    /** Replace a file's text, making the worker's folder when needed; may throw. */
    write(worker: JobId, file: string, text: string): void;
}
