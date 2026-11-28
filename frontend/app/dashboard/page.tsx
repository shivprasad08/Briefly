"use client";

import React, { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { NotebookCard, NotebookCardData } from '@/components/ui/notebook-card';
import { LogOut, Settings, X } from 'lucide-react';
import { ThemeToggle } from '@/components/theme-toggle';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { Skeleton } from '@/components/ui/skeleton';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  SessionResponse,
  createSession,
  deleteSession,
  errorMessage,
  listSessions,
  logout,
  parseApiDate,
  renameSession,
} from '@/lib/api';
import { getUserEmail, useRequireAuth } from '@/lib/auth';

function toCard(session: SessionResponse): NotebookCardData {
  return {
    id: session.id,
    title: session.name,
    date: parseApiDate(session.updated_at),
    sourceCount: session.document_count,
    lastQuestion: session.last_question,
  };
}

export default function NotebookGallery() {
  const router = useRouter();
  const authReady = useRequireAuth();
  const [sessions, setSessions] = useState<SessionResponse[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [email, setEmail] = useState<string | null>(null);

  const loadSessions = useCallback(async () => {
    try {
      setSessions(await listSessions());
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!authReady) return;
    setEmail(getUserEmail());
    loadSessions();
  }, [authReady, loadSessions]);

  const handleCreateNotebook = async () => {
    const title = prompt("Enter a title for the new notebook:");
    if (title === null) return;
    try {
      const created = await createSession(title.trim() || 'Untitled notebook');
      router.push(`/notebook/${created.id}`);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const handleDelete = async (id: number) => {
    const notebook = sessions.find((s) => s.id === id);
    const name = notebook?.name || 'this notebook';
    if (!confirm(`Delete "${name}"? Its sources and chat history will be permanently removed.`)) return;
    try {
      await deleteSession(id);
      setSessions((current) => current.filter((s) => s.id !== id));
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const handleRename = async (id: number, newTitle: string) => {
    try {
      const updated = await renameSession(id, newTitle);
      setSessions((current) => current.map((s) => (s.id === id ? updated : s)));
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const handleLogout = async () => {
    await logout();
    router.replace('/');
  };

  // Show nothing until the auth guard has run (it may redirect).
  if (!authReady) return null;

  return (
    <div className="min-h-screen bg-paper text-ink">
      <header className="flex h-14 items-center justify-between border-b border-rule px-6">
        <Link href="/" className="rounded-sm font-serif text-lg font-medium tracking-tight outline-none focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-2 focus-visible:ring-offset-paper">
          Briefly
        </Link>
        <div className="flex items-center gap-1">
          <ThemeToggle />
          <IconButton label="Settings" onClick={() => setIsSettingsOpen(true)}>
            <Settings />
          </IconButton>
          <IconButton label="Sign out" onClick={handleLogout}>
            <LogOut />
          </IconButton>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-6 py-10">
        <h1 className="mb-6 font-serif text-xl font-medium">Notebooks</h1>

        {error && (
          <div role="alert" className="mb-6 flex items-start justify-between gap-4 rounded-md border border-danger/30 bg-danger/5 px-3 py-2">
            <p className="text-sm text-danger">{error}</p>
            <IconButton label="Dismiss" size="sm" onClick={() => setError(null)}>
              <X />
            </IconButton>
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <NotebookCard isCreateCard={true} onCreate={handleCreateNotebook} />
          {isLoading
            ? [0, 1, 2].map((i) => <Skeleton key={i} className="h-44 rounded-lg" />)
            : sessions.map((session) => (
                <NotebookCard key={session.id} notebook={toCard(session)} onDelete={handleDelete} onRename={handleRename} />
              ))}
        </div>
      </main>

      <Dialog open={isSettingsOpen} onOpenChange={setIsSettingsOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Settings</DialogTitle>
            <DialogDescription>Answers come from the Briefly server. No API keys are stored in your browser.</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-1">
            <span className="text-sm font-medium text-ink">Signed in as</span>
            <span className="text-base text-ink-2">{email || 'Unknown account'}</span>
          </div>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setIsSettingsOpen(false)}>Close</Button>
            <Button onClick={handleLogout}>Sign out</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
