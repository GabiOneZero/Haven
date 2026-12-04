import { TestBed } from '@angular/core/testing';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ListsService } from './lists.service';
import { SupabaseService } from './supabase.service';

type Row = Record<string, unknown>;

interface QueryResult {
  data: unknown;
  error: { message: string; code: string } | null;
}

type Filter = { operation: 'eq' | 'in'; column: string; value: unknown };

class MockQueryBuilder implements PromiseLike<QueryResult> {
  private operation: 'select' | 'insert' | 'update' | 'delete' = 'select';
  private payload: Row | Row[] | null = null;
  private readonly filters: Filter[] = [];
  private orderSpec: { column: string; ascending: boolean } | null = null;

  constructor(
    private readonly database: MockDatabase,
    private readonly table: string,
  ) {}

  select(): this {
    return this;
  }

  insert(payload: Row | Row[]): this {
    this.operation = 'insert';
    this.payload = payload;
    return this;
  }

  update(payload: Row): this {
    this.operation = 'update';
    this.payload = payload;
    return this;
  }

  delete(): this {
    this.operation = 'delete';
    return this;
  }

  eq(column: string, value: unknown): this {
    this.filters.push({ operation: 'eq', column, value });
    return this;
  }

  in(column: string, values: readonly unknown[]): this {
    this.filters.push({ operation: 'in', column, value: values });
    return this;
  }

  order(column: string, options?: { ascending?: boolean }): this {
    this.orderSpec = { column, ascending: options?.ascending ?? true };
    return this;
  }

  then<TResult1 = QueryResult, TResult2 = never>(
    onfulfilled?: ((value: QueryResult) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return Promise.resolve(this.run()).then(onfulfilled, onrejected);
  }

  private run(): QueryResult {
    const rows = this.database.rows(this.table);

    if (this.operation === 'insert') {
      const values = Array.isArray(this.payload) ? this.payload : [this.payload];
      for (const value of values) {
        if (!value) continue;
        const row = { ...value };
        if (this.table === 'lists') {
          row.is_archived ??= false;
          row.deleted_at ??= null;
        }
        if (this.table === 'list_items') row.deleted_at ??= null;
        rows.push(row);
      }
      return { data: null, error: null };
    }

    if (this.operation === 'update') {
      for (const row of rows.filter((row) => this.matches(row))) {
        Object.assign(row, this.payload);
      }
      return { data: null, error: null };
    }

    if (this.operation === 'delete') {
      this.database.replaceRows(
        this.table,
        rows.filter((row) => !this.matches(row)),
      );
      return { data: null, error: null };
    }

    let result = rows.filter((row) => this.matches(row)).map((row) => ({ ...row }));
    if (this.orderSpec) {
      const { column, ascending } = this.orderSpec;
      result = result.sort((left, right) => {
        const leftValue = left[column] as number | string;
        const rightValue = right[column] as number | string;
        if (leftValue === rightValue) return 0;
        return (leftValue < rightValue ? -1 : 1) * (ascending ? 1 : -1);
      });
    }
    return { data: result, error: null };
  }

  private matches(row: Row): boolean {
    return this.filters.every((filter) => {
      const value = row[filter.column];
      if (filter.operation === 'eq') return value === filter.value;
      return Array.isArray(filter.value) && filter.value.includes(value);
    });
  }
}

class MockDatabase {
  readonly tables: Record<string, Row[]> = {};
  readonly rpcCalls: Array<{ name: string; params: Record<string, unknown> }> = [];

  rows(table: string): Row[] {
    this.tables[table] ??= [];
    return this.tables[table];
  }

  replaceRows(table: string, rows: Row[]): void {
    this.tables[table] = rows;
  }

  from(table: string): MockQueryBuilder {
    return new MockQueryBuilder(this, table);
  }

  rpc(name: string, params: Record<string, unknown>): QueryResult {
    this.rpcCalls.push({ name, params });
    const lists = this.rows('lists');
    const items = this.rows('list_items');

    switch (name) {
      case 'ensure_workspace_lists': {
        const workspaceId = params['p_workspace_id'] as string;
        const existing = lists.find((list) => list['workspace_id'] === workspaceId && list['key'] === 'shopping');
        if (!existing) {
          lists.push({
            id: `shopping-${workspaceId}`,
            workspace_id: workspaceId,
            key: 'shopping',
            name: 'Compra',
            type: 'shopping',
            is_default: true,
            sort_order: 0,
            is_archived: false,
            deleted_at: null,
          });
        } else {
          existing['is_default'] = true;
          existing['deleted_at'] = null;
          existing['is_archived'] = false;
        }
        break;
      }
      case 'delete_list': {
        const listId = params['p_list_id'] as string;
        const list = lists.find((entry) => entry['id'] === listId);
        if (list) {
          list['deleted_at'] = new Date().toISOString();
          list['is_archived'] = true;
        }
        this.replaceRows(
          'list_items',
          items.filter((item) => item['list_id'] !== listId),
        );
        break;
      }
      case 'reorder_lists': {
        const workspaceId = params['p_workspace_id'] as string;
        const listIds = params['p_list_ids'] as string[];
        listIds.forEach((listId, index) => {
          const list = lists.find(
            (entry) =>
              entry['id'] === listId && entry['workspace_id'] === workspaceId && entry['deleted_at'] == null,
          );
          if (list) list['sort_order'] = index;
        });
        break;
      }
      case 'reorder_list_items': {
        const listId = params['p_list_id'] as string;
        const itemIds = params['p_item_ids'] as string[];
        itemIds.forEach((itemId, index) => {
          const item = items.find((entry) => entry['id'] === itemId && entry['list_id'] === listId);
          if (item) item['position'] = index;
        });
        break;
      }
    }

    return { data: null, error: null };
  }
}

interface SupabaseMock {
  client: {
    auth: { getSession: ReturnType<typeof vi.fn> };
    from: ReturnType<typeof vi.fn>;
    rpc: ReturnType<typeof vi.fn>;
    channel: ReturnType<typeof vi.fn>;
    removeChannel: ReturnType<typeof vi.fn>;
  };
  setUser: (userId: string) => void;
  realtimeHandlers: Array<() => void>;
}

function createSupabaseMock(database: MockDatabase, initialUserId: string): SupabaseMock {
  let userId = initialUserId;
  const realtimeHandlers: Array<() => void> = [];

  const channel: { on: ReturnType<typeof vi.fn>; subscribe: ReturnType<typeof vi.fn> } = {
    on: vi.fn((_event: string, _filter: unknown, handler: () => void) => {
      realtimeHandlers.push(handler);
      return channel;
    }),
    subscribe: vi.fn(() => channel),
  };

  return {
    client: {
      auth: {
        getSession: vi.fn().mockImplementation(() =>
          Promise.resolve({
            data: { session: { user: { id: userId } } },
            error: null,
          }),
        ),
      },
      from: vi.fn((table: string) => database.from(table)),
      rpc: vi.fn((name: string, params: Record<string, unknown>) => Promise.resolve(database.rpc(name, params))),
      channel: vi.fn(() => channel),
      removeChannel: vi.fn().mockResolvedValue(undefined),
    },
    setUser: (value: string) => {
      userId = value;
    },
    realtimeHandlers,
  };
}

function shoppingListRow(overrides: Row = {}): Row {
  return {
    id: 'list-shopping',
    workspace_id: 'workspace-1',
    key: 'shopping',
    name: 'Compra',
    type: 'shopping',
    is_default: true,
    sort_order: 0,
    is_archived: false,
    deleted_at: null,
    created_by: 'user-1',
    ...overrides,
  };
}

function customListRow(id = 'list-trip', sortOrder = 1, overrides: Row = {}): Row {
  return {
    id,
    workspace_id: 'workspace-1',
    key: null,
    name: 'Viaje',
    type: 'custom',
    is_default: false,
    sort_order: sortOrder,
    is_archived: false,
    deleted_at: null,
    created_by: 'user-1',
    ...overrides,
  };
}

function itemRow(overrides: Row = {}): Row {
  return {
    id: 'item-1',
    workspace_id: 'workspace-1',
    list_id: 'list-shopping',
    name: 'Leche',
    is_completed: false,
    position: 0,
    deleted_at: null,
    created_by: 'user-1',
    ...overrides,
  };
}

let userCounter = 0;

describe('ListsService', () => {
  let service: ListsService;
  let database: MockDatabase;
  let supabase: SupabaseMock;
  let online: boolean;

  beforeEach(() => {
    online = true;
    vi.spyOn(window.navigator, 'onLine', 'get').mockImplementation(() => online);
  });

  afterEach(() => {
    service?.destroy();
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  function setup(options: { userId?: string; lists?: Row[]; items?: Row[] } = {}): void {
    database = new MockDatabase();
    const userId = options.userId ?? `list-test-user-${++userCounter}`;
    database.rows('workspace_members').push({ workspace_id: 'workspace-1', user_id: userId });
    if (options.lists) database.rows('lists').push(...options.lists.map((row) => ({ ...row })));
    if (options.items) database.rows('list_items').push(...options.items.map((row) => ({ ...row })));

    supabase = createSupabaseMock(database, userId);
    TestBed.configureTestingModule({
      providers: [
        ListsService,
        {
          provide: SupabaseService,
          useValue: { client: supabase.client },
        },
      ],
    });
    service = TestBed.inject(ListsService);
  }

  it('loads every persisted list and the items that belong to it', async () => {
    setup({
      lists: [shoppingListRow(), customListRow()],
      items: [itemRow(), itemRow({ id: 'item-2', list_id: 'list-trip', name: 'Maleta', position: 0 })],
    });

    await service.load();

    expect(service.getActiveLists().map((list) => list.id)).toEqual(['list-shopping', 'list-trip']);
    expect(service.getActiveItems('list-trip').map((item) => item.name)).toEqual(['Maleta']);
    expect(service.loading()).toBe(false);
  });

  it('never renames or deletes the shopping list', async () => {
    setup({ lists: [shoppingListRow()] });
    await service.load();

    await service.renameList('list-shopping', 'Otra cosa');
    await service.deleteList('list-shopping');

    const shopping = database.rows('lists')[0];
    expect(shopping?.['name']).toBe('Compra');
    expect(shopping?.['deleted_at']).toBeNull();
    expect(database.rpcCalls.some((call) => call.name === 'delete_list')).toBe(false);
  });

  it('deletes list items physically instead of soft deleting them', async () => {
    setup({ lists: [shoppingListRow()], items: [itemRow()] });
    await service.load();

    await service.deleteItem('item-1');

    expect(database.rows('list_items')).toHaveLength(0);
    expect(service.getActiveItems('list-shopping')).toHaveLength(0);
  });

  it('soft deletes a list and physically removes its items', async () => {
    setup({
      lists: [shoppingListRow(), customListRow()],
      items: [itemRow({ list_id: 'list-trip' }), itemRow({ id: 'item-2' })],
    });
    await service.load();

    await service.deleteList('list-trip');

    const trip = database.rows('lists').find((list) => list['id'] === 'list-trip');
    expect(trip?.['deleted_at']).toBeTruthy();
    expect(database.rows('list_items').map((item) => item['id'])).toEqual(['item-2']);
    expect(service.getActiveLists().map((list) => list.id)).toEqual(['list-shopping']);
  });

  it('persists list and item order through the reorder RPCs', async () => {
    setup({
      lists: [shoppingListRow(), customListRow()],
      items: [itemRow({ id: 'item-1', position: 0 }), itemRow({ id: 'item-2', position: 1 })],
    });
    await service.load();

    await service.reorderLists(['list-trip', 'list-shopping']);
    expect(
      database
        .rows('lists')
        .slice()
        .sort((left, right) => Number(left['sort_order']) - Number(right['sort_order']))
        .map((list) => list['id']),
    ).toEqual(['list-trip', 'list-shopping']);

    await service.reorderItems('list-shopping', ['item-2', 'item-1']);
    expect(service.getActiveItems('list-shopping').map((item) => item.id)).toEqual(['item-2', 'item-1']);
    expect(database.rpcCalls.some((call) => call.name === 'reorder_lists')).toBe(true);
    expect(database.rpcCalls.some((call) => call.name === 'reorder_list_items')).toBe(true);
  });

  it('queues changes offline and synchronizes them when the connection returns', async () => {
    setup({ lists: [shoppingListRow()] });
    await service.load();

    online = false;
    await service.refresh();
    expect(service.offline()).toBe(true);

    await service.createList('Viaje');
    const trip = service.getActiveLists().find((list) => list.name === 'Viaje');
    expect(trip).toBeDefined();
    await service.createItem(trip!.id, 'Maleta');

    expect(database.rows('lists').some((list) => list['name'] === 'Viaje')).toBe(false);
    expect(database.rows('list_items').some((item) => item['name'] === 'Maleta')).toBe(false);

    online = true;
    await service.refresh();

    expect(service.offline()).toBe(false);
    expect(database.rows('lists').some((list) => list['name'] === 'Viaje')).toBe(true);
    expect(database.rows('list_items').some((item) => item['name'] === 'Maleta')).toBe(true);
    expect(service.error()).toBeNull();
  });

  it('drops queued items when their list was deleted on another device', async () => {
    setup({ lists: [shoppingListRow(), customListRow()] });
    await service.load();

    online = false;
    await service.refresh();
    await service.createItem('list-trip', 'Maleta');
    expect(service.getActiveItems('list-trip')).toHaveLength(1);

    const trip = database.rows('lists').find((list) => list['id'] === 'list-trip');
    if (trip) trip['deleted_at'] = new Date().toISOString();

    online = true;
    await service.refresh();

    expect(service.getActiveLists().some((list) => list.id === 'list-trip')).toBe(false);
    expect(database.rows('list_items').some((item) => item['name'] === 'Maleta')).toBe(false);
    expect(service.error()).toBeNull();
  });

  it('summarizes the shopping list for Home', async () => {
    setup({
      lists: [shoppingListRow()],
      items: [
        itemRow({ id: 'item-1' }),
        itemRow({ id: 'item-2', is_completed: true }),
        itemRow({ id: 'item-3', is_completed: true }),
      ],
    });
    await service.load();

    expect(service.getShoppingSummary()).toEqual({ unchecked: 1, checked: 2 });
  });

  it('refreshes the lists when Realtime reports a remote change', async () => {
    setup({ lists: [shoppingListRow()] });
    await service.load();

    database.rows('lists').push(customListRow('list-remote', 1));
    supabase.realtimeHandlers[0]?.();
    await vi.waitFor(() => {
      expect(service.getActiveLists().some((list) => list.id === 'list-remote')).toBe(true);
    });
  });

  it('restores the offline cache for the same user and isolates other users', async () => {
    const firstUser = `cache-user-${++userCounter}`;
    setup({
      userId: firstUser,
      lists: [shoppingListRow(), customListRow()],
      items: [itemRow({ list_id: 'list-trip', name: 'Maleta' })],
    });
    await service.load();
    service.destroy();

    online = false;
    const sameUser = TestBed.runInInjectionContext(() => new ListsService());
    await sameUser.load();
    expect(sameUser.getActiveLists().map((list) => list.id)).toEqual(['list-shopping', 'list-trip']);
    expect(sameUser.getActiveItems('list-trip').map((item) => item.name)).toEqual(['Maleta']);

    supabase.setUser(`cache-user-${++userCounter}`);
    const otherUser = TestBed.runInInjectionContext(() => new ListsService());
    await otherUser.load();
    expect(otherUser.getActiveLists()).toEqual([]);
    expect(otherUser.getActiveItems('list-trip')).toEqual([]);

    sameUser.destroy();
    otherUser.destroy();
  });
});
