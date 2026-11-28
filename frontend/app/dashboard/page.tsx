"use client";

import React, { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { NotebookCard, NotebookCardData } from '@/components/ui/notebook-card';
import { Settings, User, X, LogOut } from 'lucide-react';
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

const ICONS = ['🎨', '📝', '🧠', '💡', '📚', '🚀', '🔬', '📊'];
const COLORS = ['#1a365d', '#064e3b', '#451a03', '#3b0764', '#4c0519', '#171717', '#312e81', '#1e3a8a'];

/** Sessions have no icon/colour of their own; derive stable ones from the id. */
function toCard(session: SessionResponse): NotebookCardData {
  return {
    id: session.id,
    title: session.name,
    icon: ICONS[session.id % ICONS.length],
    color: COLORS[session.id % COLORS.length],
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
    <div className="min-h-screen bg-[#1a1a2e] text-white selection:bg-white/20">
      {/* Top Navbar */}
      <header className="flex items-center justify-between px-6 py-4 border-b border-white/10">
        <div className="flex items-center gap-3">
          <Link href="/" className="flex items-center gap-3 group">
            <div className="w-8 h-8 bg-blue-600 rounded flex items-center justify-center text-xl font-bold shadow-[0_0_15px_rgba(37,99,235,0.5)] group-hover:shadow-[0_0_20px_rgba(37,99,235,0.7)] transition-shadow">
              B
            </div>
            <h1 className="text-xl font-bold tracking-tight group-hover:text-blue-300 transition-colors">Briefly</h1>
          </Link>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setIsSettingsOpen(true)}
            className="p-2 hover:bg-white/10 rounded-full transition-colors text-neutral-300 hover:text-white"
            title="Settings"
          >
            <Settings className="w-5 h-5" />
          </button>
          <button
            onClick={handleLogout}
            className="p-2 hover:bg-white/10 rounded-full transition-colors text-neutral-300 hover:text-red-400"
            title="Sign out"
          >
            <LogOut className="w-5 h-5" />
          </button>
          <div className="w-8 h-8 bg-white/10 rounded-full flex items-center justify-center border border-white/20">
            <User className="w-4 h-4 text-neutral-300" />
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-7xl mx-auto px-6 py-12">
        <h2 className="text-3xl font-bold mb-8 tracking-tight">Recent notebooks</h2>

        {error && (
          <div className="mb-6 flex items-start justify-between gap-4 bg-red-500/10 border border-red-500/20 rounded-xl px-4 py-3">
            <p className="text-red-300 text-sm">{error}</p>
            <button onClick={() => setError(null)} className="p-1 hover:bg-white/10 rounded-md text-red-300" title="Dismiss">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
          <NotebookCard isCreateCard={true} onCreate={handleCreateNotebook} />
          {sessions.map((session) => (
            <NotebookCard key={session.id} notebook={toCard(session)} onDelete={handleDelete} onRename={handleRename} />
          ))}
        </div>
        {isLoading && <p className="text-sm text-neutral-400 mt-6">Loading notebooks…</p>}
      </main>

      {/* Settings Modal */}
      {isSettingsOpen && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-[#1f1f38] border border-white/10 rounded-xl w-full max-w-md p-6 shadow-2xl animate-in fade-in zoom-in-95 duration-200">
            <div className="flex items-center justify-between mb-6">
              <h3 className="text-xl font-bold">Settings</h3>
              <button
                onClick={() => setIsSettingsOpen(false)}
                className="p-1 hover:bg-white/10 rounded-md transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-neutral-300 mb-1">Signed in as</label>
                <p className="w-full bg-black/40 border border-white/10 rounded-lg px-4 py-2 text-white">
                  {email || 'Unknown account'}
                </p>
                <p className="text-xs text-neutral-500 mt-2">
                  Answers are generated by the Briefly server. No API keys are stored in your browser.
                </p>
              </div>
            </div>

            <div className="mt-8 flex justify-end gap-3">
              <button
                onClick={() => setIsSettingsOpen(false)}
                className="px-4 py-2 rounded-lg text-sm font-medium hover:bg-white/5 transition-colors"
              >
                Close
              </button>
              <button
                onClick={handleLogout}
                className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white rounded-lg text-sm font-medium shadow-[0_0_10px_rgba(37,99,235,0.3)] transition-all"
              >
                Sign out
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
