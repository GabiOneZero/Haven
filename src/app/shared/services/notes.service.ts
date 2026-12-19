import { inject, Injectable, signal } from '@angular/core';
import type { RealtimeChannel } from '@supabase/supabase-js';

import { SupabaseService } from './supabase.service';
import type { WorkspaceMember } from './tasks.service';

export interface WorkspaceNote {
  id: string;
  workspaceId: string;
  createdBy: string;
  title: string | null;
  content: string;
  visibility: string | null;
  isPinned: boolean;
  isArchived: boolean;
  createdAt: string;
  updatedAt: string;
}

export const NOTE_MAX_LENGTH = 500;

@Injectable({ providedIn: 'root' })
export class NotesService {
  private readonly supabase = inject(SupabaseService);
  private workspaceId: string | null = null;
  private userId: string | null = null;
  private realtimeChannel: RealtimeChannel | null = null;
  private loadPromise: Promise<void> | null = null;

  readonly notes = signal<WorkspaceNote[]>([]);
  readonly members = signal<WorkspaceMember[]>([]);
  readonly loaded = signal(false);
  readonly loading = signal(false);
  readonly syncing = signal(false);
  readonly offline = signal(false);
  readonly error = signal<string | null>(null);

  constructor() {
    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.handleOnline);
      window.addEventListener('offline', this.handleOffline);
    }
    this.updateOfflineState();
  }

  load(): Promise<void> {
    this.loadPromise ??= this.loadInternal().finally(() => {
      this.loadPromise = null;
    });
    return this.loadPromise;
  }

  async refresh(): Promise<void> {
    if (!this.workspaceId) {
      await this.load();
      return;
    }

    if (!this.hasConnection()) {
      this.updateOfflineState();
      this.error.set('Sin conexión. No se pueden actualizar las notas.');
      return;
    }

    try {
      await this.fetchRemote();
      this.error.set(null);
    } catch (error) {
      this.error.set(this.toErrorMessage(error, 'No se pudieron actualizar las notas.'));
    }
  }

  getCurrentUserId(): string | null {
    return this.userId;
  }

  getAuthorName(userId: string | null): string {
    if (!userId) return 'Miembro';
    return this.members().find((member) => member.id === userId)?.displayName ?? 'Miembro';
  }

  isNoteOwnedByCurrent(noteId: string): boolean {
    const note = this.notes().find((entry) => entry.id === noteId);
    return note !== undefined && note.createdBy === this.userId;
  }

  async createNote(content: string): Promise<boolean> {
    const cleaned = content.trim();
    if (!cleaned) {
      this.error.set('Escribe una nota antes de añadirla.');
      return false;
    }
    if (cleaned.length > NOTE_MAX_LENGTH) {
      this.error.set(`La nota supera los ${NOTE_MAX_LENGTH} caracteres.`);
      return false;
    }
    if (!this.workspaceId || !this.userId) {
      this.error.set('No se pudo identificar el workspace activo.');
      return false;
    }
    if (!this.hasConnection()) {
      this.error.set('Sin conexión. No se puede añadir la nota.');
      return false;
    }

    this.syncing.set(true);
    try {
      const { error } = await this.supabase.client
        .from('notes')
        .insert({ workspace_id: this.workspaceId, created_by: this.userId, content: cleaned });
      if (error) throw error;
      await this.fetchRemote();
      this.error.set(null);
      return true;
    } catch (error) {
      this.error.set(this.toErrorMessage(error, 'Error al añadir la nota.'));
      return false;
    } finally {
      this.syncing.set(false);
    }
  }

  async updateNote(noteId: string, content: string): Promise<boolean> {
    const cleaned = content.trim();
    if (!cleaned) {
      this.error.set('La nota no puede estar vacía.');
      return false;
    }
    if (cleaned.length > NOTE_MAX_LENGTH) {
      this.error.set(`La nota supera los ${NOTE_MAX_LENGTH} caracteres.`);
      return false;
    }
    if (!this.userId || !this.isNoteOwnedByCurrent(noteId)) {
      this.error.set('Solo la persona que escribió la nota puede editarla.');
      return false;
    }
    if (!this.hasConnection()) {
      this.error.set('Sin conexión. No se puede editar la nota.');
      return false;
    }

    this.syncing.set(true);
    try {
      const { error } = await this.supabase.client
        .from('notes')
        .update({ content: cleaned })
        .eq('id', noteId)
        .eq('workspace_id', this.workspaceId ?? '')
        .eq('created_by', this.userId);
      if (error) throw error;
      await this.fetchRemote();
      this.error.set(null);
      return true;
    } catch (error) {
      this.error.set(this.toErrorMessage(error, 'Error al editar la nota.'));
      return false;
    } finally {
      this.syncing.set(false);
    }
  }

  async deleteNote(noteId: string): Promise<boolean> {
    if (!this.userId || !this.isNoteOwnedByCurrent(noteId)) {
      this.error.set('Solo la persona que escribió la nota puede eliminarla.');
      return false;
    }
    if (!this.hasConnection()) {
      this.error.set('Sin conexión. No se puede eliminar la nota.');
      return false;
    }

    this.syncing.set(true);
    try {
      const { error } = await this.supabase.client
        .from('notes')
        .delete()
        .eq('id', noteId)
        .eq('workspace_id', this.workspaceId ?? '')
        .eq('created_by', this.userId);
      if (error) throw error;
      await this.fetchRemote();
      this.error.set(null);
      return true;
    } catch (error) {
      this.error.set(this.toErrorMessage(error, 'Error al eliminar la nota.'));
      return false;
    } finally {
      this.syncing.set(false);
    }
  }

  destroy(): void {
    this.unsubscribeRealtime();
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.handleOnline);
      window.removeEventListener('offline', this.handleOffline);
    }
  }

  private async loadInternal(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      this.userId = await this.getSessionUserId();
      this.updateOfflineState();
      if (!this.hasConnection()) return;
      this.workspaceId = await this.resolveWorkspaceId();
      await this.fetchRemote();
      this.subscribeRealtime();
    } catch (error) {
      this.error.set(this.toErrorMessage(error, 'No se pudieron cargar las notas.'));
    } finally {
      this.loading.set(false);
      if (!this.error()) this.loaded.set(true);
    }
  }

  private async getSessionUserId(): Promise<string> {
    const { data, error } = await this.supabase.client.auth.getSession();
    if (error) throw error;
    const userId = data.session?.user.id;
    if (!userId) throw new Error('No hay una sesión autenticada.');
    return userId;
  }

  private async resolveWorkspaceId(): Promise<string> {
    const { data, error } = await this.supabase.client
      .from('workspace_members')
      .select('workspace_id')
      .eq('user_id', this.userId);
    if (error) throw error;
    const ids = [...new Set((data ?? []).map((row) => row.workspace_id))];
    if (ids.length !== 1) throw new Error(`Se esperaba un workspace y se encontraron ${ids.length}.`);
    return ids[0];
  }

  private async fetchRemote(): Promise<void> {
    if (!this.workspaceId) return;
    const [notesResponse, memberResponse] = await Promise.all([
      this.supabase.client
        .from('notes')
        .select('id,workspace_id,created_by,title,content,visibility,is_pinned,is_archived,created_at,updated_at')
        .eq('workspace_id', this.workspaceId)
        .order('created_at', { ascending: false }),
      this.supabase.client.from('workspace_members').select('user_id').eq('workspace_id', this.workspaceId),
    ]);
    if (notesResponse.error) throw notesResponse.error;
    if (memberResponse.error) throw memberResponse.error;

    const notes: WorkspaceNote[] = (notesResponse.data ?? []).map((row) => ({
      id: row.id,
      workspaceId: row.workspace_id,
      createdBy: row.created_by,
      title: row.title,
      content: row.content ?? '',
      visibility: row.visibility,
      isPinned: row.is_pinned,
      isArchived: row.is_archived,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));

    const memberIds = [...new Set((memberResponse.data ?? []).map((row) => row.user_id))];
    let members: WorkspaceMember[] = [];
    if (memberIds.length > 0) {
      const { data: profiles, error } = await this.supabase.client
        .from('profiles')
        .select('id,display_name')
        .in('id', memberIds);
      if (error) throw error;
      members = (profiles ?? []).map((profile) => ({
        id: profile.id,
        displayName: profile.display_name?.trim() || 'Miembro',
      }));
    }

    this.notes.set(notes);
    this.members.set(members);
  }

  private subscribeRealtime(): void {
    if (!this.workspaceId || this.realtimeChannel) return;
    const channel = this.supabase.client
      .channel(`notes-${this.workspaceId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'notes', filter: `workspace_id=eq.${this.workspaceId}` },
        () =>
          void this.fetchRemote().catch((error) =>
            this.error.set(this.toErrorMessage(error, 'Error en actualización Realtime.')),
          ),
      )
      .subscribe((status) => {
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          this.error.set('No se pudo establecer la actualización en tiempo real.');
        }
      });
    this.realtimeChannel = channel;
  }

  private unsubscribeRealtime(): void {
    if (!this.realtimeChannel) return;
    void this.supabase.client.removeChannel(this.realtimeChannel);
    this.realtimeChannel = null;
  }

  private readonly handleOnline = (): void => {
    this.updateOfflineState();
    void this.refresh();
  };

  private readonly handleOffline = (): void => {
    this.updateOfflineState();
  };

  private updateOfflineState(): void {
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    this.offline.set(offline);
  }

  private hasConnection(): boolean {
    return typeof navigator === 'undefined' || navigator.onLine;
  }

  private toErrorMessage(error: unknown, fallback: string): string {
    if (error instanceof Error && error.message) return error.message;
    if (typeof error === 'object' && error !== null && 'message' in error) {
      const message = (error as { message?: string }).message;
      if (message) return message;
    }
    return fallback;
  }
}


