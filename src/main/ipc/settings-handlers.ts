/**
 * Settings and shell profiles.
 */
import {INVOKE} from '../../ipc/channels';
import {normaliseAppIcon} from '../../domain/settings/app-icon';
import {normaliseAppearance} from '../../domain/settings/appearance';
import {GLOBAL_SETTINGS_KEY} from '../../domain/settings/settings';
import {blaakTasksEndpoint} from '../../domain/tasks/model';
import {captureServer, offeredTargets} from '../../application/services/quick-ask-service';
import type {Container} from '../composition-root';
import type {IpcRegistrar} from './support/registrar';

export function registerSettingsHandlers(ipc: IpcRegistrar, app: Container): void {
    ipc.handle(INVOKE.getSetting, (key: string) => app.settings.get(key));
    ipc.handle(INVOKE.setSetting, (key: string, value: unknown) => {
        app.settings.set(key, value);
        // A project's Watch issues brings the Issue manager onto the empty screen, or takes it off (#416).
        app.inbox.settingsChanged();
        // …which hires or lets go of the Issue manager; `workforce.hired` hires the new jobs (#568).
        app.workforce.managersChanged();
        // Saving registers or lets go of ⌥Space, and swaps the Dock icon, at once, no restart (H2).
        if (key === GLOBAL_SETTINGS_KEY) {
            app.quickAskHotkey.apply();
            app.appIcon.apply(normaliseAppIcon(app.settings.global().appIcon));
            app.hostSessionPrompt.settingsChanged();
        }
        return {ok: true};
    });

    /**
     * Whether ⌥Space is held, for the settings switch's "in use" line (H3), and
     * which capture servers aren't set up, for its "isn't set up" line (C6).
     * Only the targets offered count: with BlaakTasks off, it isn't missing.
     */
    ipc.handle(INVOKE.quickAskHotkeyStatus, () => {
        const global = app.settings.global();
        return {
            registered: app.quickAskHotkey.registered,
            missing: offeredTargets(global).filter((target) => captureServer(target, global, app.mcpServers) === null),
        };
    });

    /**
     * Whether a server in `~/.claude.json` has this BlaakTasks URL (#252), for
     * the Settings field's "add it" line. A yes or no only: the headers stay here.
     */
    ipc.handle(
        INVOKE.blaakTasksSetUp,
        (url: unknown) =>
            typeof url === 'string' && url.trim() !== '' && app.mcpServers.headersFor(blaakTasksEndpoint(url)) !== null,
    );

    /** The managers' settings (#412): the Planner's cycle, the snooze options and Releases are tagged. */
    ipc.handle(INVOKE.plannerCycle, (url: unknown) =>
        typeof url === 'string' ? app.inboxSettings.plannerCycle(url) : null,
    );
    ipc.handle(INVOKE.inboxSnoozeOptions, () => app.inboxSettings.snoozeOptions());
    ipc.handle(INVOKE.releaseTags, (projectPath: unknown) =>
        typeof projectPath === 'string' && projectPath !== '' ? app.inboxSettings.releaseTags(projectPath) : null,
    );

    /** Saved prompts (#339): read both lists, or replace one, merged into its blob in main. */
    ipc.handle(INVOKE.savedPrompts, (projectPath: unknown) => app.settings.savedPrompts(asProjectPath(projectPath)));
    ipc.handle(INVOKE.setSavedPrompts, (projectPath: unknown, prompts: unknown) =>
        app.settings.setSavedPrompts(asProjectPath(projectPath), prompts),
    );

    ipc.handle(INVOKE.getEffectiveSettings, (projectPath: string | null) => app.settings.effective(projectPath));

    /**
     * The shells this machine has.
     *
     * Discovered once per launch rather than re-reading /etc/shells every time
     * the settings panel opens.
     */
    ipc.handle(INVOKE.getShellProfiles, () => app.shells.list());

    /**
     * Store the colour scheme, then apply it.
     *
     * Normalised first: the argument comes from the renderer, and an unknown
     * string handed to `themeSource` throws rather than being ignored.
     */
    ipc.handle(INVOKE.setAppearance, (mode: unknown) => {
        const appearance = normaliseAppearance(mode);
        app.settings.updateGlobal((settings) => {
            settings.appearance = appearance;
        });
        app.appearance.apply(appearance);
        return {ok: true, appearance};
    });
}

/** A project path from the renderer: a non-empty string, else the global list. */
function asProjectPath(value: unknown): string | null {
    return typeof value === 'string' && value !== '' ? value : null;
}
