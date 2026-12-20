// The only place that reads the wall clock. Offset is the simulated-clock shift (settings.clock.offset).
let offsetMs = 0;
export const now = () => new Date(Date.now() + offsetMs);
export const setClockOffsetMs = (ms: number) => { offsetMs = ms; };
// Wall clock for lock leases only. Locks must not move when the simulated clock is advanced.
export const realNow = () => Date.now();
