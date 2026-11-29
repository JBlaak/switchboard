/**
 * GitHub's `releases/latest` behind the ReleaseFeed port.
 *
 * Asked through the user's own `gh` first, so the request is signed with their
 * account and counts against its 5,000 an hour. Asked logged out, GitHub
 * allows sixty an hour per address, shared with every other machine behind the
 * same router — that ran out and hid releases for hours. When `gh` is missing,
 * not logged in or fails, the logged-out request is the fallback. A repository
 * with no published release answers 404, which is "nothing new" rather than a
 * failure.
 */
import {parseLatestRelease} from '../../domain/update/release';
import type {PublishedRelease} from '../../domain/update/release';
import type {ReleaseFeed} from '../../application/ports/updates';
import type {GhRunner} from './gh-cli';

const TIMEOUT_MS = 15_000;

export class GitHubReleaseFeed implements ReleaseFeed {
    constructor(
        private readonly repo: {owner: string; name: string},
        /** The user's `gh`; without one, only the logged-out request is made. */
        private readonly gh?: GhRunner,
        private readonly fetchFn: typeof fetch = fetch,
    ) {}

    public async latest(): Promise<PublishedRelease | null> {
        const signedIn = await this.askGh();
        if (signedIn !== undefined) return signedIn;
        return this.askLoggedOut();
    }

    /** The release as `gh` read it; undefined when `gh` could not answer, so the logged-out request is tried. */
    private async askGh(): Promise<PublishedRelease | null | undefined> {
        if (!this.gh) return undefined;
        const result = await this.gh(['api', this.path()]);
        if (result.code === 0) {
            try {
                return parseLatestRelease(JSON.parse(result.stdout));
            } catch {
                return undefined;
            }
        }
        if (/HTTP 404/.test(result.stderr)) return null;
        return undefined;
    }

    private async askLoggedOut(): Promise<PublishedRelease | null> {
        const response = await this.fetchFn(`https://api.github.com/${this.path()}`, {
            headers: {Accept: 'application/vnd.github+json'},
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (response.status === 404) return null;
        if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
        return parseLatestRelease(await response.json());
    }

    private path(): string {
        return `repos/${this.repo.owner}/${this.repo.name}/releases/latest`;
    }
}
