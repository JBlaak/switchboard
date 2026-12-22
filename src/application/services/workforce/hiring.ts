/**
 * Hiring a new job from Settings › Workforce (#579): its memory is made and
 * seeded from the three hiring questions first, so its very first look
 * already reads them, then it is hired (`WorkforceService.hire`), which
 * pushes the view; the first new hire brings the office.
 */
import {jobSpec} from '../../../domain/workforce/catalogue';
import {hireRefusal, seedAnswers} from '../../../domain/workforce/hiring';
import type {JobId, NewJob} from '../../../domain/workforce/catalogue';
import type {DeskActionResult} from '../../../domain/workforce/desk';
import type {SeedAnswer} from '../../../domain/workforce/memory';

export interface HiringDeps {
    readonly workforce: {hired(): JobId[]; hire(job: NewJob): void};
    readonly memory: {hire(worker: JobId, answers: readonly SeedAnswer[]): void};
}

/** Hire `job` with its hiring answers (blank ones skipped), or say why not. */
export function hireWorker(
    deps: HiringDeps,
    job: JobId,
    answers: readonly (string | null | undefined)[],
): DeskActionResult {
    const refused = hireRefusal(job, deps.workforce.hired());
    if (refused) return {error: refused};
    try {
        deps.memory.hire(job, seedAnswers(job, answers));
    } catch (err) {
        return {error: `${jobSpec(job).name}'s memory could not be written: ${(err as Error).message}`};
    }
    deps.workforce.hire(job as NewJob);
    return {ok: true};
}
