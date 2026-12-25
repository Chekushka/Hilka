/**
 * How much one run may produce. A program that never stops printing or drawing
 * is stopped here, long before the time limit, because the page has to show
 * everything a run hands over: a megabyte of output or half a million lines on
 * the canvas froze the tab after the program itself had ended.
 *
 * Generous on purpose. Printing every number up to 10 000 takes about 60 000
 * characters, and the largest drawing in the curriculum has a few hundred lines.
 */
export const MAX_STDOUT_CHARS = 100_000;

/** Turtle segments and dots together; a full circle is 36 segments. */
export const MAX_DRAWING_MARKS = 20_000;

/** List, tuple and dict items one variable may hand over for `var_equals`. */
export const MAX_VAR_ITEMS = 100_000;

/**
 * How long past the program's own time limit the page waits before it ends the
 * worker. The limit is checked between the program's steps, so only one step
 * that never finishes — `10 ** 10 ** 10`, `[0] * 10 ** 10` — gets this far.
 */
export const WATCHDOG_GRACE_MS = 1500;

/** After the grace, how long the worker has to answer a ping before it counts as frozen. */
export const WATCHDOG_PING_MS = 500;
