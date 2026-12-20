/**
 * Workers' memory files on disk (#571): `<root>/<worker>/<file>`, root being
 * `workers/` in the data dir. Writes go to a temporary file and are renamed
 * into place, mode 0600, so an editor never reads half a file.
 */
import {isMemoryFile} from '../../domain/workforce/memory';
import type {FileSystem} from '../../application/ports/file-system';
import type {WorkerMemoryFiles} from '../../application/ports/worker-memory-files';
import type {JobId} from '../../domain/workforce/catalogue';

export class FsWorkerMemoryFiles implements WorkerMemoryFiles {
    constructor(
        private readonly fs: FileSystem,
        private readonly root: string,
    ) {}

    public list(worker: JobId): string[] {
        const folder = this.fs.join(this.root, worker);
        if (!this.fs.isDirectory(folder)) return [];
        try {
            return this.fs
                .readDir(folder)
                .filter((entry) => entry.isFile && isMemoryFile(entry.name))
                .map((entry) => entry.name)
                .sort();
        } catch {
            return [];
        }
    }

    public read(worker: JobId, file: string): string | null {
        try {
            const target = this.path(worker, file);
            return this.fs.exists(target) ? this.fs.readText(target) : null;
        } catch {
            return null;
        }
    }

    public write(worker: JobId, file: string, text: string): void {
        const target = this.path(worker, file);
        this.fs.makeDir(this.fs.dirname(target));
        const temporary = `${target}.tmp`;
        this.fs.writeText(temporary, text, {mode: 0o600});
        this.fs.rename(temporary, target);
    }

    private path(worker: JobId, file: string): string {
        if (!isMemoryFile(file)) throw new Error(`not a memory file: ${file}`);
        const target = this.fs.join(this.root, worker, file);
        if (!this.fs.isInside(this.root, target)) throw new Error(`not a memory file: ${file}`);
        return target;
    }
}
