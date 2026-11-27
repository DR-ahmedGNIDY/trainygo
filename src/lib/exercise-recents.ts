/**
 * Per-browser "recently used" and "favorite" exercises for the workout builder.
 *
 * Client-only convenience state (no backend, no schema): the coach's own device
 * remembers the exercises they add most, so building the next program is faster.
 * Every access is wrapped in try/catch because localStorage can throw or be
 * unavailable (private windows, blocked storage) — callers always get a safe
 * array back and the builder works unchanged when storage is missing.
 */
import type { ExercisePickerItem } from "@/lib/actions/exercises";

const RECENTS_KEY = "trainygo:recentExercises";
const FAVS_KEY = "trainygo:favExercises";
const MAX_RECENTS = 12;

function read(key: string): ExercisePickerItem[] {
  try {
    const raw = typeof window !== "undefined" ? window.localStorage.getItem(key) : null;
    if (!raw) return [];
    const arr: unknown = JSON.parse(raw);
    return Array.isArray(arr) ? (arr as ExercisePickerItem[]) : [];
  } catch {
    return [];
  }
}

function write(key: string, items: ExercisePickerItem[]): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(items));
  } catch {
    /* storage unavailable — ignore, feature is best-effort */
  }
}

export function getRecents(): ExercisePickerItem[] {
  return read(RECENTS_KEY);
}

/** Record a used exercise (dedup by id, most-recent first, capped). */
export function addRecent(ex: ExercisePickerItem): ExercisePickerItem[] {
  const next = [ex, ...read(RECENTS_KEY).filter((x) => x.id !== ex.id)].slice(0, MAX_RECENTS);
  write(RECENTS_KEY, next);
  return next;
}

export function getFavorites(): ExercisePickerItem[] {
  return read(FAVS_KEY);
}

/** Add/remove a favorite; returns the new favorites list. */
export function toggleFavorite(ex: ExercisePickerItem): ExercisePickerItem[] {
  const cur = read(FAVS_KEY);
  const exists = cur.some((x) => x.id === ex.id);
  const next = exists ? cur.filter((x) => x.id !== ex.id) : [ex, ...cur];
  write(FAVS_KEY, next);
  return next;
}
