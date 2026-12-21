// All positions in this project are integer milliseconds.
export const covers = (cue, ms) => cue.startMs <= ms && ms < cue.endMs;
