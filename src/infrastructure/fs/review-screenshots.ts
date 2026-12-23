/** A story's screenshots on disk: `<root>/<folder>/<name>`, root being `review-screenshots/` in the data dir. */
import fs from 'node:fs';
import path from 'node:path';
import type {ReviewScreenshots} from '../../application/ports/review-screenshots';

const MAX_BYTES = 20 * 1024 * 1024;

export class FsReviewScreenshots implements ReviewScreenshots {
    constructor(private readonly root: string) {}

    public read(folder: string, name: string): Uint8Array | null {
        try {
            // Both resolved, so neither `..` nor a link leads out of the folder.
            const inside = fs.realpathSync(path.join(fs.realpathSync(this.root), folder));
            const file = fs.realpathSync(path.join(inside, name));
            if (!inside.startsWith(fs.realpathSync(this.root) + path.sep)) return null;
            if (path.dirname(file) !== inside) return null;
            const stat = fs.statSync(file);
            return stat.isFile() && stat.size <= MAX_BYTES ? fs.readFileSync(file) : null;
        } catch {
            return null;
        }
    }
}
