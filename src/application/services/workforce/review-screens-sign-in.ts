/**
 * Signs in to a Laravel app from outside it: a script that boots the app in
 * a folder, writes a session for a user and prints the cookie. It works
 * whatever the app's sign-in page is (a password, Google, a magic link) and
 * no password is involved. Kept in the work folder, never in the project.
 *
 * `php sign-in.php <app folder> [email]`, answering `{"name", "value"}` or `{"error"}`.
 */
export const SIGN_IN_SCRIPT = `<?php
[$script, $folder] = $argv;
$email = $argv[2] ?? '';
chdir($folder);
require $folder . '/vendor/autoload.php';
$app = require $folder . '/bootstrap/app.php';
$app->make(Illuminate\\Contracts\\Console\\Kernel::class)->bootstrap();
$say = function (array $answer): never {
    echo "\\n@@" . json_encode($answer) . "\\n";
    exit(0);
};
try {
    $guard = auth()->guard();
    if (!$guard instanceof Illuminate\\Auth\\SessionGuard || !method_exists($guard->getProvider(), 'createModel')) {
        $say(['error' => 'its sign-in keeps no session']);
    }
    $users = $guard->getProvider()->createModel()->newQuery();
    $user = $email !== '' ? $users->where('email', $email)->first() : $users->orderBy($users->getModel()->getKeyName())->first();
    if (!$user) {
        $say(['error' => $email !== '' ? "there is no user $email" : 'the seeded database has no user']);
    }
    $guard->login($user);
    $session = $app->make('session')->driver();
    $session->save();
    $encrypter = $app->make('encrypter');
    $name = $session->getName();
    $prefix = Illuminate\\Cookie\\CookieValuePrefix::create($name, $encrypter->getKey());
    $say(['name' => $name, 'value' => $encrypter->encrypt($prefix . $session->getId(), false)]);
} catch (Throwable $e) {
    $say(['error' => $e->getMessage()]);
}
`;

export type SignIn = {readonly name: string; readonly value: string} | {readonly error: string};

export function readSignIn(output: string): SignIn {
    const line = output.split('\n').find((text) => text.startsWith('@@'));
    try {
        const {name, value, error} = JSON.parse(line!.slice(2)) as Record<string, unknown>;
        if (typeof name === 'string' && typeof value === 'string') return {name, value: encodeURIComponent(value)};
        return {error: typeof error === 'string' ? error : 'signing in did not work'};
    } catch {
        return {error: 'signing in did not work'};
    }
}
