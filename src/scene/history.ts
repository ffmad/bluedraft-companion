/** Return a proposed history step. Commit it only after all linked
 * models load successfully and the pose has been restored. */
type History<T> = { past: T[]; future: T[]; merge: string; stamp: number };
export function emptyHistory<T>(): History<T> {
  return { past: [], future: [], merge: "", stamp: 0 };
}
export function savePrevious<T>(history: History<T>, current: T, merge: string, stamp: number): History<T> {
  const coalesce = !!merge && merge === history.merge && stamp - history.stamp <= 540;
  return { past: coalesce ? history.past : [...history.past.slice(-63), current], future: [], merge, stamp };
}
export function stepHistory<T>(history: History<T>, current: T, redo: boolean) {
  const { past, future } = history;
  const from = redo ? future : past;
  if (!from.length) return;
  return {
    next: from[from.length - 1],
    history: {
      past: redo ? [...past, current] : past.slice(0, -1),
      future: redo ? future.slice(0, -1) : [...future, current],
      merge: "",
      stamp: 0,
    },
  };
}
