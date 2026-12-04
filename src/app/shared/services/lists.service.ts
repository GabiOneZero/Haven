import { inject, Injectable, signal } from '@angular/core';
import type { PostgrestError, RealtimeChannel } from '@supabase/supabase-js';

import { SupabaseService } from './supabase.service';

export interface WorkspaceList {
  id: string;
  workspaceId: string;
  key: string | null;
  name: string;
  isDefault: boolean;
  sortOrder: number;
  deletedAt: string | null;
}

export interface WorkspaceListItem {
  id: string;
  workspaceId: string;
  listId: string;
  name: string;
  completed: boolean;
  sortOrder: number;
  /** Kept for compatibility with data cached by older app versions. Items are hard-deleted. */
  deletedAt: string | null;
}

type QueuedOperation =
  | { id: string; type: 'createList'; name: string; listId: string }
  | { id: string; type: 'renameList'; listId: string; name: string }
  | { id: string; type: 'deleteList'; listId: string }
  | { id: string; type: 'createItem'; listId: string; itemId: string; name: string }
  | { id: string; type: 'renameItem'; itemId: string; name: string }
  | { id: string; type: 'toggleItem'; itemId: string; completed: boolean }
  | { id: string; type: 'deleteItem'; itemId: string }
  | { id: string; type: 'clearCompleted'; listId: string; itemIds: string[] }
  | { id: string; type: 'reorderLists'; listIds: string[] }
  | { id: string; type: 'reorderItems'; listId: string; itemIds: string[] };

interface CachedListsState {
  workspaceId: string | null;
  lists: WorkspaceList[];
  items: WorkspaceListItem[];
}

interface PersistedQueue {
  workspaceId: string | null;
  operations: QueuedOperation[];
}

/** A queued item operation whose list was deleted on another device. */
class StaleListOperationError extends Error {
  constructor() {
    super('The target list no longer exists');
    this.name = 'StaleListOperationError';
  }
}

const DATABASE_NAME = 'haven-lists';
const DATABASE_VERSION = 2;
const STATE_STORE = 'state';
const QUEUE_STORE = 'queue';

@Injectable({ providedIn: 'root' })
export class ListsService {
  private readonly supabase = inject(SupabaseService);
  private workspaceId: string | null = null;
  private userId: string | null = null;
  private realtimeChannel: RealtimeChannel | null = null;
  private readonly queue: QueuedOperation[] = [];
  private loadPromise: Promise<void> | null = null;
  private syncPromise: Promise<void> | null = null;

  readonly lists = signal<WorkspaceList[]>([]);
  readonly items = signal<WorkspaceListItem[]>([]);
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
      return;
    }

    try {
      await this.fetchRemote();
    } catch (error) {
      this.error.set(this.toErrorMessage(error, 'No se pudieron actualizar las listas.'));
      return;
    }

    await this.syncPending();
    this.subscribeRealtime();
  }

  async createList(name: string): Promise<void> {
    const cleaned = name.trim();
    if (!cleaned || !this.workspaceId) return;

    const list: WorkspaceList = {
      id: this.newId(),
      workspaceId: this.workspaceId,
      key: null,
      name: cleaned,
      isDefault: false,
      sortOrder: this.nextListOrder(),
      deletedAt: null,
    };
    this.lists.update((lists) => [...lists, list]);
    await this.queueOrRun({ id: this.newId(), type: 'createList', name: cleaned, listId: list.id });
  }

  async renameList(listId: string, name: string): Promise<void> {
    const cleaned = name.trim();
    const list = this.lists().find((entry) => entry.id === listId);
    if (!cleaned || !list || list.isDefault || list.deletedAt) return;

    this.lists.update((lists) => lists.map((entry) => (entry.id === listId ? { ...entry, name: cleaned } : entry)));
    await this.queueOrRun({ id: this.newId(), type: 'renameList', listId, name: cleaned });
  }

  async deleteList(listId: string): Promise<void> {
    const list = this.lists().find((entry) => entry.id === listId);
    if (!list || list.isDefault || list.deletedAt) return;

    const deletedAt = new Date().toISOString();
    this.lists.update((lists) => lists.map((entry) => (entry.id === listId ? { ...entry, deletedAt } : entry)));
    this.items.update((items) => items.filter((item) => item.listId !== listId));
    await this.queueOrRun({ id: this.newId(), type: 'deleteList', listId });
  }

  async createItem(listId: string, name: string): Promise<void> {
    const cleaned = name.trim();
    const list = this.lists().find((entry) => entry.id === listId && !entry.deletedAt);
    if (!cleaned || !list || !this.workspaceId) return;

    const item: WorkspaceListItem = {
      id: this.newId(),
      workspaceId: this.workspaceId,
      listId,
      name: cleaned,
      completed: false,
      sortOrder: this.nextItemOrder(listId),
      deletedAt: null,
    };
    this.items.update((items) => [...items, item]);
    await this.queueOrRun({ id: this.newId(), type: 'createItem', listId, itemId: item.id, name: cleaned });
  }

  async renameItem(itemId: string, name: string): Promise<void> {
    const cleaned = name.trim();
    const item = this.items().find((entry) => entry.id === itemId);
    if (!cleaned || !item) return;

    this.items.update((items) => items.map((entry) => (entry.id === itemId ? { ...entry, name: cleaned } : entry)));
    await this.queueOrRun({ id: this.newId(), type: 'renameItem', itemId, name: cleaned });
  }

  async toggleItem(itemId: string): Promise<void> {
    const item = this.items().find((entry) => entry.id === itemId);
    if (!item) return;

    const completed = !item.completed;
    this.items.update((items) => items.map((entry) => (entry.id === itemId ? { ...entry, completed } : entry)));
    await this.queueOrRun({ id: this.newId(), type: 'toggleItem', itemId, completed });
  }

  async deleteItem(itemId: string): Promise<void> {
    this.items.update((items) => items.filter((entry) => entry.id !== itemId));
    await this.queueOrRun({ id: this.newId(), type: 'deleteItem', itemId });
  }

  async clearCompleted(listId: string): Promise<void> {
    const completedIds = this.items()
      .filter((item) => item.listId === listId && item.completed)
      .map((item) => item.id);
    if (completedIds.length === 0) return;

    const completedIdSet = new Set(completedIds);
    this.items.update((items) => items.filter((item) => !completedIdSet.has(item.id)));
    await this.queueOrRun({ id: this.newId(), type: 'clearCompleted', listId, itemIds: completedIds });
  }

  async reorderLists(orderedIds: readonly string[]): Promise<void> {
    const activeLists = this.getActiveLists();
    if (activeLists.length < 2) return;

    const sequence = this.orderActiveLists(activeLists, orderedIds);
    if (sequence.length !== activeLists.length) return;

    const orderById = new Map(sequence.map((list, index) => [list.id, index]));
    this.lists.update((lists) =>
      lists.map((list) => (orderById.has(list.id) ? { ...list, sortOrder: orderById.get(list.id)! } : list)),
    );
    await this.queueOrRun({ id: this.newId(), type: 'reorderLists', listIds: sequence.map((list) => list.id) });
  }

  async reorderItems(listId: string, orderedIds: readonly string[]): Promise<void> {
    const activeItems = this.getActiveItems(listId);
    if (activeItems.length < 2) return;

    const sequence = this.orderActiveItems(activeItems, orderedIds);
    if (sequence.length !== activeItems.length) return;

    const orderById = new Map(sequence.map((item, index) => [item.id, index]));
    this.items.update((items) =>
      items.map((item) =>
        item.listId === listId && orderById.has(item.id) ? { ...item, sortOrder: orderById.get(item.id)! } : item,
      ),
    );
    await this.queueOrRun({
      id: this.newId(),
      type: 'reorderItems',
      listId,
      itemIds: sequence.map((item) => item.id),
    });
  }

  getActiveLists(): WorkspaceList[] {
    return this.lists()
      .filter((list) => !list.deletedAt)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  }

  getActiveItems(listId: string): WorkspaceListItem[] {
    return this.items()
      .filter((item) => item.listId === listId && !item.deletedAt)
      .sort((a, b) => a.sortOrder - b.sortOrder);
  }

  getShoppingSummary(): { unchecked: number; checked: number } {
    const shoppingList = this.lists().find((list) => list.key === 'shopping' && !list.deletedAt);
    if (!shoppingList) return { unchecked: 0, checked: 0 };

    const activeShoppingItems = this.items().filter((item) => item.listId === shoppingList.id && !item.deletedAt);
    return {
      unchecked: activeShoppingItems.filter((item) => !item.completed).length,
      checked: activeShoppingItems.filter((item) => item.completed).length,
    };
  }

  destroy(): void {
    this.unsubscribeRealtime();
  }

  private async loadInternal(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);

    try {
      this.userId = await this.getSessionUserId();
      await this.restoreLocalData();
      this.updateOfflineState();

      if (!this.hasConnection()) {
        return;
      }

      const resolvedWorkspaceId = await this.resolveWorkspaceId();
      if (this.workspaceId && this.workspaceId !== resolvedWorkspaceId) {
        await this.resetLocalData();
      }
      this.workspaceId = resolvedWorkspaceId;

      await this.ensureWorkspaceLists();
      await this.fetchRemote();
      await this.syncPending();
      this.subscribeRealtime();
      this.error.set(null);
    } catch (error) {
      if (!this.hasConnection() && (this.lists().length > 0 || this.items().length > 0)) {
        this.error.set(null);
      } else {
        this.error.set(this.toErrorMessage(error, 'No se pudieron cargar las listas.'));
      }
    } finally {
      this.loading.set(false);
    }
  }

  private async getSessionUserId(): Promise<string> {
    const { data, error } = await this.supabase.client.auth.getSession();
    if (error) throw error;

    const userId = data.session?.user.id;
    if (!userId) {
      throw new Error('No hay una sesión autenticada.');
    }
    return userId;
  }

  private async resolveWorkspaceId(): Promise<string> {
    if (!this.userId) {
      throw new Error('No hay una sesión autenticada.');
    }

    const { data, error } = await this.supabase.client
      .from('workspace_members')
      .select('workspace_id')
      .eq('user_id', this.userId);

    if (error) throw error;

    const ids = [...new Set((data ?? []).map((row) => row.workspace_id))];
    if (ids.length !== 1) {
      throw new Error(`Se esperaba un workspace y se encontraron ${ids.length}.`);
    }
    return ids[0];
  }

  private async ensureWorkspaceLists(): Promise<void> {
    if (!this.workspaceId) return;

    const { error } = await this.supabase.client.rpc('ensure_workspace_lists', {
      p_workspace_id: this.workspaceId,
    });
    if (error) throw error;
  }

  private async fetchRemote(): Promise<void> {
    if (!this.workspaceId) return;

    const [listsResponse, itemsResponse] = await Promise.all([
      this.supabase.client
        .from('lists')
        .select('id,workspace_id,key,name,is_default,sort_order,is_archived,deleted_at')
        .eq('workspace_id', this.workspaceId)
        .order('sort_order', { ascending: true }),
      this.supabase.client
        .from('list_items')
        .select('id,workspace_id,list_id,name,is_completed,position')
        .eq('workspace_id', this.workspaceId)
        .order('position', { ascending: true }),
    ]);

    if (listsResponse.error) throw listsResponse.error;
    if (itemsResponse.error) throw itemsResponse.error;

    let remoteLists: WorkspaceList[] = (listsResponse.data ?? []).map((row) => ({
      id: row.id,
      workspaceId: row.workspace_id,
      key: row.key,
      name: row.name,
      isDefault: row.is_default,
      sortOrder: row.sort_order,
      deletedAt: row.deleted_at ?? (row.is_archived ? 'archived' : null),
    }));
    let remoteItems: WorkspaceListItem[] = (itemsResponse.data ?? []).map((row) => ({
      id: row.id,
      workspaceId: row.workspace_id,
      listId: row.list_id,
      name: row.name,
      completed: row.is_completed,
      sortOrder: row.position,
      deletedAt: null,
    }));

    await this.restoreQueue();
    remoteLists = this.applyQueueToLists(remoteLists);

    const activeListIds = new Set(remoteLists.filter((list) => !list.deletedAt).map((list) => list.id));
    remoteItems = this.applyQueueToItems(remoteItems, activeListIds);

    this.lists.set(remoteLists);
    this.items.set(remoteItems);
    await this.saveCache();
  }

  private applyQueueToLists(remoteLists: WorkspaceList[]): WorkspaceList[] {
    let lists = remoteLists;

    for (const operation of this.queue) {
      switch (operation.type) {
        case 'createList':
          if (!lists.some((list) => list.id === operation.listId)) {
            lists = [
              ...lists,
              {
                id: operation.listId,
                workspaceId: this.workspaceId ?? '',
                key: null,
                name: operation.name,
                isDefault: false,
                sortOrder: this.nextListOrderFor(lists),
                deletedAt: null,
              },
            ];
          }
          break;
        case 'renameList':
          lists = lists.map((list) => (list.id === operation.listId ? { ...list, name: operation.name } : list));
          break;
        case 'deleteList':
          lists = lists.map((list) =>
            list.id === operation.listId ? { ...list, deletedAt: new Date().toISOString() } : list,
          );
          break;
        case 'reorderLists':
          lists = this.applyListOrder(lists, operation.listIds);
          break;
      }
    }

    return lists;
  }

  private applyQueueToItems(remoteItems: WorkspaceListItem[], activeListIds: Set<string>): WorkspaceListItem[] {
    let items = remoteItems.filter((item) => activeListIds.has(item.listId));

    for (const operation of this.queue) {
      switch (operation.type) {
        case 'createItem':
          if (!items.some((item) => item.id === operation.itemId) && activeListIds.has(operation.listId)) {
            items = [
              ...items,
              {
                id: operation.itemId,
                workspaceId: this.workspaceId ?? '',
                listId: operation.listId,
                name: operation.name,
                completed: false,
                sortOrder: this.nextItemOrderFor(items, operation.listId),
                deletedAt: null,
              },
            ];
          }
          break;
        case 'renameItem':
          items = items.map((item) => (item.id === operation.itemId ? { ...item, name: operation.name } : item));
          break;
        case 'toggleItem':
          items = items.map((item) =>
            item.id === operation.itemId ? { ...item, completed: operation.completed } : item,
          );
          break;
        case 'deleteItem':
          items = items.filter((item) => item.id !== operation.itemId);
          break;
        case 'clearCompleted': {
          const removedIds = new Set(operation.itemIds);
          items = items.filter((item) => !removedIds.has(item.id));
          break;
        }
        case 'reorderItems':
          items = this.applyItemOrder(items, operation.listId, operation.itemIds);
          break;
      }
    }

    return items;
  }

  private applyListOrder(lists: WorkspaceList[], orderedIds: readonly string[]): WorkspaceList[] {
    const activeLists = lists.filter((list) => !list.deletedAt);
    const sequence = this.orderActiveLists(activeLists, orderedIds);
    const orderById = new Map(sequence.map((list, index) => [list.id, index]));

    return lists.map((list) => (orderById.has(list.id) ? { ...list, sortOrder: orderById.get(list.id)! } : list));
  }

  private applyItemOrder(
    items: WorkspaceListItem[],
    listId: string,
    orderedIds: readonly string[],
  ): WorkspaceListItem[] {
    const activeItems = items.filter((item) => item.listId === listId);
    const sequence = this.orderActiveItems(activeItems, orderedIds);
    const orderById = new Map(sequence.map((item, index) => [item.id, index]));

    return items.map((item) =>
      item.listId === listId && orderById.has(item.id) ? { ...item, sortOrder: orderById.get(item.id)! } : item,
    );
  }

  private orderActiveLists(activeLists: WorkspaceList[], orderedIds: readonly string[]): WorkspaceList[] {
    const byId = new Map(activeLists.map((list) => [list.id, list]));
    const ordered = orderedIds
      .map((id) => byId.get(id))
      .filter((list): list is WorkspaceList => list !== undefined);
    const orderedIdSet = new Set(ordered.map((list) => list.id));
    const rest = activeLists
      .filter((list) => !orderedIdSet.has(list.id))
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));

    return [...ordered, ...rest];
  }

  private orderActiveItems(activeItems: WorkspaceListItem[], orderedIds: readonly string[]): WorkspaceListItem[] {
    const byId = new Map(activeItems.map((item) => [item.id, item]));
    const ordered = orderedIds
      .map((id) => byId.get(id))
      .filter((item): item is WorkspaceListItem => item !== undefined);
    const orderedIdSet = new Set(ordered.map((item) => item.id));
    const rest = activeItems
      .filter((item) => !orderedIdSet.has(item.id))
      .sort((a, b) => a.sortOrder - b.sortOrder);

    return [...ordered, ...rest];
  }

  private async queueOrRun(operation: QueuedOperation): Promise<void> {
    await this.saveCache();

    if (!this.hasConnection()) {
      this.queue.push(operation);
      await this.saveQueue();
      this.syncing.set(false);
      return;
    }

    try {
      await this.execute(operation);
    } catch (error) {
      if (error instanceof StaleListOperationError) {
        await this.fetchRemote().catch(() => undefined);
        return;
      }

      this.queue.push(operation);
      await this.saveQueue();
      this.error.set(this.toErrorMessage(error, 'El cambio no se pudo guardar.'));
      return;
    }

    try {
      await this.fetchRemote();
      this.error.set(null);
    } catch (error) {
      this.error.set(this.toErrorMessage(error, 'El cambio se guardó, pero no se pudo actualizar la lista.'));
    }
  }

  private syncPending(): Promise<void> {
    this.syncPromise ??= this.syncPendingInternal().finally(() => {
      this.syncPromise = null;
    });
    return this.syncPromise;
  }

  private async syncPendingInternal(): Promise<void> {
    await this.restoreQueue();
    if (this.queue.length === 0 || !this.hasConnection()) return;

    this.syncing.set(true);
    const remaining: QueuedOperation[] = [];

    for (const operation of this.queue) {
      try {
        await this.execute(operation);
      } catch (error) {
        // An item queued for a list deleted on the other device can never be
        // saved. Drop it instead of retrying it forever.
        if (!(error instanceof StaleListOperationError)) {
          remaining.push(operation);
        }
      }
    }

    this.queue.splice(0, this.queue.length, ...remaining);
    await this.saveQueue();

    try {
      await this.fetchRemote();
      this.error.set(
        remaining.length > 0 ? 'Algunos cambios no se pudieron sincronizar. Se reintentará automáticamente.' : null,
      );
    } catch (error) {
      this.error.set(this.toErrorMessage(error, 'No se pudieron actualizar las listas.'));
    } finally {
      this.syncing.set(false);
    }
  }

  private async execute(operation: QueuedOperation): Promise<void> {
    if (!this.workspaceId) {
      throw new Error('No se pudo resolver el workspace.');
    }

    const client = this.supabase.client;

    switch (operation.type) {
      case 'createList': {
        const list = this.lists().find((entry) => entry.id === operation.listId);
        const { error } = await client.from('lists').insert({
          id: operation.listId,
          workspace_id: this.workspaceId,
          key: null,
          name: operation.name,
          type: 'custom',
          is_default: false,
          sort_order: list?.sortOrder ?? this.nextListOrder(),
          created_by: this.userId,
        });
        // A retried create after a lost response is already saved.
        if (error && error.code !== '23505') throw error;
        break;
      }
      case 'renameList': {
        const list = this.lists().find((entry) => entry.id === operation.listId && !entry.deletedAt);
        if (!list) break;

        const { error } = await client.from('lists').update({ name: operation.name }).eq('id', operation.listId);
        if (error) throw error;
        break;
      }
      case 'deleteList': {
        const { error } = await client.rpc('delete_list', { p_list_id: operation.listId });
        if (error) throw error;
        break;
      }
      case 'createItem': {
        const list = this.lists().find((entry) => entry.id === operation.listId && !entry.deletedAt);
        if (!list) throw new StaleListOperationError();

        const item = this.items().find((entry) => entry.id === operation.itemId);
        const { error } = await client.from('list_items').insert({
          id: operation.itemId,
          workspace_id: this.workspaceId,
          list_id: operation.listId,
          name: operation.name,
          is_completed: false,
          position: item?.sortOrder ?? this.nextItemOrder(operation.listId),
          created_by: this.userId,
        });
        if (error && error.code !== '23505') throw error;
        break;
      }
      case 'renameItem': {
        if (!this.items().some((entry) => entry.id === operation.itemId)) break;

        const { error } = await client.from('list_items').update({ name: operation.name }).eq('id', operation.itemId);
        if (error) throw error;
        break;
      }
      case 'toggleItem': {
        if (!this.items().some((entry) => entry.id === operation.itemId)) break;

        const { error } = await client
          .from('list_items')
          .update({ is_completed: operation.completed })
          .eq('id', operation.itemId);
        if (error) throw error;
        break;
      }
      case 'deleteItem': {
        const { error } = await client
          .from('list_items')
          .delete()
          .eq('id', operation.itemId)
          .eq('workspace_id', this.workspaceId);
        if (error) throw error;
        break;
      }
      case 'clearCompleted': {
        if (operation.itemIds.length === 0) break;
        const { error } = await client
          .from('list_items')
          .delete()
          .in('id', operation.itemIds)
          .eq('workspace_id', this.workspaceId);
        if (error) throw error;
        break;
      }
      case 'reorderLists': {
        const { error } = await client.rpc('reorder_lists', {
          p_workspace_id: this.workspaceId,
          p_list_ids: operation.listIds,
        });
        if (error) throw error;
        break;
      }
      case 'reorderItems': {
        const { error } = await client.rpc('reorder_list_items', {
          p_list_id: operation.listId,
          p_item_ids: operation.itemIds,
        });
        if (error) throw error;
        break;
      }
    }
  }

  private subscribeRealtime(): void {
    if (this.realtimeChannel || !this.workspaceId || !this.hasConnection()) return;

    this.realtimeChannel = this.supabase.client
      .channel(`workspace-lists-${this.workspaceId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'lists',
          filter: `workspace_id=eq.${this.workspaceId}`,
        },
        () => void this.refreshAfterRealtime(),
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'list_items',
          filter: `workspace_id=eq.${this.workspaceId}`,
        },
        () => void this.refreshAfterRealtime(),
      )
      .subscribe();
  }

  private unsubscribeRealtime(): void {
    if (!this.realtimeChannel) return;

    const channel = this.realtimeChannel;
    this.realtimeChannel = null;
    void this.supabase.client.removeChannel(channel);
  }

  private async refreshAfterRealtime(): Promise<void> {
    try {
      await this.fetchRemote();
      this.error.set(null);
    } catch (error) {
      this.error.set(this.toErrorMessage(error, 'No se pudieron actualizar las listas.'));
    }
  }

  private handleOnline = (): void => {
    this.updateOfflineState();
    void this.reconnect();
  };

  private handleOffline = (): void => {
    this.updateOfflineState();
    this.unsubscribeRealtime();
  };

  private async reconnect(): Promise<void> {
    if (!this.workspaceId) {
      await this.load();
      return;
    }

    try {
      // Refresh first so queued operations know which remote rows still exist.
      await this.fetchRemote();
    } catch (error) {
      this.error.set(this.toErrorMessage(error, 'No se pudieron actualizar las listas.'));
      return;
    }

    await this.syncPending();
    this.subscribeRealtime();
  }

  private hasConnection(): boolean {
    return typeof navigator === 'undefined' || navigator.onLine;
  }

  private updateOfflineState(): void {
    this.offline.set(!this.hasConnection());
  }

  private nextListOrder(): number {
    return this.nextListOrderFor(this.lists());
  }

  private nextListOrderFor(lists: readonly WorkspaceList[]): number {
    return lists.filter((list) => !list.deletedAt).reduce((max, list) => Math.max(max, list.sortOrder), -1) + 1;
  }

  private nextItemOrder(listId: string): number {
    return this.nextItemOrderFor(this.items(), listId);
  }

  private nextItemOrderFor(items: readonly WorkspaceListItem[], listId: string): number {
    return (
      items.filter((item) => item.listId === listId).reduce((max, item) => Math.max(max, item.sortOrder), -1) + 1
    );
  }

  private openDatabase(): Promise<IDBDatabase | null> {
    if (!globalThis.indexedDB) return Promise.resolve(null);

    return new Promise((resolve, reject) => {
      const request = globalThis.indexedDB.open(DATABASE_NAME, DATABASE_VERSION);

      request.onupgradeneeded = (event) => {
        const database = request.result;
        const transaction = request.transaction;
        if (!database.objectStoreNames.contains(STATE_STORE)) database.createObjectStore(STATE_STORE);
        if (!database.objectStoreNames.contains(QUEUE_STORE)) database.createObjectStore(QUEUE_STORE);

        // Version 1 stored a single cache and queue under the "data" key. Keep
        // them, re-keyed per user, so pending offline changes survive the app
        // update instead of being discarded.
        if (event.oldVersion > 0 && event.oldVersion < DATABASE_VERSION && transaction && this.userId) {
          const stateStore = transaction.objectStore(STATE_STORE);
          const legacyStateRequest = stateStore.get('data');
          legacyStateRequest.onsuccess = () => {
            const legacy = legacyStateRequest.result as { lists?: unknown; items?: unknown } | undefined;
            if (legacy && Array.isArray(legacy.lists) && Array.isArray(legacy.items)) {
              stateStore.put(
                { workspaceId: null, lists: legacy.lists, items: legacy.items } satisfies CachedListsState,
                this.stateKey(),
              );
            }
            stateStore.delete('data');
          };

          const queueStore = transaction.objectStore(QUEUE_STORE);
          const legacyQueueRequest = queueStore.get('data');
          legacyQueueRequest.onsuccess = () => {
            const legacy = legacyQueueRequest.result as unknown;
            if (Array.isArray(legacy) && legacy.length > 0) {
              queueStore.put(
                { workspaceId: null, operations: legacy as QueuedOperation[] } satisfies PersistedQueue,
                this.queueKey(),
              );
            }
            queueStore.delete('data');
          };
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  private async restoreLocalData(): Promise<void> {
    if (!this.userId) return;

    try {
      const database = await this.openDatabase();
      if (!database) return;

      const cached = await this.readStore<CachedListsState>(database, STATE_STORE, this.stateKey());
      if (cached && Array.isArray(cached.lists) && Array.isArray(cached.items)) {
        if (!this.workspaceId || cached.workspaceId === this.workspaceId) {
          this.workspaceId = cached.workspaceId ?? this.workspaceId;
          this.lists.set(cached.lists);
          this.items.set(cached.items.filter((item) => !item.deletedAt));
        }
      }

      const queued = await this.readStore<PersistedQueue>(database, QUEUE_STORE, this.queueKey());
      if (queued && Array.isArray(queued.operations)) {
        if (!this.workspaceId || queued.workspaceId === this.workspaceId) {
          this.workspaceId = queued.workspaceId ?? this.workspaceId;
          this.queue.splice(0, this.queue.length, ...queued.operations);
        }
      }
    } catch (error) {
      console.warn('No se pudo restaurar la caché local de listas.', error);
    }
  }

  private async restoreQueue(): Promise<void> {
    if (!this.userId) return;

    try {
      const database = await this.openDatabase();
      if (!database) return;

      const queued = await this.readStore<PersistedQueue>(database, QUEUE_STORE, this.queueKey());
      if (queued && Array.isArray(queued.operations)) {
        if (!this.workspaceId || queued.workspaceId === this.workspaceId) {
          this.queue.splice(0, this.queue.length, ...queued.operations);
        }
      }
    } catch (error) {
      console.warn('No se pudo restaurar la cola local de listas.', error);
    }
  }

  private async saveCache(): Promise<void> {
    if (!this.userId) return;

    try {
      const database = await this.openDatabase();
      if (!database) return;

      await this.writeStore<CachedListsState>(database, STATE_STORE, this.stateKey(), {
        workspaceId: this.workspaceId,
        lists: this.lists(),
        items: this.items(),
      });
    } catch (error) {
      console.warn('No se pudo guardar la caché local de listas.', error);
    }
  }

  private async saveQueue(): Promise<void> {
    if (!this.userId) return;

    try {
      const database = await this.openDatabase();
      if (!database) return;

      await this.writeStore<PersistedQueue>(database, QUEUE_STORE, this.queueKey(), {
        workspaceId: this.workspaceId,
        operations: [...this.queue],
      });
    } catch (error) {
      console.warn('No se pudo guardar la cola local de listas.', error);
    }
  }

  private async resetLocalData(): Promise<void> {
    this.lists.set([]);
    this.items.set([]);
    this.queue.splice(0, this.queue.length);

    try {
      const database = await this.openDatabase();
      if (!database) return;

      await this.deleteStore(database, STATE_STORE, this.stateKey());
      await this.deleteStore(database, QUEUE_STORE, this.queueKey());
    } catch (error) {
      console.warn('No se pudo limpiar la caché local de listas.', error);
    }
  }

  private stateKey(): string {
    return `state:${this.userId ?? 'anonymous'}`;
  }

  private queueKey(): string {
    return `queue:${this.userId ?? 'anonymous'}`;
  }

  private readStore<T>(database: IDBDatabase, storeName: string, key: string): Promise<T | undefined> {
    return new Promise((resolve, reject) => {
      const request = database.transaction(storeName, 'readonly').objectStore(storeName).get(key);
      request.onsuccess = () => resolve(request.result as T | undefined);
      request.onerror = () => reject(request.error);
    });
  }

  private writeStore<T>(database: IDBDatabase, storeName: string, key: string, value: T): Promise<void> {
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(storeName, 'readwrite');
      transaction.objectStore(storeName).put(value, key);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
  }

  private deleteStore(database: IDBDatabase, storeName: string, key: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(storeName, 'readwrite');
      transaction.objectStore(storeName).delete(key);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
  }

  private newId(): string {
    return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }

  private toErrorMessage(error: unknown, fallback = 'Ocurrió un error con las listas.'): string {
    if (error instanceof Error) return error.message;
    if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
      const postgrestError = error as PostgrestError;
      return postgrestError.message;
    }
    return fallback;
  }
}
