/**
 * The phone's Plans tab (`FEATURES.plans`): the list of plans, one plan laid
 * out, and starting work from one, all answered in main.
 *
 * The list is the plans pinned on the Mac, then the open plans of every local
 * project with a running session, newest first. Plans come through
 * `PlanService`, whose 30-second cache the Mac's Plan tab and project page
 * share, so a phone opening the tab costs no GitHub budget the Mac has just
 * spent; nothing here polls; the phone asks again to refresh.
 *
 * A start goes the way the Mac's Plan tab starts one — the same sequences
 * (`plan-start/`), the same worktrees (`IssueSessionService`) and prompts —
 * but the session is launched by the phone sessions service, owned by the
 * phone from the start like an Ask Patch session. It is always local: a
 * phone is never asked about handing a start off to a VM.
 */
import {routeCandidates} from '../../domain/ask/route';
import {defaultSessionOptions, type SessionOptions} from '../../domain/launch/session-options';
import {issueOwner} from '../../domain/plan/issue-session';
import {layOutPlan, readyOnLevel} from '../../domain/plan/layout';
import {sameIssue, type IssueKey, type PlanSummary} from '../../domain/plan/model';
import {byRecency, sessionRecency} from '../../domain/project/project-recency';
import {worktreeParentPath} from '../../domain/project/project-path';
import {isRemoteProjectPath} from '../../domain/project/remote-target';
import {sameRepository} from '../../domain/project/repo-url';
import {phoneExistingBranch, phonePlan, phonePlanSections, type ProjectPlans} from '../../domain/phone/plans';
import {shortRef} from '../../domain/plan/warning-text';
import {startIssueSessionWith, type StartIssueSessionSteps} from './plan-start/start-issue-session';
import {levelStartLine, startLevelWith} from './plan-start/start-level';
import {startMapLauncherWith} from './plan-start/start-map-launcher';
import type {ClientMessage, PhoneIssueRef, PhonePlanStart, ServerMessage} from '../../domain/phone/protocol';
import type {Project} from '../../domain/project/project';
import type {IssuePlanPin} from '../../domain/project/project-list';
import type {RouteCandidate} from '../../domain/ask/model';
import type {EffectiveSettings} from '../../domain/settings/settings';
import type {SessionRegistry} from '../model/session-registry';
import type {Logger} from '../ports/logger';
import type {IssueSessionService} from './issue-session-service';
import type {PlanService} from './plan-service';

export type PlanRequest = Extract<ClientMessage, {type: 'plans-list' | 'plan-get' | 'plan-start'}>;

/**
 * What the phone sessions service lends a request: an answer to the phone
 * that asked (dropped once it has gone), and a launch that makes the session
 * the phone's from the start, at the size it sent.
 */
export interface PlanRequestContext {
    send(message: ServerMessage): void;
    launch(projectPath: string, options: SessionOptions): Promise<{sessionId: string} | {error: string}>;
}

export interface PhonePlansServiceDeps {
    plans: Pick<PlanService, 'plan' | 'plansIn' | 'repositoryOf'>;
    issueSessions: Pick<IssueSessionService, 'issueSessions' | 'prepareIssueWorktree'>;
    /** The GitHub plans pinned on the Mac (`SessionRepository`), oldest pin first. */
    pinnedPlans: {getPinnedIssuePlans(): IssuePlanPin[]};
    /** Every project with its session rows: which are local, and how recently each was worked in. */
    projects: {list(showArchived: boolean): Project[]};
    registry: Pick<SessionRegistry, 'get' | 'find'>;
    /** The ids with a live PTY: the phone's running list. */
    running: {runningSessionIds(): string[]};
    settings: {effective(projectPath: string): EffectiveSettings};
    log: Logger;
}

export class PhonePlansService {
    constructor(private readonly deps: PhonePlansServiceDeps) {}

    public async message(context: PlanRequestContext, message: PlanRequest): Promise<void> {
        switch (message.type) {
            case 'plans-list':
                return this.list(context);
            case 'plan-get':
                return this.get(context, message.repository, message.number, message.projectPath);
            case 'plan-start':
                return this.start(context, message.requestId, message.projectPath, message.plan, message.start);
        }
    }

    // ── The list ──

    private async list(context: PlanRequestContext): Promise<void> {
        try {
            context.send({type: 'plans', sections: await this.sections()});
        } catch (err) {
            this.deps.log.warn(`[phone] plans list: ${(err as Error).message}`);
            context.send({type: 'plans', sections: [], error: 'The plans could not be read.'});
        }
    }

    private async sections() {
        const {plans, pinnedPlans} = this.deps;
        const pins = pinnedPlans.getPinnedIssuePlans();
        const projects = await this.projectRepositories();

        // Every repository once: a pinned plan's repository is often a listed project's too, and shares its read.
        const reads = new Map<string, Promise<PlanSummary[] | null>>();
        const openPlans = (repository: string) => {
            const key = repository.toLowerCase();
            let read = reads.get(key);
            if (!read) {
                read = plans.plansIn(repository, false).catch(() => null);
                reads.set(key, read);
            }
            return read;
        };
        const [pinnedLists, projectLists] = await Promise.all([
            Promise.all(pins.map((pin) => openPlans(pin.repository))),
            Promise.all(projects.map(({repository}) => openPlans(repository))),
        ]);

        const projectPlans: ProjectPlans[] = projects.map(({projectPath}, i) => ({
            projectPath,
            plans: projectLists[i]!,
        }));
        return phonePlanSections(
            pins,
            (pin) => pinnedLists[pins.indexOf(pin)]?.find((summary) => sameIssue(summary, pin)),
            projectPlans,
        );
    }

    /**
     * The local projects with a running session, newest session first, each
     * with its GitHub repository. A session in one of a project's worktrees
     * counts for the project. A project that is no GitHub repository is left
     * out, and of two checkouts of one repository only the first stays.
     */
    private async projectRepositories(): Promise<{projectPath: string; repository: string}[]> {
        const {projects, registry, running, plans} = this.deps;
        const live = new Set<string>();
        for (const sessionId of running.runningSessionIds()) {
            const path = registry.get(sessionId)?.projectPath;
            if (!path || isRemoteProjectPath(path)) continue;
            live.add(worktreeParentPath(path) ?? path);
        }
        const mostRecent = byRecency(sessionRecency(projects.list(true)), (c: RouteCandidate) => c.projectPath);
        const paths = routeCandidates(projects.list(false))
            .sort(mostRecent)
            .map((candidate) => candidate.projectPath)
            .filter((path) => live.has(path));

        const repositories = await Promise.all(paths.map((path) => plans.repositoryOf(path).catch(() => null)));
        const kept: {projectPath: string; repository: string}[] = [];
        paths.forEach((projectPath, i) => {
            const repository = repositories[i];
            if (!repository || kept.some((other) => sameRepository(other.repository, repository))) return;
            kept.push({projectPath, repository});
        });
        return kept;
    }

    // ── One plan ──

    private async get(context: PlanRequestContext, repository: string, number: number, projectPath: string) {
        const plan = await this.deps.plans.plan(repository, number).catch(() => null);
        if (!plan) {
            context.send({type: 'plan-error', repository, number, error: unreadable(repository, number)});
            return;
        }
        const owners = await this.owners(plan.repository);
        context.send({
            type: 'plan',
            plan: phonePlan(plan, projectPath, (issue) => this.runningOwner(owners, issue)),
        });
    }

    /** `owner/repo#n` → the session that owns it (S1); empty when it could not be said. */
    private async owners(repository: string): Promise<Record<string, string>> {
        try {
            return await this.deps.issueSessions.issueSessions(repository);
        } catch (err) {
            this.deps.log.warn(`[phone] issue sessions of ${repository}: ${(err as Error).message}`);
            return {};
        }
    }

    /** The issue's owner under the id the phone knows it by, only while it is in the phone's running list. */
    private runningOwner(owners: Readonly<Record<string, string>>, issue: IssueKey): string | null {
        const owner = issueOwner(owners, issue);
        return owner ? this.running(owner) : null;
    }

    /** A session's current id, when it is running; null otherwise. */
    private running(sessionId: string): string | null {
        const current = this.deps.registry.find(sessionId)?.key;
        return current && this.deps.running.runningSessionIds().includes(current) ? current : null;
    }

    // ── Starting ──

    private async start(
        context: PlanRequestContext,
        requestId: string,
        projectPath: string,
        planRef: PhoneIssueRef,
        start: PhonePlanStart,
    ): Promise<void> {
        const fail = (reason: string, existing?: Extract<ServerMessage, {type: 'plan-start-failed'}>['existing']) => {
            this.deps.log.info(`[phone] plan start ${requestId} refused: ${reason}`);
            context.send({type: 'plan-start-failed', requestId, reason, ...(existing ? {existing} : {})});
        };
        const started = (sessionId: string, warning?: string) =>
            context.send({type: 'plan-started', requestId, sessionId, ...(warning ? {warning} : {})});

        if (isRemoteProjectPath(projectPath)) return fail('Plans on a VM or over SSH can’t be started from the phone.');
        if (!this.deps.projects.list(true).some((project) => project.projectPath === projectPath))
            return fail('That project isn’t on this Mac.');

        const steps = this.steps(context);
        if (start.kind === 'launcher') {
            const result = await startMapLauncherWith(steps, {
                projectPath,
                plan: planRef,
                launcher: start.launcher,
            });
            return result.ok ? started(result.sessionId) : fail(result.reason);
        }

        const plan = await this.deps.plans.plan(planRef.repository, planRef.number).catch(() => null);
        if (!plan) return fail(unreadable(planRef.repository, planRef.number));

        if (start.kind === 'issue') {
            const issue = {repository: start.repository, number: start.number};
            if (!plan.issues.some((candidate) => sameIssue(candidate, issue)))
                return fail(`${shortRef(plan, issue)} is not part of ${shortRef(plan, plan)}.`);
            const result = await startIssueSessionWith(steps, {
                projectPath,
                issue,
                plan,
                ...(start.existing ? {existing: start.existing} : {}),
            });
            if (result.ok) return started(result.sessionId, result.warning);
            const existing = result.existing;
            return fail(
                result.reason,
                existing
                    ? phoneExistingBranch(existing, existing.sessionId ? this.running(existing.sessionId) : null)
                    : undefined,
            );
        }

        // Start level: the current level's Ready issues, as the Mac's Start level takes them.
        if (plan.wayfinder) return fail('A wayfinder map has no Start level: start a ticket or a launcher instead.');
        const layout = layOutPlan(plan);
        if (layout.current === null) return fail('Every level of this plan is cleared.');
        const issues = readyOnLevel(layout, layout.current);
        if (!issues.length) return fail(`Nothing on level ${layout.current} is ready to start.`);
        const report = await startLevelWith(steps, {projectPath, plan, level: layout.current, issues});
        const failures = report.failed.map((failed) => `${shortRef(plan, failed.issue)}: ${failed.reason}`);
        if (!report.sessionId) return fail([levelStartLine(report), ...failures].join(' '));
        return started(report.sessionId, failures.length ? [levelStartLine(report), ...failures].join(' ') : undefined);
    }

    /** The sequences' steps: main's worktrees, the project's defaults, and the phone's own launch. */
    private steps(context: PlanRequestContext): StartIssueSessionSteps {
        const {issueSessions, settings} = this.deps;
        return {
            prepare: (request) => issueSessions.prepareIssueWorktree(request),
            defaultOptions: async (projectPath) => defaultSessionOptions(settings.effective(projectPath)),
            launch: async (projectPath, options) => {
                const launched = await context.launch(projectPath, options);
                return 'error' in launched
                    ? {ok: false, reason: launched.error}
                    : {ok: true, sessionId: launched.sessionId};
            },
        };
    }
}

/** Why a plan is not there: GitHub could not be asked, or has no such issue. */
function unreadable(repository: string, number: number): string {
    return `Couldn’t read ${repository}#${number} from GitHub.`;
}
