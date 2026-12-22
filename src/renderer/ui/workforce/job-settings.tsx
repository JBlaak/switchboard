/**
 * A job's own settings on its desk (#559: they live on the desk, under "How
 * <name> works"). None exist yet: each job child (#575 Reviewer, #576
 * Correspondent, #577 Secretary, #578 Task runner) adds its section here,
 * keyed by its job, and the desk draws it between the facts and the share.
 */
import type {JSX} from 'react';
import type {JobId} from '../../../domain/workforce/catalogue';

export interface JobSettingsProps {
    readonly worker: JobId;
}

export const JOB_SETTINGS: Partial<Record<JobId, (props: JobSettingsProps) => JSX.Element | null>> = {};
