/**
 * Before and after pictures of a PR: which pages to capture, and what the
 * user told Switchboard about a project that cannot be guessed. Pure; the
 * running is `ReviewScreens` (application/services/workforce).
 *
 * Only for Laravel projects. A page is found by walking from the changed
 * files to what uses them (imports, `@include`, `<x-…>`, `@vite`) until a
 * controller renders it, and from there to its route. Behind a route that
 * leaves the address to the front end, react-router's own routes are read
 * too, the ones without a parameter; others come from the settings.
 */
import type {BeforeAfter} from './review-story';

export const MAX_PAGES = 6;
/** With nothing but shared styles or a layout changed, a few pages show it. */
const MAX_BROAD_PAGES = 3;

// ── The settings file ──

export interface ScreenPage {
    readonly name: string;
    /** `/clients`, or `/clients/{id}`: a parameter is filled in from a link the app shows. */
    readonly path: string;
    /** Starts of the paths this page shows; without them it is only used for shared changes. */
    readonly files: readonly string[];
}

export interface ScreenSettings {
    readonly database: 'sqlite' | 'mysql' | null;
    /** Artisan commands that fill the database; null for `db:seed`. */
    readonly seed: readonly string[] | null;
    /** The seeded user to sign in as; null for the first one, false to stay signed out. */
    readonly signIn: string | false | null;
    readonly env: Readonly<Record<string, string>>;
    readonly pages: readonly ScreenPage[];
}

export const NO_SCREEN_SETTINGS: ScreenSettings = {database: null, seed: null, signIn: null, env: {}, pages: []};

/**
 * One repository's part of the settings file, `review-screens.json` in the data dir:
 *
 *     {"MoveLab-Studio/Planner": {
 *         "database": "mysql",
 *         "seed": ["db:seed --class=DemoSeeder"],
 *         "signIn": "dev@example.com",
 *         "env": {"FEATURE_X": "true"},
 *         "pages": [{"name": "Clients", "path": "/app/clients", "files": ["resources/js/app/"]}]
 *     }}
 *
 * Every key may be left out. What cannot be read is as if it was not there.
 */
export function readScreenSettings(text: string | null, repository: string): ScreenSettings {
    let all: unknown;
    try {
        all = JSON.parse(text ?? '');
    } catch {
        return NO_SCREEN_SETTINGS;
    }
    const key = Object.keys(record(all)).find((name) => name.toLowerCase() === repository.toLowerCase());
    const raw = record(key ? record(all)[key] : null);
    return {
        database: raw.database === 'sqlite' || raw.database === 'mysql' ? raw.database : null,
        seed: Array.isArray(raw.seed) ? strings(raw.seed) : null,
        signIn: raw.signIn === false || (typeof raw.signIn === 'string' && raw.signIn) ? raw.signIn : null,
        env: Object.fromEntries(
            Object.entries(record(raw.env)).flatMap(([name, value]) =>
                /^\w+$/.test(name) && typeof value === 'string' ? [[name, value]] : [],
            ),
        ),
        pages: (Array.isArray(raw.pages) ? raw.pages : []).flatMap((entry): ScreenPage[] => {
            const page = record(entry);
            if (typeof page.path !== 'string' || !/^\/(?!\/)/.test(page.path)) return [];
            const name = typeof page.name === 'string' && page.name ? page.name : page.path;
            return [{name, path: page.path, files: Array.isArray(page.files) ? strings(page.files) : []}];
        }),
    };
}

// ── What changed ──

/** Laravel, by its `artisan` file and the framework in `composer.json`. */
export function isLaravel(files: readonly string[], composerJson: string | null): boolean {
    if (!files.includes('artisan') || !composerJson) return false;
    try {
        return 'laravel/framework' in record(record(JSON.parse(composerJson)).require);
    } catch {
        return false;
    }
}

const TEST_FILE = /(^|\/)(__tests__|tests?)\/|\.(test|spec|stories|d)\.[jt]sx?$/;

/** The changed files a user could see something of. */
export function visibleFiles(changed: readonly string[]): string[] {
    return changed.filter(
        (path) =>
            /^resources\/.+\.(php|[jt]sx?|vue|svelte|css|s[ac]ss|less|svg|png|jpe?g|webp)$/.test(path) &&
            !/^resources\/views\/(emails?|mail|pdfs?)\//.test(path) &&
            !TEST_FILE.test(path),
    );
}

/** The files `planPages` has to read. */
export function isPlanSource(path: string): boolean {
    return /^(resources\/.+\.(php|[jt]sx?|vue|svelte|css|s[ac]ss|less)|(app|routes)\/.+\.php)$/.test(path);
}

// ── The pages ──

/** A line of `php artisan route:list --json`. */
export interface AppRoute {
    readonly method: string;
    readonly uri: string;
    readonly action: string;
    readonly middleware: readonly string[];
}

export interface PlannedPage {
    readonly name: string;
    /** A `{parameter}` is still to be filled in. */
    readonly path: string;
    /** Only for someone who is not signed in, such as the sign-in page. */
    readonly guest: boolean;
}

export function readRoutes(output: string): AppRoute[] {
    const start = output.indexOf('[');
    let raw: unknown;
    try {
        raw = JSON.parse(output.slice(Math.max(start, 0)));
    } catch {
        return [];
    }
    return (Array.isArray(raw) ? raw : []).flatMap((entry): AppRoute[] => {
        const {method, uri, action, middleware} = record(entry);
        if (typeof method !== 'string' || typeof uri !== 'string') return [];
        return [
            {
                method,
                uri: `/${uri.replace(/^\/+/, '')}`,
                action: typeof action === 'string' ? action : 'Closure',
                middleware: Array.isArray(middleware) ? strings(middleware) : [],
            },
        ];
    });
}

export interface PagePlanInput {
    readonly changed: readonly string[];
    readonly routes: readonly AppRoute[];
    /** Path to text of the files `isPlanSource` names, at the head. */
    readonly sources: ReadonlyMap<string, string>;
    readonly settings: ScreenSettings;
}

/** At most `MAX_PAGES` pages: the ones the settings name for the changed files, then the found ones, nearest first. */
export function planPages({changed, routes, sources, settings}: PagePlanInput): PlannedPage[] {
    const visible = visibleFiles(changed);
    if (visible.length === 0) return [];
    const named = settings.pages.filter((page) => page.files.some((start) => visible.some((f) => f.startsWith(start))));
    const found = foundPages(visible, routes, sources);
    const pages = [...named.map((page) => ({name: page.name, path: page.path, guest: false})), ...found];
    if (pages.length > 0) return unique(pages).slice(0, MAX_PAGES);

    const shared = settings.pages.filter((page) => page.files.length === 0);
    if (shared.length > 0) {
        return unique(shared.map((page) => ({name: page.name, path: page.path, guest: false}))).slice(0, MAX_PAGES);
    }
    const broad = [...renders(sources)].flatMap((render) => routesOf(render, routes));
    return unique([...routes.filter((r) => r.uri === '/' && r.method.includes('GET')), ...broad].map(toPage))
        .filter((page) => !page.path.includes('{') && !page.guest)
        .slice(0, MAX_BROAD_PAGES);
}

/** The routes whose page uses one of the files, fewest steps first; pages of a front end's own router before them. */
function foundPages(
    files: readonly string[],
    routes: readonly AppRoute[],
    sources: ReadonlyMap<string, string>,
): PlannedPage[] {
    const users = usersOf(sources);
    const rendered = renders(sources);
    const routesUsing = (used: ReadonlySet<string>) =>
        [...used].flatMap((file) =>
            rendered.filter((render) => render.file === file).flatMap((render) => routesOf(render, routes)),
        );
    const affected = reachedFrom(files, users);
    const inFrontEnd = [...affected].flatMap((router) => {
        const paths = frontEndPaths(router, affected, sources);
        if (paths.length === 0) return [];
        const shells = routesUsing(reachedFrom([router], users)).filter((route) => CATCH_ALL.test(route.uri));
        return shells.flatMap((shell) => {
            const root = shell.uri.replace(CATCH_ALL, '');
            return paths.map((path) =>
                toPage({...shell, uri: path === root || path.startsWith(`${root}/`) ? path : root + path}),
            );
        });
    });
    return [...inFrontEnd, ...routesUsing(affected).map(toPage)];
}

/** The files and everything that uses them, nearest first. */
function reachedFrom(files: readonly string[], users: ReadonlyMap<string, ReadonlySet<string>>): Set<string> {
    const reached = new Set(files);
    // A set goes on to what is added while it is walked.
    for (const file of reached) for (const user of users.get(file) ?? []) reached.add(user);
    return reached;
}

/** A Laravel route that leaves the rest of the address to the front end: `/app/{path?}`. */
const CATCH_ALL = /\/\{\w+\?\}$/;

/** The addresses of a react-router file's routes that show one of `affected`; only those without a parameter. */
function frontEndPaths(router: string, affected: ReadonlySet<string>, sources: ReadonlyMap<string, string>): string[] {
    const text = sources.get(router) ?? '';
    if (!text.includes('<Route')) return [];
    const shown = new Set(
        [...text.matchAll(/\bimport\s+([^'";]+?)\s+from\s+['"]([^'"]+)['"]/g)].flatMap(([, names, from]) =>
            affected.has(importedFile(router, from!, sources) ?? '') ? names!.match(/\w+/g)! : [],
        ),
    );
    const found: string[] = [];
    const parents: string[] = [];
    for (const [tag] of text.matchAll(/<Route\b(?:[^<>{}]|\{[^{}]*\})*>|<\/Route>/g)) {
        if (tag === '</Route>') {
            parents.pop();
            continue;
        }
        const own = /\bpath=\{?["']([^"']*)["']/.exec(tag)?.[1] ?? '';
        const path = own.startsWith('/') ? own : [parents.at(-1) ?? '', own].filter(Boolean).join('/');
        const component = /\belement=\{\s*<(\w+)/.exec(tag)?.[1];
        if (own && component && shown.has(component) && !/[:*]/.test(path)) found.push(`/${path.replace(/^\/+/, '')}`);
        if (!tag.endsWith('/>')) parents.push(path);
    }
    return found;
}

/** For each file, the files that use it. */
function usersOf(sources: ReadonlyMap<string, string>): Map<string, Set<string>> {
    const users = new Map<string, Set<string>>();
    for (const [path, text] of sources) {
        if (!path.startsWith('resources/')) continue;
        for (const used of path.endsWith('.php') ? bladeUses(text, sources) : scriptUses(path, text, sources)) {
            if (!users.has(used)) users.set(used, new Set());
            users.get(used)!.add(path);
        }
    }
    return users;
}

function bladeUses(text: string, sources: ReadonlyMap<string, string>): string[] {
    const views = [
        ...text.matchAll(/@(?:extends|include\w*|component|each)\s*\(\s*(?:[^'"()]*,\s*)?['"]([\w./-]+)['"]/g),
    ].map((match) => viewFile(match[1]!));
    const tags = [...text.matchAll(/<x-([\w.-]+)/g)].map((match) => viewFile(`components.${match[1]!}`));
    const assets = [...text.matchAll(/['"](resources\/[^'"]+)['"]/g)].map((match) => match[1]!);
    return [...views, ...tags, ...assets].filter((file) => sources.has(file));
}

function scriptUses(path: string, text: string, sources: ReadonlyMap<string, string>): string[] {
    const names = [...text.matchAll(/(?:\bfrom|\bimport|@import|@use|\bimport\s*\()\s*(?:url\()?['"]([^'"]+)['"]/g)];
    return names.flatMap((match) => importedFile(path, match[1]!, sources) ?? []);
}

function importedFile(path: string, name: string, sources: ReadonlyMap<string, string>): string | null {
    const base =
        name.startsWith('.') || /\.(css|s[ac]ss|less)$/.test(path)
            ? join(path.slice(0, path.lastIndexOf('/')), name)
            : name.replace(/^[@~]\//, 'resources/js/');
    const candidates = [base, ...EXTENSIONS.map((e) => base + e), ...EXTENSIONS.map((e) => `${base}/index${e}`)];
    return [...candidates, partial(base)].find((candidate) => sources.has(candidate)) ?? null;
}

const EXTENSIONS = ['.tsx', '.ts', '.jsx', '.js', '.vue', '.svelte', '.css', '.scss', '.sass'];

/** Sass leaves the underscore and the extension out: `@use 'planner'` is `_planner.scss`. */
function partial(base: string): string {
    return `${base.replace(/([^/]+)$/, '_$1').replace(/\.scss$/, '')}.scss`;
}

function join(folder: string, name: string): string {
    const parts = folder.split('/');
    for (const part of name.split('/')) {
        if (part === '..') parts.pop();
        else if (part !== '.') parts.push(part);
    }
    return parts.join('/');
}

function viewFile(name: string): string {
    return `resources/views/${name.replaceAll('.', '/')}.blade.php`;
}

/** A place in PHP that renders a page file. */
interface Render {
    readonly file: string;
    /** `App\Http\Controllers\X`; null in a routes file. */
    readonly className: string | null;
    readonly method: string | null;
    /** The page's name, which a route closure's address often equals. */
    readonly page: string;
}

function renders(sources: ReadonlyMap<string, string>): Render[] {
    const pageFiles = new Map<string, string>();
    for (const path of sources.keys()) {
        const match = /^resources\/.*?\/?pages\/(.+)\.(?:[jt]sx?|vue|svelte)$/i.exec(path);
        if (match) pageFiles.set(match[1]!.toLowerCase(), path);
    }
    return [...sources].flatMap(([path, text]) => {
        if (path.startsWith('resources/')) return [];
        const namespace = /^namespace\s+([\w\\]+);/m.exec(text)?.[1];
        const name = /^(?:(?:final|abstract|readonly)\s+)*class\s+(\w+)/m.exec(text)?.[1];
        const className = namespace && name ? `${namespace}\\${name}` : null;
        return [...text.matchAll(/(Inertia::render|\binertia|\bview|View::make)\(\s*['"]([\w./-]+)['"]/g)].flatMap(
            (match): Render[] => {
                const page = match[2]!;
                const file = /inertia/i.test(match[1]!) ? pageFiles.get(page.toLowerCase()) : viewFile(page);
                if (!file || !sources.has(file)) return [];
                const method = [...text.slice(0, match.index).matchAll(/\bfunction\s+(\w+)\s*\(/g)].at(-1)?.[1] ?? null;
                return [{file, className, method, page}];
            },
        );
    });
}

/** Opening these does something, or shows no page. */
const NOT_A_PAGE = /(destroy|delete|remove|logout|callback|download|export|csv|pdf)(\/|$)/i;

function routesOf(render: Render, routes: readonly AppRoute[]): AppRoute[] {
    const pages = routes.filter((route) => route.method.includes('GET') && !NOT_A_PAGE.test(route.uri));
    if (!render.className) {
        const uri = `/${render.page.replaceAll('.', '/')}`;
        return pages.filter((route) => route.action === 'Closure' && route.uri === uri);
    }
    const ofClass = pages.filter((route) => route.action.split('@')[0] === render.className);
    const ofMethod = ofClass.filter((route) => (route.action.split('@')[1] ?? '__invoke') === render.method);
    // Rendered by a helper of the controller: any of its pages may show it.
    return ofMethod.length > 0 ? ofMethod : ofClass;
}

function toPage(route: AppRoute): PlannedPage {
    const path = route.uri.replace(/\/\{\w+\?\}/g, '') || '/';
    const words = path.split('/').filter((part) => part && !part.startsWith('{'));
    const name = words.join(' ').replace(/[-_]+/g, ' ');
    return {
        name: name ? name[0]!.toUpperCase() + name.slice(1) : 'Home',
        path,
        guest: route.middleware.some((m) => m === 'guest' || m.endsWith('RedirectIfAuthenticated')),
    };
}

function unique(pages: readonly PlannedPage[]): PlannedPage[] {
    return pages.filter((page, i) => pages.findIndex((other) => other.path === page.path) === i);
}

/** The first link that fits `/clients/{id}`, as a path; null when the app shows none. */
export function fillPath(path: string, links: readonly string[]): string | null {
    const escaped = path
        .split('/')
        .map((part) => (part.startsWith('{') ? '[^/]+' : part.replace(/[.*+?^$()[\]\\|{}]/g, '\\$&')));
    const pattern = new RegExp(`^${escaped.join('/')}$`);
    // `/clients/create` fits `/clients/{id}` too, so an id-like last part goes first.
    const fitting = links.filter((link) => pattern.test(link) && !NOT_A_PAGE.test(link));
    return fitting.find((link) => /\d/.test(link.slice(link.lastIndexOf('/')))) ?? fitting[0] ?? null;
}

// ── The data both sides show ──

/**
 * Whether the head can be shown on a copy of the base's database. Seeders
 * make up names and times, so seeding twice would make every picture differ;
 * only a PR that changes the seeding, or a migration that already ran, needs
 * its own.
 */
export function canShareData(changes: readonly {readonly path: string; readonly added: boolean}[]): boolean {
    return !changes.some(
        ({path, added}) =>
            /^database\/(seeders|seeds|factories)\//.test(path) ||
            (/^database\/(migrations|schema)\//.test(path) && !added),
    );
}

// ── What comes out ──

export type ScreensResult =
    | {
          readonly ok: true;
          /** Only the pages that look different; empty when nothing does. */
          readonly screenshots: readonly BeforeAfter[];
          /** Where the files are. */
          readonly folder: string;
          /** Pages that could not be shown, and why. */
          readonly missed: readonly string[];
      }
    | {readonly none: string};

/** `<PR>/<head>`, both plain names: old pictures are removed by it, so nothing else will do. */
export function isStoryFolder(folder: string): boolean {
    return /^[\w-]+\/[\w-]+$/.test(folder);
}

export function pictureName(index: number, page: string, side: 'before' | 'after'): string {
    const slug = page
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 40);
    return `${index + 1}-${slug || 'page'}-${side}.png`;
}

function record(value: unknown): Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
}

function strings(value: readonly unknown[]): string[] {
    return value.filter((entry): entry is string => typeof entry === 'string' && entry !== '');
}
