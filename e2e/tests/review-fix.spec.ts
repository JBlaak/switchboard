/**
 * Fix it on the review page, through the wired app: the user says what should
 * change on a pull request, and a new session for it is in the sidebar, in a
 * real worktree on the PR's branch, started on the PR and their words.
 *
 * What each side refuses, and the prompt, are unit tested
 * (test/pull-request-session.test.ts, test/review-page-service.test.ts); the
 * box is component tested (component/tests/review-story.spec.ts). GitHub is a
 * stand-in: `gh` answers for the one PR, and the repository's ssh command
 * serves a bare repository beside the fixture home.
 */
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {test as base, expect} from '../support/test';
import {launchedKeys, waitForNewLaunch} from '../support/fake-cli';
import {FIXTURE_NOW, fixtureHome} from '../support/fixture-home';
import {sessionItem} from '../support/session-list';
import {P, standardFixture} from '../fixtures/standard';
import type {FixtureHome} from '../support/fixture-home';
import type {Note} from '../../src/domain/workforce/notes';
import type {StoryNote} from '../../src/domain/workforce/review-story';

const HEAD = 'a'.repeat(40);
const BRANCH = 'delivery-date';

const DRAFT: StoryNote = {
    kind: 'story',
    owner: 'colleague',
    repository: 'acme/api',
    number: 42,
    prTitle: 'Show the delivery date',
    url: 'https://github.com/acme/api/pull/42',
    author: 'jane',
    headSha: HEAD,
    baseSha: 'b'.repeat(40),
    checks: 'success',
    above: 0,
    worktree: null,
    story: {
        headline: 'The cart says when an order arrives.',
        quick: null,
        answers: [],
        behaviours: [],
        decisions: [],
        findings: [],
        diagram: null,
    },
    notPrepared: null,
    screenshots: [],
};

const NOTE: Note = {
    id: 'note-42',
    worker: 'reviewer',
    kind: 'prepared',
    title: 'Show the delivery date',
    detail: '',
    draft: DRAFT,
    source: {key: 'review:acme/api#42', version: HEAD},
    sessionId: null,
    createdAt: FIXTURE_NOW - 3_600_000,
    answeredAt: null,
    state: 'for-you',
    outcome: null,
    sentLink: null,
    reason: null,
    changes: [],
    redrafting: false,
    memoryDiff: null,
};

function git(cwd: string, ...args: string[]): string {
    const result = spawnSync('git', ['-c', 'user.name=E2E', '-c', 'user.email=e2e@example.com', ...args], {
        cwd,
        encoding: 'utf8',
    });
    if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
}

function script(file: string, lines: string[]): void {
    fs.writeFileSync(file, ['#!/bin/sh', ...lines, ''].join('\n'), {mode: 0o755});
}

/** The project cloned from "GitHub", where the PR's branch has a commit the clone has not seen. */
function makeGitHub(home: FixtureHome): void {
    const bare = path.join(home.root, 'github.git');
    const ssh = path.join(home.root, 'github-ssh');
    const project = home.projectPath(P.acmeApi);
    git(home.root, 'init', '-q', '--bare', '-b', 'main', bare);
    script(ssh, [`exec git-upload-pack '${bare}'`]);

    git(project, 'init', '-q', '-b', 'main');
    git(project, 'commit', '-q', '--allow-empty', '-m', 'Initial commit');
    git(project, 'push', '-q', bare, 'main');
    git(project, 'commit', '-q', '--allow-empty', '-m', 'Show the delivery date');
    git(project, 'push', '-q', bare, `main:${BRANCH}`);
    git(project, 'reset', '-q', '--hard', 'HEAD~1');
    git(project, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
    git(project, 'config', 'core.sshCommand', ssh);

    const pr = {state: 'open', merged: false, head: HEAD, base: DRAFT.baseSha, branch: BRANCH, repository: 'acme/api'};
    script(path.join(home.binDir, 'gh'), [
        `case "$*" in *repos/acme/api/pulls/42*) echo '${JSON.stringify(pr)}';; *) exit 1;; esac`,
    ]);
}

const test = base.extend({
    home: async ({fixture}, use) => {
        const home = fixtureHome(fixture);
        makeGitHub(home);
        await use(home);
        home.dispose();
    },
});

test.use({fixture: {...standardFixture(), workerNotes: [NOTE]}});

test('Fix it puts a new session for the pull request in the sidebar, started on what the user asked', async ({
    page,
    home,
}) => {
    /* Given: the PR open on the review page */
    await page.getByTestId('workforce-line').click();
    await page.getByRole('region', {name: 'The board'}).getByRole('button', {name: 'Open', exact: true}).click();
    await expect(page.getByRole('region', {name: /^Review api #42/})).toBeVisible();
    const before = launchedKeys(home);

    /* When */
    await page.getByRole('button', {name: 'Fix it…'}).click();
    await page.getByLabel('What should change?').fill("Show the time too.\nDon't change the date's format.");
    await page.getByRole('button', {name: 'Start session'}).click();

    /* Then: Claude runs in a worktree on the PR's branch, at the commit only GitHub had */
    const claude = await waitForNewLaunch(home, 'claude', before);
    const {cwd, argv} = await claude.launched();
    const worktree = path.join(home.projectPath(P.acmeApi), '.claude/worktrees', BRANCH);
    expect(fs.realpathSync(cwd)).toBe(fs.realpathSync(worktree));
    expect(git(worktree, 'branch', '--show-current')).toBe(BRANCH);
    expect(git(worktree, 'log', '-1', '--format=%s')).toBe('Show the delivery date');

    /* Then: it was told the PR and the user's words, as typed */
    const prompt = argv.find((arg) => arg.startsWith('Fix pull request #42 of acme/api'));
    expect(prompt).toContain(DRAFT.url);
    expect(prompt).toContain("Show the time too.\nDon't change the date's format.");

    /* Then: it is in the sidebar, and the page says so */
    await expect(sessionItem(page, claude.key)).toBeVisible();
    await expect(page.getByTestId('review-notice')).toContainText('A new session is fixing api #42.');

    /* When: its row is opened */
    await sessionItem(page, claude.key).click();

    /* Then: the running session is attached to, not started again */
    await expect(page.locator('.xterm').first()).toBeVisible();
    expect(claude.launches()).toHaveLength(1);
});
