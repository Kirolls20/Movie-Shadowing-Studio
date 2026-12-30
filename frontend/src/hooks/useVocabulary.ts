import { useCallback, useEffect, useState } from "react";
import { nativeApi } from "../services/native";
import type { NewVocabulary, ReviewGrade, SavedVocabulary, VocabularyEntry } from "../types";
import { errorMessage } from "../utils/errors";

export interface VocabularyApi {
  entries: VocabularyEntry[];
  loading: boolean;
  error: string | null;
  add: (item: NewVocabulary) => Promise<SavedVocabulary | null>;
  setNote: (id: number, note: string) => Promise<void>;
  review: (id: number, grade: ReviewGrade) => Promise<VocabularyEntry | null>;
  remove: (id: number) => Promise<void>;
}

/** Saved words and phrases. Each page loads the list when it opens. */
export function useVocabulary(): VocabularyApi {
  const [entries, setEntries] = useState<VocabularyEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async <T,>(task: () => Promise<T>): Promise<T | null> => {
    try {
      const result = await task();
      setError(null);
      return result;
    } catch (caught) {
      setError(errorMessage(caught));
      return null;
    }
  }, []);

  const replace = useCallback((entry: VocabularyEntry) => {
    setEntries((list) => list.map((item) => (item.id === entry.id ? entry : item)));
  }, []);

  useEffect(() => {
    void run(nativeApi.vocabularyList).then((list) => {
      if (list) setEntries(list);
      setLoading(false);
    });
  }, [run]);

  const add = useCallback(
    async (item: NewVocabulary) => {
      const saved = await run(() => nativeApi.vocabularyAdd(item));
      if (saved?.created) setEntries((list) => [saved.entry, ...list]);
      else if (saved) replace(saved.entry);
      return saved;
    },
    [run, replace],
  );

  const setNote = useCallback(
    async (id: number, note: string) => {
      const entry = await run(() => nativeApi.vocabularySetNote(id, note));
      if (entry) replace(entry);
    },
    [run, replace],
  );

  const review = useCallback(
    async (id: number, grade: ReviewGrade) => {
      const entry = await run(() => nativeApi.vocabularyReview(id, grade));
      if (entry) replace(entry);
      return entry;
    },
    [run, replace],
  );

  const remove = useCallback(
    async (id: number) => {
      const removed = await run(async () => {
        await nativeApi.vocabularyRemove(id);
        return true;
      });
      if (removed) setEntries((list) => list.filter((entry) => entry.id !== id));
    },
    [run],
  );

  return { entries, loading, error, add, setNote, review, remove };
}
