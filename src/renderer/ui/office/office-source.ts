/**
 * Where the office's model comes from (#572): the workforce core's store
 * slice (#568). The office shows once a new job is hired (`officeShown`);
 * until then the empty screen keeps the Patch family. The break is the
 * core's (#570).
 *
 * For a look at the office in development without hiring anyone,
 * `localStorage['sb.office-preview']` set to `'1'` shows it with a demo
 * workforce (the design's line-up, Patsy not hired), and a demo driver that
 * puts a note up every 20 s, has three hires talk a date through and has
 * someone fetch water now and then, so the walks can be seen; `'break'` shows the break view. The preview takes a
 * break on battery, as the core will.
 *
 * The idle sessions on the sofa are real: the sessions with a live terminal,
 * not snoozed, that are neither working nor waiting on the user.
 */
import {useEffect, useMemo, useState} from 'react';
import {HIDDEN_OFFICE, NO_BREAK, officeModelOf, officeViewOfCore} from '../../../domain/office/model';
import {familyMembersIn} from '../../state/family-members';
import {sessionMap} from '../../state/session-store';
import {rendererPower} from '../../lib/power';
import {useStore} from '../use-store';
import type {RendererState} from '../../state/root';
import type {HuddlePart} from '../../../domain/office/huddle-play';
import type {OfficeBreak, OfficeModel, OfficeSofaSession, WorkforceView} from '../../../domain/office/model';

export const OFFICE_PREVIEW_KEY = 'sb.office-preview';

type Preview = 'off' | 'live' | 'break';

function readPreview(): Preview {
    try {
        const value = localStorage.getItem(OFFICE_PREVIEW_KEY);
        return value === '1' ? 'live' : value === 'break' ? 'break' : 'off';
    } catch {
        return 'off';
    }
}

const NO_SESSIONS: OfficeSofaSession[] = [];

function idleSessionsOf(state: RendererState): OfficeSofaSession[] {
    return familyMembersIn(state, sessionMap.values())
        .filter((member) => member.status === 'idle' || member.status === 'ready')
        .map((member) => ({id: member.id, name: member.name}));
}

function sameSessions(a: OfficeSofaSession[], b: OfficeSofaSession[]): boolean {
    return a.length === b.length && a.every((session, i) => session.id === b[i]!.id && session.name === b[i]!.name);
}

// ── The preview's demo workforce ──

type DemoWorker = WorkforceView['workers'][number];

const DEMO_WORKERS: readonly DemoWorker[] = [
    {id: 'merge', job: 'merge', name: 'Pax', hired: true, statusLine: 'Landing #556', activity: 'working'},
    {id: 'bug', job: 'bug', name: 'Patrick', hired: true, statusLine: 'Next look 12:30', activity: 'idle'},
    {id: 'issue', job: 'issue', name: 'Patience', hired: true, statusLine: 'Next look 13:00', activity: 'idle'},
    {id: 'schedule', job: 'schedule', name: 'Pa', hired: true, statusLine: 'Tonight 03:00', activity: 'idle'},
    {id: 'reviewer', job: 'reviewer', name: 'Patricia', hired: true, statusLine: 'Reading #812', activity: 'idle'},
    {
        id: 'correspondent',
        job: 'correspondent',
        name: 'Pattie',
        hired: true,
        statusLine: 'Next look 14:00',
        activity: 'idle',
    },
    {id: 'secretary', job: 'secretary', name: 'Patsy', hired: false, statusLine: 'Prep for 15:00', activity: 'idle'},
    {id: 'runner', job: 'runner', name: 'Paz', hired: true, statusLine: 'Bump Kotlin…', activity: 'working'},
];

/** How often the demo driver puts a note up. */
const DEMO_TICK_MS = 20_000;

/** In the preview a worker gets thirsty sooner, so the cooler walk shows up. */
const DEMO_WATER_AFTER_MS = 45_000;

/** What Pattie, Patsy and Paz say to each other in the demo, the design's example. */
const DEMO_TALK: HuddlePart['lines'] = [
    {
        from: 'correspondent',
        to: 'secretary',
        text: 'Sam wants an hour for the release demo, 6 to 8 January. When is there room?',
    },
    {from: 'secretary', to: 'runner', text: 'What is still due before the release demo?'},
    {from: 'runner', to: 'secretary', text: 'Two release chores, both due Wednesday 6 January.'},
    {from: 'secretary', to: 'correspondent', text: 'Then Thursday 7 January, 10:00 to 11:00. That morning is free.'},
];

/** How often a line of the demo's talk is said. */
const DEMO_LINE_MS = 1_500;

interface Demo {
    /** How much of the talk was said; null before it starts. */
    talk: {id: string; said: number} | null;
    notes: {workerId: string}[];
    /** Patsy is hired for a while now and then, so she walks in from the door. */
    patsyHired: boolean;
}

const NOTE_TAKERS = ['reviewer', 'correspondent', 'bug', 'issue', 'schedule'];

/**
 * The demo driver: every tick a worker puts a note up (the board keeps two to
 * four: answered ones come down, so the same worker can walk again later),
 * and every eighth tick Patsy is hired or let go.
 */
function useDemo(on: boolean): Demo {
    const [demo, setDemo] = useState<Demo>({
        talk: null,
        notes: [{workerId: 'bug'}, {workerId: 'issue'}],
        patsyHired: false,
    });
    useEffect(() => {
        if (!on) return;
        let turn = 0;
        const timer = setInterval(() => {
            if (document.hidden || !document.hasFocus()) return;
            turn++;
            setDemo((now) => {
                const kept = now.notes.length >= 4 ? now.notes.slice(2) : now.notes;
                const up = new Set(kept.map((note) => note.workerId));
                const order = [...NOTE_TAKERS.slice(turn % NOTE_TAKERS.length), ...NOTE_TAKERS];
                const next = order.find((id) => !up.has(id));
                return {
                    // Every eighth tick, right after Patsy came in.
                    talk: turn % 8 === 3 ? {id: `demo-${turn}`, said: 1} : now.talk,
                    notes: next ? [...kept, {workerId: next}] : kept,
                    patsyHired: turn % 8 === 2 ? true : turn % 8 === 6 ? false : now.patsyHired,
                };
            });
        }, DEMO_TICK_MS);
        return () => clearInterval(timer);
    }, [on]);
    // The talk itself is over in seconds: the office is still playing it long after.
    const {talk} = demo;
    useEffect(() => {
        if (!talk || talk.said > DEMO_TALK.length) return;
        const timer = setTimeout(
            () => setDemo((now) => ({...now, talk: now.talk && {...now.talk, said: now.talk.said + 1}})),
            DEMO_LINE_MS,
        );
        return () => clearTimeout(timer);
    }, [talk]);
    return demo;
}

function useBattery(): boolean {
    const [onBattery, setOnBattery] = useState(rendererPower.onBattery());
    useEffect(() => rendererPower.subscribe(() => setOnBattery(rendererPower.onBattery())), []);
    return onBattery;
}

function breakOf(preview: Preview, onBattery: boolean): OfficeBreak {
    if (preview === 'break') {
        const until = new Date();
        if (until.getHours() >= 8) until.setDate(until.getDate() + 1);
        until.setHours(8, 0, 0, 0);
        return {on: true, reason: 'hand', until: until.getTime()};
    }
    if (onBattery) return {on: true, reason: 'battery', until: null};
    return NO_BREAK;
}

export interface OfficeSource {
    model: OfficeModel;
    /** Shorter idle before water, in the preview. */
    waterAfterMs?: number;
}

/** The office's model as it stands: the workforce's, or the development preview's. */
export function useOfficeSource(): OfficeSource {
    const [preview] = useState(readPreview);
    const core = useStore((state) => state.workforce.view);
    const real = core.officeShown;
    const on = real || preview !== 'off';
    const sessions = useStore((state) => (on ? idleSessionsOf(state) : NO_SESSIONS), sameSessions);
    const demo = useDemo(preview === 'live');
    const onBattery = useBattery();
    const model = useMemo(() => {
        if (real) return officeModelOf(officeViewOfCore(core), sessions);
        if (!on) return HIDDEN_OFFICE;
        const workers = DEMO_WORKERS.map((worker) =>
            worker.job === 'secretary' ? {...worker, hired: demo.patsyHired} : worker,
        );
        return officeModelOf(
            {
                officeShown: true,
                workers,
                notes: demo.notes,
                break: breakOf(preview, onBattery),
                huddles: demo.talk
                    ? [
                          {
                              id: demo.talk.id,
                              lead: 'correspondent',
                              lines: DEMO_TALK.slice(0, demo.talk.said),
                              ended: demo.talk.said > DEMO_TALK.length,
                          },
                      ]
                    : [],
            },
            sessions,
        );
    }, [real, core, on, preview, demo, onBattery, sessions]);
    return on && !real ? {model, waterAfterMs: DEMO_WATER_AFTER_MS} : {model};
}
