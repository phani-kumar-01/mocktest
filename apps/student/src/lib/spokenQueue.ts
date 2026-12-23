import { apiUrl } from './api.js';

export interface PendingSpokenItem {
  key: string; // `${attemptId}:${qid}`
  attemptId: string;
  qid: string;
  transcript: string;
  durationMs: number;
  sttError: string | null;
  audioBlob: Blob | null;
  audioMime: string | null;
  savedAt: number;
}

const DB_NAME = 'elite_spoken_queue';
const STORE_NAME = 'pending';
const DB_VERSION = 1;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

export async function savePendingSpoken(item: Omit<PendingSpokenItem, 'key'>): Promise<void> {
  const db = await openDb();
  if (!db) return;
  const fullItem: PendingSpokenItem = { ...item, key: `${item.attemptId}:${item.qid}` };
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(fullItem);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function removePendingSpoken(attemptId: string, qid: string): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(`${attemptId}:${qid}`);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
  db.close();
}

export async function listPendingSpoken(attemptId: string): Promise<PendingSpokenItem[]> {
  const db = await openDb();
  if (!db) return [];
  const items = await new Promise<PendingSpokenItem[]>((resolve) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).getAll();
    req.onsuccess = () => {
      const all = (req.result || []) as PendingSpokenItem[];
      resolve(all.filter(i => i.attemptId === attemptId));
    };
    req.onerror = () => resolve([]);
  });
  db.close();
  return items;
}

export async function uploadSpokenItem(item: Omit<PendingSpokenItem, 'key' | 'savedAt'>): Promise<{
  saved: boolean;
  audioKey?: string | null;
  savedAt?: string;
  remainingSeconds?: number;
}> {
  const url = apiUrl(`/student/attempts/${item.attemptId}/spoken/${item.qid}`);
  let body: BodyInit;
  const headers: Record<string, string> = {};

  if (item.audioBlob && item.audioBlob.size > 0) {
    const form = new FormData();
    form.append('transcript', item.transcript);
    form.append('durationMs', String(item.durationMs));
    if (item.sttError) form.append('sttError', item.sttError);
    const ext = item.audioMime?.includes('mp4') ? 'mp4' : item.audioMime?.includes('ogg') ? 'ogg' : 'webm';
    form.append('audio', item.audioBlob, `answer.${ext}`);
    body = form;
  } else {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify({
      transcript: item.transcript,
      durationMs: item.durationMs,
      sttError: item.sttError
    });
  }

  const res = await fetch(url, {
    method: 'PUT',
    headers,
    body,
    credentials: 'include'
  });

  if (!res.ok) {
    const text = await res.text().catch(() => res.statusText);
    throw new Error(text || `Upload failed (${res.status})`);
  }

  return res.json();
}
