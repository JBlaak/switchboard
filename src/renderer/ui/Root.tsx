/**
 * The one React root.
 *
 * It renders nothing of its own. Each surface renders into its container in
 * `index.html` through a `Portal` from here — so the page's layout and its
 * styles stay static markup, and a single root keeps one tree, one StrictMode
 * and one place to add context.
 */
import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import {Toolbar} from './toolbar/Toolbar';
import {Dialogs} from './dialogs/Dialogs';
import {Portal} from './Portal';
import {Footer} from './footer/Footer';
import {SettingsViewer} from './settings/SettingsViewer';
import {SessionWorkPage} from './session-work/SessionWorkPage';
import {ProjectPage} from './project-page/ProjectPage';
import {TasksPage} from './tasks-page/TasksPage';
import {IssueManagerPage} from './issue-manager/IssueManagerPage';
import {BugManagerPage} from './bug-manager/BugManagerPage';
import {EmptyScreen} from './office/EmptyScreen';
import {Questions} from './questions/Questions';
import {ReadingPage} from './reading-page/ReadingPage';
import {QuestionsHeaderButton} from './questions/QuestionsHeaderButton';
import {SessionList} from './session-list/SessionList';
import {TerminalHost} from './terminal/TerminalHost';
import {TerminalHeaderControls, TerminalHeaderInfo} from './terminal/TerminalHeader';
import {SessionTray} from './session-tray/SessionTray';
import {PairConfirmDialog} from './phone-access/PairConfirmDialog';
import {MarkDoneOffer} from './session-task/MarkDoneOffer';
import {ArchiveUndoToast} from './archive-undo/ArchiveUndoToast';
import {DropUploadToast} from './terminal/DropUploadToast';
import {LandToast} from './merge-manager/LandToast';
import {MergeManagerPage} from './merge-manager/MergeManagerPage';
import {ScheduleManagerPage} from './schedule-manager/ScheduleManagerPage';
import {QueueFailurePanel} from './queue-elsewhere/QueueFailurePanel';
import {ErrandShelf} from './session-list/ErrandShelf';
import {LandingShelf} from './session-list/LandingShelf';
import {BoardPage} from './workforce/BoardPage';
import {DeskPage} from './workforce/DeskPage';
import {ReviewPage} from './review/ReviewPage';
import {ReviewToasts} from './review/ReviewToasts';
import {WorkforceLine} from './workforce/WorkforceLine';
import {ErrandStrip} from './terminal/ErrandStrip';
import type {JSX} from 'react';
import type {Root as ReactRoot} from 'react-dom/client';

/** Every surface, each a `<Portal>` into its container (the toolbar and the dialogs place their own). */
export function Root(): JSX.Element | null {
    return (
        <>
            <Toolbar />
            <Dialogs />
            <PairConfirmDialog />
            <Portal target="settings-viewer">
                <SettingsViewer />
            </Portal>
            <Portal target="session-work">
                <SessionWorkPage />
            </Portal>
            <Portal target="project-page">
                <ProjectPage />
            </Portal>
            <Portal target="tasks-page">
                <TasksPage />
            </Portal>
            <Portal target="issue-manager-page">
                <IssueManagerPage />
            </Portal>
            <Portal target="bug-page">
                <BugManagerPage />
            </Portal>
            <Portal target="merge-manager-page">
                <MergeManagerPage />
            </Portal>
            <Portal target="schedule-manager-page">
                <ScheduleManagerPage />
            </Portal>
            <Portal target="board-page">
                <BoardPage />
            </Portal>
            <Portal target="desk-page">
                <DeskPage />
            </Portal>
            <Portal target="review-page">
                <ReviewPage />
            </Portal>
            <Portal target="sidebar-footer">
                <Footer />
            </Portal>
            <Portal target="terminals">
                <TerminalHost />
            </Portal>
            <Portal target="terminal-header-info">
                <TerminalHeaderInfo />
            </Portal>
            <Portal target="terminal-header-controls">
                <TerminalHeaderControls />
            </Portal>
            <Portal target="session-tray-host">
                <SessionTray />
            </Portal>
            <Portal target="terminals">
                <ReadingPage />
                <Questions />
            </Portal>
            <Portal target="terminal-errand-strip">
                <ErrandStrip />
            </Portal>
            <Portal target="terminal-queue-panel">
                <QueueFailurePanel />
            </Portal>
            <Portal target="terminal-header-questions">
                <QuestionsHeaderButton />
            </Portal>
            <Portal target="placeholder">
                <EmptyScreen />
            </Portal>
            <Portal target="sidebar-content">
                <SessionList />
            </Portal>
            <Portal target="sidebar-errands">
                <ErrandShelf />
            </Portal>
            <Portal target="sidebar-landing">
                <LandingShelf />
            </Portal>
            <Portal target="sidebar-workforce">
                <WorkforceLine />
            </Portal>
            {/* At the foot of the main area: a drop's upload note, a Land it's toast, a review act's Undo, then what an archive brings (Undo above the Mark done offer). */}
            <Portal target="main">
                <div className="main-floats">
                    <DropUploadToast />
                    <LandToast />
                    <ReviewToasts />
                    <ArchiveUndoToast />
                    <MarkDoneOffer />
                </div>
            </Portal>
        </>
    );
}

/**
 * Mount the root in a host element of its own.
 *
 * The host is hidden and empty: the root's own children are portals, which
 * render into their target containers, not into the host. Answers the root so
 * a hot reload can unmount it.
 */
export function mountReactRoot(): ReactRoot {
    const host = document.createElement('div');
    host.id = 'react-root';
    host.hidden = true;
    document.body.appendChild(host);
    const root = createRoot(host);
    root.render(
        <StrictMode>
            <Root />
        </StrictMode>,
    );
    return root;
}
