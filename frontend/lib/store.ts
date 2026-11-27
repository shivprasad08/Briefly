import { v4 as uuidv4 } from 'uuid';

export type SourceType = 'pdf' | 'docx' | 'pptx' | 'txt';

export interface Source {
  id: string;
  name: string;
  type: SourceType;
  content: string; // extracted text
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  sources?: Array<Record<string, unknown>>;
}

export interface Notebook {
  id: string;
  title: string;
  icon: string;
  color: string;
  createdAt: string;
  sources: Source[];
  chatHistory: ChatMessage[];
  summary: string;
}

const STORAGE_KEY = 'notebooklm_data';

export const store = {
  getNotebooks: (): Notebook[] => {
    if (typeof window === 'undefined') return [];
    try {
      const data = localStorage.getItem(STORAGE_KEY);
      return data ? JSON.parse(data).notebooks || [] : [];
    } catch (e) {
      console.error('Failed to parse notebooks', e);
      return [];
    }
  },

  saveNotebooks: (notebooks: Notebook[]) => {
    if (typeof window !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ notebooks }));
    }
  },

  getNotebook: (id: string): Notebook | null => {
    const notebooks = store.getNotebooks();
    return notebooks.find(n => n.id === id) || null;
  },

  createNotebook: (title: string): Notebook => {
    const notebooks = store.getNotebooks();
    const icons = ['🎨', '📝', '🧠', '💡', '📚', '🚀', '🔬', '📊'];
    const colors = [
      '#1a365d', // dark blue
      '#064e3b', // dark emerald
      '#451a03', // dark orange/brown
      '#3b0764', // dark purple
      '#4c0519', // dark rose
      '#171717', // neutral dark
      '#312e81', // dark indigo
      '#1e3a8a'  // dark blue variant
    ];
    
    const newNotebook: Notebook = {
      id: uuidv4(),
      title: title || 'Untitled Notebook',
      icon: icons[Math.floor(Math.random() * icons.length)],
      color: colors[Math.floor(Math.random() * colors.length)],
      createdAt: new Date().toISOString(),
      sources: [],
      chatHistory: [],
      summary: ''
    };
    
    notebooks.unshift(newNotebook);
    store.saveNotebooks(notebooks);
    return newNotebook;
  },

  updateNotebook: (id: string, updates: Partial<Notebook>) => {
    const notebooks = store.getNotebooks();
    const index = notebooks.findIndex(n => n.id === id);
    if (index !== -1) {
      notebooks[index] = { ...notebooks[index], ...updates };
      store.saveNotebooks(notebooks);
      return notebooks[index];
    }
    return null;
  },

  deleteNotebook: (id: string) => {
    const notebooks = store.getNotebooks();
    const filtered = notebooks.filter(n => n.id !== id);
    store.saveNotebooks(filtered);
  }
};
