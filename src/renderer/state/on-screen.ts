/**
 * What the main area shows, as main's polls see it (`poll-pace`): a screen
 * opened or a session switched to is what main refreshes the polls behind.
 */
import {isPullRequestPageId} from '../../domain/session-work/pull-request-link';
import type {OnScreen} from '../../domain/power/poll-pace';
import type {MainAreaRoute} from './main-area-slice';

/** What a main-area route shows, as far as the polls behind it go. */
export function onScreenOf(route: MainAreaRoute): OnScreen {
    switch (route.kind) {
        case 'session':
            return {screen: 'session', sessionId: route.sessionId};
        case 'sessionWork':
            return isPullRequestPageId(route.sessionId)
                ? {screen: 'pullRequest', sessionId: route.sessionId}
                : {screen: 'sessionWork', sessionId: route.sessionId};
        case 'mergeManager':
            return {screen: 'mergeManager', sessionId: null};
        case 'issueManager':
            return {screen: 'issueManager', sessionId: null};
        case 'bugs':
            return {screen: 'bugs', sessionId: null};
        case 'tasks':
            return {screen: 'tasks', sessionId: null};
        default:
            return {screen: 'other', sessionId: null};
    }
}
