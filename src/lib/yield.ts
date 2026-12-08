/**
 * Hand the main thread back to the browser **without a timer**.
 *
 * Every long loop in the studio yields between items so the page can paint (`MassBuilder.tick`, the parser's
 * every-15-games batch, the motif profiler, the model fit). `setTimeout(…, 0)` is the obvious way to do that and
 * the wrong one: a hidden tab clamps timers to one second, then to once a minute, and the browser may freeze the
 * page outright — so a 50-position build that should yield in a millisecond stalls for a minute at a time and
 * looks like it resumes only when the tab is clicked again. `scheduler.yield()` and a `MessageChannel` task are
 * *tasks*, not timers, so they keep moving in the background and are no slower in the foreground.
 */

type SchedulerLike = { yield?: () => Promise<void> };
type HostGlobals = { scheduler?: SchedulerLike; setImmediate?: (callback: () => void) => unknown };

let channel: MessageChannel | null = null;
const waiting: (() => void)[] = [];

/** Resolves on the next macrotask, bypassing the timer queue. */
export function yieldToUi(): Promise<void> {
  const host = globalThis as HostGlobals;
  if (typeof host.scheduler?.yield === 'function') {
    try { return host.scheduler.yield(); } catch { /* fall through */ }
  }
  // Node's macrotask queue is already unclamped, and `setImmediate` leaves no handle behind — a suite that
  // yields must still be able to exit, which an open MessagePort would prevent.
  if (typeof host.setImmediate === 'function') {
    return new Promise<void>((resolve) => { host.setImmediate!(resolve); });
  }
  if (typeof MessageChannel === 'undefined') {
    // An exotic host with none of the three: a timer is all that is left, throttling and all.
    return new Promise((resolve) => setTimeout(resolve, 0));
  }
  if (!channel) {
    channel = new MessageChannel();
    channel.port1.onmessage = () => { waiting.shift()?.(); };
    channel.port1.start();
  }
  return new Promise((resolve) => {
    waiting.push(resolve);
    channel!.port2.postMessage(0);
  });
}
