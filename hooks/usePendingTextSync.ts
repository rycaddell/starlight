/**
 * usePendingTextSync
 *
 * Runs once at app startup (after user is authenticated) to retry any
 * text journal entries that failed to save due to a network error.
 *
 * Entries are written to AsyncStorage (oxbow_pending_text_journals) by
 * handleBottomSheetSubmit when both the initial attempt and one auto-retry
 * fail. On next launch this hook drains the queue silently.
 *
 * Max 3 attempts per entry — abandoned entries are logged to Sentry.
 */

import { useEffect, useRef } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Sentry from '@sentry/react-native';
import { saveJournalEntry } from '../lib/supabase/journals';

export const PENDING_TEXT_KEY = 'oxbow_pending_text_journals';
const MAX_ATTEMPTS = 3;

export interface PendingTextEntry {
  id: string;
  content: string;
  customUserId: string;
  entryType: string;
  promptText: string | null;
  createdAt: string;
  queuedAt: string;
  attempts: number;
}

const generateId = (): string =>
  'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });

export const enqueuePendingTextEntry = async (
  entry: Omit<PendingTextEntry, 'id' | 'queuedAt' | 'attempts'>
): Promise<void> => {
  const raw = await AsyncStorage.getItem(PENDING_TEXT_KEY);
  const queue: PendingTextEntry[] = raw ? JSON.parse(raw) : [];
  queue.push({
    ...entry,
    id: generateId(),
    queuedAt: new Date().toISOString(),
    attempts: 0,
  });
  await AsyncStorage.setItem(PENDING_TEXT_KEY, JSON.stringify(queue));
};

const dequeueEntry = async (id: string): Promise<void> => {
  const raw = await AsyncStorage.getItem(PENDING_TEXT_KEY);
  if (!raw) return;
  const queue: PendingTextEntry[] = JSON.parse(raw);
  await AsyncStorage.setItem(PENDING_TEXT_KEY, JSON.stringify(queue.filter((e) => e.id !== id)));
};

const incrementAttempts = async (id: string): Promise<number> => {
  const raw = await AsyncStorage.getItem(PENDING_TEXT_KEY);
  if (!raw) return 1;
  const queue: PendingTextEntry[] = JSON.parse(raw);
  let newAttempts = 1;
  const updated = queue.map((e) => {
    if (e.id === id) {
      newAttempts = e.attempts + 1;
      return { ...e, attempts: newAttempts };
    }
    return e;
  });
  await AsyncStorage.setItem(PENDING_TEXT_KEY, JSON.stringify(updated));
  return newAttempts;
};

export const usePendingTextSync = (userId: string | null): void => {
  const hasRun = useRef(false);

  useEffect(() => {
    if (!userId || hasRun.current) return;
    hasRun.current = true;
    runSync(userId);
  }, [userId]);

  const runSync = async (_uid: string) => {
    try {
      const raw = await AsyncStorage.getItem(PENDING_TEXT_KEY);
      if (!raw) return;
      const queue: PendingTextEntry[] = JSON.parse(raw);
      if (queue.length === 0) return;

      console.log(`📝 [TEXT SYNC] Found ${queue.length} pending text journal(s)`);
      Sentry.addBreadcrumb({
        category: 'text-sync',
        message: 'Starting pending text journal sync',
        data: { count: queue.length },
        level: 'info',
      });

      for (const entry of queue) {
        try {
          const attempts = await incrementAttempts(entry.id);

          if (attempts > MAX_ATTEMPTS) {
            console.warn(`📝 [TEXT SYNC] Abandoning entry ${entry.id} after ${attempts} attempts`);
            Sentry.captureException(new Error('Pending text journal abandoned after max retries'), {
              tags: { component: 'usePendingTextSync' },
              contexts: { entry: { id: entry.id, attempts, createdAt: entry.createdAt } },
            });
            await dequeueEntry(entry.id);
            continue;
          }

          const result = await saveJournalEntry(
            entry.content,
            entry.customUserId,
            entry.entryType,
            entry.promptText
          );

          if (result.success) {
            console.log(`✅ [TEXT SYNC] Synced pending entry ${entry.id}`);
            await dequeueEntry(entry.id);
          } else {
            console.warn(`⚠️ [TEXT SYNC] Failed to sync entry ${entry.id} (attempt ${attempts}): ${result.error}`);
          }
        } catch (err) {
          console.error(`❌ [TEXT SYNC] Error processing entry ${entry.id}:`, err);
        }
      }
    } catch (err) {
      console.error('❌ [TEXT SYNC] Error reading pending text queue:', err);
    }
  };
};
