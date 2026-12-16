/**
 * A session landing a pull request, through Switchboard's `land` tool.
 *
 * The call goes to the Merging host, as Land it on a row does, so it lands on
 * this Mac or on the VM that merges, and is judged the same way, but for the
 * user's own PRs only (`land-tool` says why): the session reads back where the
 * PR landed, or why it did not. A land that takes tells
 * the window, which launches the rocket from the session's row, as Land it
 * does.
 */
import {landOutcome, type LandInput} from '../../domain/merge-manager/land-tool';
import type {ArchiveToolOutcome} from '../../domain/session/archive-tool';
import type {LandOptions} from '../../domain/merge-manager/landed';
import type {SessionRegistry} from '../model/session-registry';
import type {Logger} from '../ports/logger';
import type {RendererGateway} from '../ports/renderer-gateway';
import type {LandResult} from './merge-manager-service';

export interface LandToolServiceDeps {
    mergeManager: {land(repository: string, number: number, options: LandOptions): Promise<LandResult>};
    registry: Pick<SessionRegistry, 'find'>;
    renderer: Pick<RendererGateway, 'sessionLanded'>;
    log: Logger;
}

export class LandToolService {
    constructor(private readonly deps: LandToolServiceDeps) {}

    /** The session launched as `launchId` asked to land `input`. */
    public async land(launchId: string, input: LandInput): Promise<ArchiveToolOutcome> {
        const result = await this.deps.mergeManager.land(input.repository, input.number, {ownOnly: true});
        this.deps.log.info(
            `[land-tool] session=${launchId} landed ${input.repository}#${input.number}: ` +
                (result.ok ? 'landed' : result.reason),
        );
        const found = result.ok ? this.deps.registry.find(launchId) : undefined;
        if (found) this.deps.renderer.sessionLanded(found.session.realSessionId || found.key);
        return landOutcome(input, result);
    }
}
