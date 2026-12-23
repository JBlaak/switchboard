# Switchboard

Switchboard is a desktop app for running and steering many Claude Code sessions across projects. This glossary pins down the words used for its domain.

## Merging

**Merge manager**:
The Patch that owns every pull request handed to it until it merges, across all projects, and shows what is being merged.
_Avoid_: Merge bot, auto-merger, shipper

**Land**:
To hand a pull request to the Merge manager, with the intent that it merges once it is approved and green. Someone else's can be landed too, where the user has write access: landing it vouches for the commit it is at, not for what its author pushes later.
_Avoid_: Ship it, merge when green, auto-merge

**Unland**:
To take a landed pull request back from the Merge manager, so it leaves its lane without merging.
_Avoid_: Dequeue, cancel

**Lane**:
The serial line a landed pull request waits in to merge, one per repository. A repository's lane is either a queue lane or a Switchboard lane.
_Avoid_: Pipeline, train

**Queue lane**:
A lane run by the team's merge-queue Action on GitHub. Switchboard reads it and steers it only through the queue's own labels.
_Avoid_: GitHub merge queue (that is GitHub's native feature, which is not used)

**Switchboard lane**:
A lane that Switchboard runs itself, for a repository without the merge-queue Action, following the same rules as the queue.

**Lane runner**:
What coordinates a Switchboard lane: it picks the head, brings it up to date, waits for its required checks and merges it. A queue lane has no lane runner; the merge-queue Action coordinates it.
_Avoid_: Orchestrator, merge loop

**Merging host**:
The one machine that runs the Merge manager's lane runners and fix errands: the Mac, or a VM that merging was handed off to. There is never more than one.
_Avoid_: Merge server, runner machine

**Head**:
The one pull request in a lane that is brought up to date, tested and merged. No other pull request in the lane is updated or tested.
_Avoid_: Front, current

**Held**:
A landed pull request that keeps its place in a lane but is passed over until it is approved, a requested review is given, the pull request it is stacked on merges, it is marked ready for review again after being turned back into a draft, or the commits someone else pushed to it after it was landed are approved.
_Avoid_: Blocked, paused

**Waiting**:
A landed pull request with a place in its lane, waiting to become the head.
_Avoid_: Queued, pending

**Fixing**:
A landed pull request that a fix errand is working on. It keeps its place in the lane.

**Needs you**:
A landed pull request stopped by something only its author can settle, such as requested changes, an unresolved review thread or a fix errand that could not finish; or, on an outside contributor's, workflow runs that GitHub holds until the user approves them. It keeps its place and goes back to waiting once the cause is gone.
_Avoid_: Failed, stuck

**Merged**:
A landed pull request that has merged; the Merge manager's work on it is done.

**Landing shelf**:
The line under the session list that shows the user's landed pull requests, one dot each, and how long until the next one merges; hovered or unfolded, each one's wait and what merged today.
_Avoid_: Merge queue bar, queue strip

**Fix errand**:
A session the Merge manager starts by itself, in its own worktree, when the head fails out on a conflict or a failed check. It ends by pushing a fix to the pull request's branch, or by judging the failure flaky so the Merge manager retries it; one that stops without either leaves the pull request Needs you. There is at most one per pull request, and never one on a pull request someone else opened.
_Avoid_: Auto-fix, Fix CI

## Automatic

**Errand**:
A session Switchboard starts by itself for one of its managers: a fix errand, the merge queue's Nudge or Fix, or the Bug manager's triage. It keeps out of the user's own sections and archives itself once done.
_Avoid_: Bot session, background session

**Scheduled run**:
One run of a schedule: a headless Claude Code session started at the schedule's time, mostly at night. It is listed while it runs and, once ended, until the user has seen it; one that failed, hit its time limit or was missed needs you until then.
_Avoid_: Cron job, nightly job

**Automatic shelf**:
The line under the session list that holds the errands, the scheduled runs and every session whose title begins with "Review pull request", out of the user's own sections: what is running, the reviews, which runs ended and are not read yet, and which schedules come up next. It shows while any of those is listed or any schedule is on; one that needs you also shows in Blocked.
_Avoid_: Errands shelf

## Workforce

**Worker**:
A Patch with a job that reads its sources, prepares work in the background and asks before anything leaves the Mac. The Bug, Issue, Merge and Schedule managers are workers; so are the Reviewer, Correspondent, Secretary and Task runner.
_Avoid_: Agent, bot, assistant

**Hire**:
To turn a worker on. A worker that is not hired does nothing and shows nothing. A manager that was turned on before the workforce existed counts as hired. Its opposite is **let go**, which clears the worker's notes and sessions but keeps its memory.
_Avoid_: Enable, install

**Workforce**:
All hired workers together. With nobody hired, Switchboard shows no office and no board.

**Office**:
The painted scene that replaces the empty screen once a worker is hired, with a desk per worker and the board.
_Avoid_: Village, dashboard

**Desk**:
A worker's own page: what it is doing, its history, its memory and how it works (sources, cadence, models, share). For the four managers, their existing page.
_Avoid_: Stall, profile

**Board**:
The whiteboard in the office where workers put notes for the user. It has two views, For you and Done today, each a list with the chosen item in full beside it.
_Avoid_: Notice board, inbox, feed

**Note**:
One item on the board: either prepared work waiting for the user's yes (a drafted review, reply or fix) or something stuck that needs the user. Answered with Yes, Change, No because… or Take over; a Needs you note with Open, Take over or Dismiss. Snoozed, it stays off the board until a time, with the same times as a session. A note whose source moved on drops itself.
_Avoid_: Card, task, notification, proposal

**Review story**:
What the Reviewer prepares about one pull request, the user's own or one they are asked to review: why it is there, what changes, how it fits, what can go wrong and whether it is right, each with the code it rests on. A note on the board sums it up and opens its page.
_Avoid_: Report, summary, walkthrough

**Decision**:
A question in a review story that only the user can settle, such as a product choice. The user agrees with what the code does or raises it. A bug is a **finding**, not a decision.
_Avoid_: Open question, to-do

**Raise**:
Something the user wants said about a pull request, on a decision, a finding or lines of code. Raises wait on the page and go out together: to the session that wrote it for an own pull request, as one review for a colleague's.
_Avoid_: Remark, feedback

**Huddle**:
Hires talking to each other about one piece of work: the one doing it asks colleagues what it depends on (Pattie asks Patsy when the user is free, Patsy asks Paz what is still due). The office plays it with the hires walking to each other, behind the real talk; the note it leads to keeps what was said.
_Avoid_: Meeting (that is the calendar's), chat, thread

**Done today**:
The board's view of what each worker finished since midnight: answered and no-longer-needed notes with what was sent, what came of work a yes started, the pull requests that merged and the scheduled runs. It clears overnight; the worker's desk keeps the history.

**Take over**:
To move a worker's session into the user's own session list, after which the worker lets go of it.
_Avoid_: Adopt, claim

**Break**:
A pause of the whole workforce, on battery or by hand, in which nobody looks, drafts, runs or moves. The Merge manager keeps landing during a break.
_Avoid_: Snooze (that is for sessions and notes), pause

**Vacation**:
A break without an end: the hires leave the office for an adventure and stay away, also over a restart, until the user brings them back. Only the Merge manager and Patch stay in. Coming back, every hire starts its work again at once.
_Avoid_: Holiday, day off
