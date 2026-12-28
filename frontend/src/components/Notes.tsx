import { Group, Paper, Text, Textarea } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMutation } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';

import { useCanEdit } from './common';

const SAVE_DELAY = 800;

interface NotesFor {
  /** What the notes are about, in words, e.g. "March 2026". */
  name: string;
  /** "month" or "year", for the placeholder. */
  period: 'month' | 'year';
}

/**
 * Free-form notes about a month or year. Saves on its own a moment after typing stops, on blur, and when
 * leaving, so there's no Save button to forget.
 *
 * It takes its text when it mounts: give it a `key` for the month or year, and only mount it once that
 * one's notes have loaded (show `NotesCard` meanwhile), or it could save the wrong one's text.
 */
export function AutosaveNotes({
  saved,
  save: send,
  cache,
  refetch,
  ...about
}: NotesFor & {
  saved: string | null;
  save: (notes: string) => Promise<unknown>;
  /** Puts saved notes in the query cache. */
  cache: (notes: string | null) => void;
  /** Reloads them from the server, after a save on leaving failed. */
  refetch: () => void;
}) {
  const [text, setText] = useState(saved ?? '');
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  // What the server has; null after a failed save, so the next change or blur retries.
  const lastSaved = useRef<string | null>(saved ?? '');
  const latest = useRef(text);
  latest.current = text;

  const failed = (error: Error) =>
    notifications.show({ title: "Couldn't save notes", message: error.message, color: 'red' });
  const save = useMutation({
    mutationFn: send,
    onSuccess: (_, notes) => {
      cache(notes.trim() || null);
      setStatus('saved');
    },
    onError: (error: Error) => {
      lastSaved.current = null;
      setStatus('idle');
      failed(error);
    },
  });
  const flush = () => {
    if (latest.current === lastSaved.current) return;
    lastSaved.current = latest.current;
    save.mutate(latest.current);
  };

  useEffect(() => {
    if (text === lastSaved.current) return;
    setStatus('saving');
    const timer = setTimeout(flush, SAVE_DELAY);
    return () => clearTimeout(timer);
  }, [text]);

  // Switching months or years unmounts this; save anything typed in the last moment. The cache is updated
  // too, or coming back (before a refetch) would show the notes from before that edit.
  useEffect(
    () => () => {
      if (latest.current === lastSaved.current) return;
      cache(latest.current.trim() || null);
      send(latest.current).catch((error: Error) => {
        refetch();
        failed(error);
      });
    },
    [],
  );

  return <NotesCard {...about} status={status} value={text} onChange={setText} onBlur={flush} />;
}

/** The notes box itself. Without a `value` it's a disabled stand-in while the notes load. */
export function NotesCard({
  name,
  period,
  status = 'idle',
  value,
  onChange,
  onBlur,
}: NotesFor & {
  status?: 'idle' | 'saving' | 'saved';
  value?: string;
  onChange?: (value: string) => void;
  onBlur?: () => void;
}) {
  const loading = value === undefined;
  const canEdit = useCanEdit();
  // Sized like the summary cards near it: a label row, then a box that grows as notes get longer.
  return (
    <Paper p={{ base: '0.75rem', sm: '0.9rem' }} h="100%">
      <Group justify="space-between" gap="xs" wrap="nowrap">
        <Text className="label-sm">Notes</Text>
        <Text size="xs" c="dimmed" aria-live="polite">
          {status === 'saving' ? 'Saving…' : status === 'saved' ? 'Saved' : ''}
        </Text>
      </Group>
      <Textarea
        mt={6}
        size="sm"
        aria-label={`Notes for ${name}`}
        placeholder={loading ? 'Loading…' : canEdit ? `Anything to remember about this ${period}…` : `No notes for this ${period}.`}
        readOnly={!canEdit}
        autosize
        minRows={3}
        maxRows={period === 'year' ? 16 : 8}
        disabled={loading}
        value={value ?? ''}
        onChange={(e) => onChange?.(e.currentTarget.value)}
        onBlur={onBlur}
      />
    </Paper>
  );
}
