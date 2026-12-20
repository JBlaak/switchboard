/**
 * The jobs that can work (#568), by id: each job's `WorkerJob` adapter is
 * registered here when it lands (#575–#578). Empty until then, so nothing
 * is sent, redrafted or checked for staleness through a job without one.
 */
import type {JobId} from '../../../domain/workforce/catalogue';
import type {WorkerJob} from '../../ports/worker-job';

export class WorkerJobRegistry {
    private readonly jobs = new Map<JobId, WorkerJob>();

    public register(job: WorkerJob): void {
        this.jobs.set(job.job, job);
    }

    public get(job: JobId): WorkerJob | null {
        return this.jobs.get(job) ?? null;
    }

    public registered(): JobId[] {
        return [...this.jobs.keys()];
    }
}
