import { inject, Injectable, signal } from '@angular/core';
import type { RealtimeChannel } from '@supabase/supabase-js';

import { SupabaseService } from './supabase.service';

export interface WorkspaceMember {
  id: string;
  displayName: string;
}

export interface WorkspaceTask {
  id: string;
  workspaceId: string;
  createdBy: string;
  assignedTo: string | null;
  title: string;
  description: string | null;
  priority: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface TaskRecurrence {
  id: string;
  workspaceId: string;
  taskId: string;
  frequency: string;
  interval: number;
  startAt: string;
  daysOfWeek: number[] | null;
  dayOfMonth: number | null;
  endsAt: string | null;
  nextOccurrence: string | null;
  timezone: string;
}

export interface TaskOccurrence {
  id: string;
  workspaceId: string;
  taskId: string;
  scheduledAt: string;
  dueAt: string | null;
  status: 'pending' | 'completed' | 'cancelled';
  completedAt: string | null;
  completedBy: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  task?: WorkspaceTask;
  isRecurrent?: boolean;
}

@Injectable({ providedIn: 'root' })
export class TasksService {
  private readonly supabase = inject(SupabaseService);
  private workspaceId: string | null = null;
  private userId: string | null = null;
  private realtimeChannel: RealtimeChannel | null = null;
  private loadPromise: Promise<void> | null = null;

  readonly tasks = signal<WorkspaceTask[]>([]);
  readonly occurrences = signal<TaskOccurrence[]>([]);
  readonly recurrences = signal<TaskRecurrence[]>([]);
  readonly members = signal<WorkspaceMember[]>([]);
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
      this.error.set('Sin conexión. No se pueden actualizar las tareas.');
      return;
    }
    try {
      await this.fetchRemote();
      this.error.set(null);
    } catch (error) {
      this.error.set(this.toErrorMessage(error, 'No se pudieron actualizar las tareas.'));
    }
  }

  getCurrentUserId(): string | null {
    return this.userId;
  }

  async createTask(input: {
    title: string;
    assignedTo?: string | null;
    isWeeklyRecurrent?: boolean;
  }): Promise<boolean> {
    const title = input.title.trim();
    if (!title) {
      this.error.set('Escribe un título para la tarea.');
      return false;
    }
    if (!this.workspaceId || !this.userId) {
      this.error.set('No se pudo identificar el workspace activo.');
      return false;
    }
    if (!this.hasConnection()) {
      this.error.set('Sin conexión. No se puede crear tareas offline.');
      return false;
    }

    this.syncing.set(true);
    try {
      const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
      const now = new Date();
      const dayOfWeek = now.getDay();
      const { error } = await this.supabase.client.rpc('create_task_atomic', {
        p_workspace_id: this.workspaceId,
        p_title: title,
        p_assigned_to: input.assignedTo ?? this.userId,
        p_weekly: input.isWeeklyRecurrent === true,
        p_timezone: timezone,
        p_day_of_week: dayOfWeek,
      });
      if (error) throw error;
      await this.fetchRemote();
      this.error.set(null);
      return true;
    } catch (error) {
      this.error.set(this.toErrorMessage(error, 'Error al crear la tarea.'));
      return false;
    } finally {
      this.syncing.set(false);
    }
  }

  async completeOccurrence(occurrenceId: string): Promise<boolean> {
    if (!this.hasConnection()) {
      this.error.set('Sin conexión. No se puede completar tareas offline.');
      return false;
    }
    this.syncing.set(true);
    try {
      const { error } = await this.supabase.client.rpc('complete_task_occurrence', {
        p_occurrence_id: occurrenceId,
      });
      if (error) throw error;
      await this.fetchRemote();
      this.error.set(null);
      return true;
    } catch (error) {
      this.error.set(this.toErrorMessage(error, 'Error al completar la tarea.'));
      await this.fetchRemote().catch(() => undefined);
      return false;
    } finally {
      this.syncing.set(false);
    }
  }

  async uncompleteOccurrence(occurrenceId: string): Promise<boolean> {
    if (!this.hasConnection()) {
      this.error.set('Sin conexión. No se puede desmarcar tareas offline.');
      return false;
    }
    this.syncing.set(true);
    try {
      const { error } = await this.supabase.client
        .from('task_occurrences')
        .update({ status: 'pending', completed_at: null, completed_by: null })
        .eq('id', occurrenceId)
        .eq('workspace_id', this.workspaceId);
      if (error) throw error;
      await this.fetchRemote();
      this.error.set(null);
      return true;
    } catch (error) {
      this.error.set(this.toErrorMessage(error, 'Error al desmarcar la tarea.'));
      await this.fetchRemote().catch(() => undefined);
      return false;
    } finally {
      this.syncing.set(false);
    }
  }

  async clearCompleted(): Promise<boolean> {
    if (!this.workspaceId) return false;
    if (!this.hasConnection()) {
      this.error.set('Sin conexión. No se puede limpiar tareas completadas offline.');
      return false;
    }
    this.syncing.set(true);
    try {
      const { error } = await this.supabase.client.rpc('clear_completed_task_occurrences', {
        p_workspace_id: this.workspaceId,
      });
      if (error) throw error;
      await this.fetchRemote();
      this.error.set(null);
      return true;
    } catch (error) {
      this.error.set(this.toErrorMessage(error, 'Error al limpiar tareas completadas.'));
      return false;
    } finally {
      this.syncing.set(false);
    }
  }

  async updateTask(taskId: string, input: { title?: string; assignedTo?: string | null }): Promise<boolean> {
    if (!this.workspaceId || !this.hasConnection()) return false;
    const payload: Record<string, unknown> = {};
    if (input.title !== undefined) payload['title'] = input.title.trim();
    if (input.assignedTo !== undefined) payload['assigned_to'] = input.assignedTo;
    if (payload['title'] === '') {
      this.error.set('El título no puede estar vacío.');
      return false;
    }
    try {
      const { error } = await this.supabase.client
        .from('tasks')
        .update(payload)
        .eq('id', taskId)
        .eq('workspace_id', this.workspaceId);
      if (error) throw error;
      await this.fetchRemote();
      return true;
    } catch (error) {
      this.error.set(this.toErrorMessage(error, 'Error al editar la tarea.'));
      return false;
    }
  }

  async deleteTask(taskId: string): Promise<boolean> {
    if (!this.workspaceId || !this.hasConnection()) return false;
    try {
      const { error } = await this.supabase.client
        .from('tasks')
        .update({ is_active: false })
        .eq('id', taskId)
        .eq('workspace_id', this.workspaceId);
      if (error) throw error;
      await this.fetchRemote();
      return true;
    } catch (error) {
      this.error.set(this.toErrorMessage(error, 'Error al desactivar la tarea.'));
      return false;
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
      this.error.set(this.toErrorMessage(error, 'No se pudieron cargar las tareas.'));
    } finally {
      this.loading.set(false);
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
    const [taskResponse, recurrenceResponse, occurrenceResponse, memberResponse] = await Promise.all([
      this.supabase.client.from('tasks').select('*').eq('workspace_id', this.workspaceId).eq('is_active', true),
      this.supabase.client.from('task_recurrences').select('*').eq('workspace_id', this.workspaceId),
      this.supabase.client.from('task_occurrences').select('*').eq('workspace_id', this.workspaceId),
      this.supabase.client.from('workspace_members').select('user_id').eq('workspace_id', this.workspaceId),
    ]);
    for (const response of [taskResponse, recurrenceResponse, occurrenceResponse, memberResponse]) {
      if (response.error) throw response.error;
    }

    const tasks: WorkspaceTask[] = (taskResponse.data ?? []).map((row) => ({
      id: row.id,
      workspaceId: row.workspace_id,
      createdBy: row.created_by,
      assignedTo: row.assigned_to,
      title: row.title,
      description: row.description,
      priority: row.priority,
      isActive: row.is_active,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
    const recurrences: TaskRecurrence[] = (recurrenceResponse.data ?? []).map((row) => ({
      id: row.id,
      workspaceId: row.workspace_id,
      taskId: row.task_id,
      frequency: row.frequency,
      interval: row.interval,
      startAt: row.start_at,
      daysOfWeek: row.days_of_week,
      dayOfMonth: row.day_of_month,
      endsAt: row.ends_at,
      nextOccurrence: row.next_occurrence,
      timezone: row.timezone,
    }));
    const recurrentTaskIds = new Set(recurrences.map((recurrence) => recurrence.taskId));
    const taskById = new Map(tasks.map((task) => [task.id, task]));
    const occurrences: TaskOccurrence[] = (occurrenceResponse.data ?? []).map((row) => ({
      id: row.id,
      workspaceId: row.workspace_id,
      taskId: row.task_id,
      scheduledAt: row.scheduled_at,
      dueAt: row.due_at,
      status: row.status,
      completedAt: row.completed_at,
      completedBy: row.completed_by,
      notes: row.notes,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      task: taskById.get(row.task_id),
      isRecurrent: recurrentTaskIds.has(row.task_id),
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

    this.tasks.set(tasks);
    this.recurrences.set(recurrences);
    this.occurrences.set(occurrences);
    this.members.set(members);
  }

  private subscribeRealtime(): void {
    if (!this.workspaceId || this.realtimeChannel) return;
    const channel = this.supabase.client
      .channel(`tasks-${this.workspaceId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'tasks', filter: `workspace_id=eq.${this.workspaceId}` },
        () =>
          void this.fetchRemote().catch((error) =>
            this.error.set(this.toErrorMessage(error, 'Error en actualización Realtime.')),
          ),
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'task_recurrences', filter: `workspace_id=eq.${this.workspaceId}` },
        () =>
          void this.fetchRemote().catch((error) =>
            this.error.set(this.toErrorMessage(error, 'Error en actualización Realtime.')),
          ),
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'task_occurrences', filter: `workspace_id=eq.${this.workspaceId}` },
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
    if (this.workspaceId) void this.refresh();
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
