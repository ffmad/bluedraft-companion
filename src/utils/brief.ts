import { shallowRef } from "vue";
import type { BrainPage } from "../types";
// Explicit, session-only selections. Never change a Brain file or bundle these in a release.
export const briefNotes = shallowRef<BrainPage[]>([]);
export function toggleNote(note: BrainPage) {
  const rest = briefNotes.value.filter((x) => x.id !== note.id);
  briefNotes.value = rest.length === briefNotes.value.length ? [...rest, note] : rest;
}
export function selectedNote(note: BrainPage) {
  return briefNotes.value.some((x) => x.id === note.id);
}
export function noteSources() {
  return briefNotes.value.map(({ id, title, confidence, compiledTruth }) => ({
    id,
    title,
    confidence,
    text: compiledTruth,
  }));
}
