import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { MeResponse } from '@prudelo/contracts';

type Retention = { chatRetentionDays: number | null; excerptRetentionDays: number | null };
const options = [
  { label: 'Keep until I delete it', value: '' },
  { label: '30 days', value: '30' },
  { label: '90 days', value: '90' },
  { label: '1 year', value: '365' },
];
async function request(path: string, method: string, csrf: string, body?: unknown) {
  const response = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: { 'X-CSRF-Token': csrf, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new Error(payload?.error?.message ?? 'Could not save settings. Try again.');
  }
  return response.status === 204 ? null : response.json();
}

export function SettingsPage({ me }: { me: MeResponse }) {
  const client = useQueryClient();
  const [notice, setNotice] = useState('');
  const [workspaceConfirmation, setWorkspaceConfirmation] = useState('');
  const [draft, setDraft] = useState<Retention | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const query = useQuery({
    queryKey: ['settings'],
    queryFn: () =>
      fetch('/api/settings', { credentials: 'same-origin', cache: 'no-store' }).then(async (r) => {
        if (!r.ok) throw new Error('Could not load settings. Try again.');
        return r.json() as Promise<Retention>;
      }),
  });
  const save = useMutation({
    mutationFn: (value: Retention) =>
      request('/settings', 'PATCH', me.csrfToken!, value) as Promise<Retention>,
    onSuccess: (value) => {
      client.setQueryData(['settings'], value);
      setDraft(null);
      setNotice('Retention settings saved.');
    },
  });
  const clearChat = useMutation({
    mutationFn: () => request('/settings/chat', 'DELETE', me.csrfToken!),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['chat'] });
      setNotice('Chat history deleted.');
    },
  });
  const clearWorkspace = useMutation({
    mutationFn: () =>
      request('/settings/workspace', 'DELETE', me.csrfToken!, { confirmation: 'DELETE WORKSPACE' }),
    onSuccess: () => {
      client.clear();
      window.location.assign('/login');
    },
  });
  const selected = (value: number | null | undefined) => (value == null ? '' : String(value));
  const retention = draft ?? query.data;
  const update = (key: keyof Retention, value: string) => {
    if (!retention) return;
    setDraft({ ...retention, [key]: value ? Number(value) : null });
    setNotice('');
  };
  const exportData = async () => {
    setExporting(true);
    setExportError('');
    try {
      const response = await fetch('/api/settings/export', {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        throw new Error(payload?.error?.message ?? 'Could not export your data. Try again.');
      }
      const payload = await response.json();
      if (payload?.format !== 'prudelo-export' || payload?.version !== 1)
        throw new Error('The export response was not valid. Try again.');
      const filename =
        response.headers.get('Content-Disposition')?.match(/filename="([^"]+)"/)?.[1] ??
        'prudelo-export.json';
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }),
      );
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
      setNotice('Your export is ready.');
    } catch (error) {
      setExportError(
        error instanceof Error ? error.message : 'Could not export your data. Try again.',
      );
    } finally {
      setExporting(false);
    }
  };
  const error = query.error ?? save.error ?? clearChat.error ?? clearWorkspace.error;
  return (
    <div style={{ display: 'grid', gap: 20, maxWidth: 680 }}>
      <section className="settings-card">
        <h2>Privacy and retention</h2>
        <p>
          New data is kept until you choose a retention period. Suggested settings are 30 days for
          chat and 90 days for email excerpts. Choosing a period also clears older saved content
          right away.
        </p>
        {query.isPending ? (
          <p role="status">Loading settings…</p>
        ) : retention ? (
          <>
            <label className="settings-field">
              Chat history
              <select
                value={selected(retention.chatRetentionDays)}
                disabled={save.isPending}
                onChange={(e) => update('chatRetentionDays', e.target.value)}
              >
                {options.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
                {retention.chatRetentionDays !== null &&
                  !options.some((item) => item.value === String(retention.chatRetentionDays)) && (
                    <option value={String(retention.chatRetentionDays)}>
                      {retention.chatRetentionDays} days (current custom)
                    </option>
                  )}
              </select>
            </label>
            <label className="settings-field">
              Email excerpts
              <select
                value={selected(retention.excerptRetentionDays)}
                disabled={save.isPending}
                onChange={(e) => update('excerptRetentionDays', e.target.value)}
              >
                {options.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
                {retention.excerptRetentionDays !== null &&
                  !options.some(
                    (item) => item.value === String(retention.excerptRetentionDays),
                  ) && (
                    <option value={String(retention.excerptRetentionDays)}>
                      {retention.excerptRetentionDays} days (current custom)
                    </option>
                  )}
              </select>
            </label>
            <p>
              Gmail message IDs remain saved to prevent duplicate imports. Only excerpt text is
              removed.
            </p>
            {draft && (
              <p role="status">
                Saving will immediately clear saved chat messages and email excerpts older than the
                selected periods. This cannot be undone.
              </p>
            )}
            <button disabled={!draft || save.isPending} onClick={() => draft && save.mutate(draft)}>
              {save.isPending ? 'Saving…' : 'Save retention settings'}
            </button>
          </>
        ) : (
          <button onClick={() => void query.refetch()}>Retry loading settings</button>
        )}
      </section>
      <section className="settings-card">
        <h2>Export your data</h2>
        <p>
          Download your saved workspace data as a JSON file. Sign-in credentials, OAuth tokens,
          sessions, and background sync details are excluded.
        </p>
        <button disabled={exporting} onClick={() => void exportData()}>
          {exporting
            ? 'Preparing export…'
            : exportError
              ? 'Retry export'
              : 'Download workspace export'}
        </button>
        {exportError && <p role="alert">{exportError}</p>}
      </section>
      <section className="settings-card">
        <h2>Delete chat history</h2>
        <p>Deletes saved conversation messages. Financial records and pending proposals remain.</p>
        <button
          disabled={clearChat.isPending}
          onClick={() => {
            if (window.confirm('Delete all saved chat history?')) clearChat.mutate();
          }}
        >
          {clearChat.isPending ? 'Deleting…' : 'Delete chat history'}
        </button>
      </section>
      <section className="settings-card">
        <h2>Delete workspace data</h2>
        <p>
          Deletes accounts, financial records, proposals, chat, imports, and preferences. Your
          Google sign-in remains linked. Shared AI usage totals remain. You will be signed out.
        </p>
        <label className="settings-field">
          Type DELETE WORKSPACE to confirm
          <input
            value={workspaceConfirmation}
            onChange={(event) => setWorkspaceConfirmation(event.target.value)}
            autoComplete="off"
          />
        </label>
        <button
          disabled={clearWorkspace.isPending || workspaceConfirmation !== 'DELETE WORKSPACE'}
          onClick={() => clearWorkspace.mutate()}
        >
          {clearWorkspace.isPending ? 'Deleting workspace…' : 'Delete workspace data'}
        </button>
      </section>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error.message}</p>}
    </div>
  );
}
