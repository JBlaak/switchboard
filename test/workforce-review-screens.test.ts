/** Which pages a PR's pictures are taken of, and the environment its app runs on. */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
    canShareData,
    fillPath,
    isLaravel,
    isStoryFolder,
    NO_SCREEN_SETTINGS,
    pictureName,
    planPages,
    readRoutes,
    readScreenSettings,
    visibleFiles,
    type AppRoute,
} from '../src/domain/workforce/review-screens';
import {envFile, screenEnv, type ScreenEnvInput} from '../src/domain/workforce/review-screens-env';

const route = (uri: string, action: string, more: Partial<AppRoute> = {}): AppRoute => ({
    method: 'GET|HEAD',
    uri,
    action: `App\\Http\\Controllers\\${action}`,
    middleware: ['web', 'auth'],
    ...more,
});

const controller = (name: string, body: string) =>
    `<?php\nnamespace App\\Http\\Controllers;\n\nclass ${name} extends Controller\n{\n${body}\n}\n`;

const INERTIA = new Map([
    [
        'app/Http/Controllers/InboxController.php',
        controller('InboxController', "public function __invoke() { return Inertia::render('inbox'); }"),
    ],
    [
        'app/Http/Controllers/TicketController.php',
        controller(
            'TicketController',
            "public function show() { return Inertia::render('ticket'); }\npublic function create() { return Inertia::render('compose'); }",
        ),
    ],
    ['resources/js/pages/inbox.tsx', "import {List} from '@/components/list';"],
    [
        'resources/js/pages/ticket.tsx',
        "import {Reply} from '../components/reply';\nimport {List} from '@/components/list';",
    ],
    ['resources/js/pages/compose.tsx', "import {Reply} from '@/components/reply';"],
    ['resources/js/components/list.tsx', "import {day} from '../lib/day';"],
    ['resources/js/components/reply.tsx', ''],
    ['resources/js/lib/day.ts', ''],
]);
const INERTIA_ROUTES = [
    route('/', 'InboxController'),
    route('/tickets/{ticket}', 'TicketController@show'),
    route('/compose', 'TicketController@create'),
    route('/compose', 'TicketController@create', {method: 'POST'}),
];

const plan = (changed: string[], sources = INERTIA, routes = INERTIA_ROUTES, settings = NO_SCREEN_SETTINGS) =>
    planPages({changed, routes, sources, settings}).map((page) => page.path);

test('a Laravel project has artisan and requires the framework', () => {
    /* Given */
    const composer = '{"require": {"laravel/framework": "^13.0"}}';

    /* When */
    const answers = [
        isLaravel(['artisan', 'composer.json'], composer),
        isLaravel(['composer.json'], composer),
        isLaravel(['artisan'], '{"require": {}}'),
        isLaravel(['artisan'], 'broken'),
    ];

    /* Then */
    assert.deepEqual(answers, [true, false, false, false]);
});

test('only what a user can see something of counts as visible', () => {
    /* Given */
    const changed = [
        'app/Models/User.php',
        'resources/views/home.blade.php',
        'resources/views/emails/hello.blade.php',
        'resources/js/pages/inbox.tsx',
        'resources/js/pages/inbox.test.tsx',
        'resources/css/app.css',
        'resources/lang/en.json',
    ];

    /* When */
    const visible = visibleFiles(changed);

    /* Then */
    assert.deepEqual(visible, [
        'resources/views/home.blade.php',
        'resources/js/pages/inbox.tsx',
        'resources/css/app.css',
    ]);
});

test('a changed Inertia page leads to the route of the method that renders it', () => {
    /* Given */
    const changed = ['resources/js/pages/compose.tsx'];

    /* When */
    const pages = plan(changed);

    /* Then */
    assert.deepEqual(pages, ['/compose']);
});

test('a changed component leads to every page that uses it, however deep', () => {
    /* Given */
    const changed = ['resources/js/lib/day.ts'];

    /* When */
    const pages = plan(changed);

    /* Then */
    assert.deepEqual(pages, ['/', '/tickets/{ticket}']);
});

test('a changed partial leads to the Blade views that include it, and a bundle to the view that loads it', () => {
    /* Given */
    const sources = new Map([
        [
            'app/Http/Controllers/UsersController.php',
            controller('UsersController', "public function index() { return view('users.index'); }"),
        ],
        [
            'app/Http/Controllers/AppController.php',
            controller('AppController', "public function show() { return view('app'); }"),
        ],
        ['resources/views/users/index.blade.php', "@extends('layout')\n@include('partials.flash')\n<x-user-card/>"],
        ['resources/views/partials/flash.blade.php', ''],
        ['resources/views/components/user-card.blade.php', ''],
        ['resources/views/app.blade.php', "@vite(['resources/js/app.tsx'])"],
        ['resources/js/app.tsx', "import './Root';"],
        ['resources/js/Root.tsx', ''],
    ]);
    const routes = [route('/users', 'UsersController@index'), route('/app/{path?}', 'AppController@show')];

    /* When */
    const [partial, component, bundle] = [
        plan(['resources/views/partials/flash.blade.php'], sources, routes),
        plan(['resources/views/components/user-card.blade.php'], sources, routes),
        plan(['resources/js/Root.tsx'], sources, routes),
    ];

    /* Then */
    assert.deepEqual([partial, component, bundle], [['/users'], ['/users'], ['/app']]);
});

test("a page only the front end's router knows is opened under the route that leaves it the address", () => {
    /* Given */
    const sources = new Map([
        [
            'app/Http/Controllers/AppController.php',
            controller('AppController', "public function show() { return view('app'); }"),
        ],
        ['resources/views/app.blade.php', "@vite(['resources/js/app.tsx'])"],
        ['resources/js/app.tsx', "import {Root} from './Root';"],
        [
            'resources/js/Root.tsx',
            `import {Day} from './Pages/Day';
             import {Clients, Client} from './Pages/Clients';
             <Route path="clients" element={<Clients />} />
             <Route path="clients/:id" element={<Client />}><Route path="day" element={<Day />} /></Route>
             <Route path="reports"><Route path="day" element={<Day />} /></Route>
             <Route path="timesheet" element={<Day />} />
             <Route path="*" element={<Day />} />`,
        ],
        ['resources/js/Pages/Day.tsx', "import {lanes} from './lanes';"],
        ['resources/js/Pages/lanes.ts', ''],
        ['resources/js/Pages/Clients.tsx', ''],
    ]);
    const routes = [route('/app/{path?}', 'AppController@show')];

    /* When */
    const pages = plan(['resources/js/Pages/lanes.ts'], sources, routes);

    /* Then */
    assert.deepEqual(pages, ['/app/reports/day', '/app/timesheet', '/app']);
});

test('a page the settings name for the changed files comes first, and there are never more than six', () => {
    /* Given */
    const pages = [1, 2, 3, 4, 5, 6].map((n) => ({name: `P${n}`, path: `/p${n}`, files: ['resources/js/lib/']}));
    const settings = {
        ...NO_SCREEN_SETTINGS,
        pages: [...pages, {name: 'Other', path: '/other', files: ['resources/css/']}],
    };

    /* When */
    const planned = plan(['resources/js/lib/day.ts'], INERTIA, INERTIA_ROUTES, settings);

    /* Then */
    assert.deepEqual(planned, ['/p1', '/p2', '/p3', '/p4', '/p5', '/p6']);
});

test('a shared change nothing renders directly shows the home page and a few others', () => {
    /* Given */
    const changed = ['resources/css/app.css'];

    /* When */
    const [shared, invisible] = [plan(changed), plan(['app/Models/User.php'])];

    /* Then */
    assert.deepEqual(shared, ['/', '/compose']);
    assert.deepEqual(invisible, []);
});

test('the sign-in page is captured signed out, and a route that deletes is never opened', () => {
    /* Given */
    const sources = new Map([
        [
            'app/Http/Controllers/LoginController.php',
            controller(
                'LoginController',
                "public function show() { return view('login'); }\npublic function destroy() { return view('login'); }",
            ),
        ],
        ['resources/views/login.blade.php', ''],
    ]);
    const routes = [
        route('/login', 'LoginController@show', {middleware: ['web', 'guest']}),
        route('/users/{id}/destroy', 'LoginController@destroy'),
    ];

    /* When */
    const pages = planPages({
        changed: ['resources/views/login.blade.php'],
        routes,
        sources,
        settings: NO_SCREEN_SETTINGS,
    });

    /* Then */
    assert.deepEqual(pages, [{name: 'Login', path: '/login', guest: true}]);
});

test('a parameter is filled in from a link, an id before a word', () => {
    /* Given */
    const links = ['/tickets/create', '/tickets/12', '/tickets/12/destroy', '/users/3'];

    /* When */
    const [ticket, none] = [fillPath('/tickets/{ticket}', links), fillPath('/clients/{id}', links)];

    /* Then */
    assert.deepEqual([ticket, none], ['/tickets/12', null]);
});

test('routes are read past anything PHP printed before them', () => {
    /* Given */
    const output =
        'Deprecated: old\n[{"method":"GET|HEAD","uri":"users","action":"A@b","middleware":["web"]},{"uri":3}]';

    /* When */
    const routes = readRoutes(output);

    /* Then */
    assert.deepEqual(routes, [{method: 'GET|HEAD', uri: '/users', action: 'A@b', middleware: ['web']}]);
    assert.deepEqual(readRoutes('nothing'), []);
});

test('settings are found by repository, and what cannot be read is left out', () => {
    /* Given */
    const text = JSON.stringify({
        'MoveLab-Studio/Planner': {
            database: 'mysql',
            seed: ['db:seed --class=DemoSeeder'],
            signIn: 'dev@example.com',
            env: {FLAG: 'true', 'no good': 'x', NUMBER: 3},
            pages: [
                {path: '/app/clients', files: ['resources/js/']},
                {path: 'https://elsewhere.test'},
                {path: '//elsewhere'},
            ],
        },
    });

    /* When */
    const [found, other, broken] = [
        readScreenSettings(text, 'movelab-studio/planner'),
        readScreenSettings(text, 'acme/web'),
        readScreenSettings('{', 'acme/web'),
    ];

    /* Then */
    assert.deepEqual(found, {
        database: 'mysql',
        seed: ['db:seed --class=DemoSeeder'],
        signIn: 'dev@example.com',
        env: {FLAG: 'true'},
        pages: [{name: '/app/clients', path: '/app/clients', files: ['resources/js/']}],
    });
    assert.deepEqual([other, broken], [NO_SCREEN_SETTINGS, NO_SCREEN_SETTINGS]);
});

test('both sides share data unless the PR changes the seeding or a migration that already ran', () => {
    /* Given */
    const changes = [
        [{path: 'database/migrations/new.php', added: true}],
        [{path: 'database/migrations/old.php', added: false}],
        [{path: 'database/seeders/DemoSeeder.php', added: true}],
    ];

    /* When */
    const shared = changes.map(canShareData);

    /* Then */
    assert.deepEqual(shared, [true, false, false]);
});

test('file and folder names are plain', () => {
    /* Given */
    const folders = ['acme-web-7/3f2a', '../up/3f2a', 'acme-web-7', 'acme-web-7/..', '/abs/3f2a'];

    /* When */
    const [name, fine] = [pictureName(0, 'Clients / Überblick', 'before'), folders.map(isStoryFolder)];

    /* Then */
    assert.equal(name, '1-clients-berblick-before.png');
    assert.deepEqual(fine, [true, false, false, false, false]);
});

// ── The environment ──

const ENV: ScreenEnvInput = {
    example: '',
    config: [],
    extra: {},
    url: 'http://127.0.0.1:5000',
    key: 'base64:abc=',
    database: {kind: 'sqlite', file: '/work/before.sqlite'},
};

test('every address, key and account of another service is blank', () => {
    /* Given */
    const example = [
        'APP_NAME="Support Desk"',
        'STRIPE_SECRET=sk_test',
        'OFFICE_LLM_URL=http://192.168.3.31:8080/v1',
        'OFFICE_LLM_MODEL=gemma # the small one',
        'PEER=10.0.0.4',
        'export SLACK_CHANNEL=C01',
        'MAIL_GATEWAY=fake',
        '# COMMENTED=1',
    ].join('\n');
    const config = [
        "'url' => env('LLAMA_URL', 'http://192.168.3.31'), 'days' => env('DAYS', 30), env('AUTH_PASSWORD_BROKER', 'users')",
    ];

    /* When */
    const env = screenEnv({...ENV, example, config});

    /* Then */
    for (const name of ['STRIPE_SECRET', 'OFFICE_LLM_URL', 'PEER', 'SLACK_CHANNEL', 'LLAMA_URL'])
        assert.equal(env[name], '', name);
    assert.deepEqual([env.APP_NAME, env.OFFICE_LLM_MODEL, env.MAIL_GATEWAY], ['Support Desk', 'gemma', 'fake']);
    for (const name of ['DAYS', 'AUTH_PASSWORD_BROKER', 'COMMENTED']) assert.ok(!(name in env), name);
});

test('neither the example nor the settings can point the app at a real database or mail server', () => {
    /* Given */
    const example =
        'DB_CONNECTION=mysql\nDB_HOST=db.example.com\nDB_DATABASE=planner\nMAIL_MAILER=smtp\nQUEUE_CONNECTION=redis';
    const extra = {
        DB_HOST: 'db.example.com',
        DB_URL: 'mysql://db.example.com',
        BROADCAST_CONNECTION: 'pusher',
        FLAG: 'on',
    };

    /* When */
    const sqlite = screenEnv({...ENV, example, extra});
    const mysql = screenEnv({
        ...ENV,
        example,
        extra,
        database: {kind: 'mysql', port: 4001, name: 'after', password: 'pw'},
    });

    /* Then */
    assert.deepEqual([sqlite.DB_CONNECTION, sqlite.DB_DATABASE, sqlite.DB_HOST], ['sqlite', '/work/before.sqlite', '']);
    assert.deepEqual(
        [mysql.DB_HOST, mysql.DB_PORT, mysql.DB_DATABASE, mysql.DB_URL],
        ['127.0.0.1', '4001', 'after', ''],
    );
    assert.deepEqual(
        [sqlite.MAIL_MAILER, sqlite.QUEUE_CONNECTION, sqlite.BROADCAST_CONNECTION, sqlite.FLAG],
        ['log', 'null', 'log', 'on'],
    );
});

test('the .env quotes what needs it', () => {
    /* Given */
    const values = {A: 'plain', B: 'two words', C: 'say "hi"', D: '', E: '${APP_NAME}'};

    /* When */
    const text = envFile(values);

    /* Then */
    assert.equal(text, 'A=plain\nB="two words"\nC="say \\"hi\\""\nD=\nE="${APP_NAME}"\n');
});
