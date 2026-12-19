import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NotesService, NOTE_MAX_LENGTH } from './notes.service';
import { SupabaseService } from './supabase.service';

type Row = Record<string, unknown>;

interface QueryResult {
  data: unknown;
  error: { message: string; code: string } | null;
}

type Filter = { operation: 'eq' | 'in'; column: string; value: unknown };

class QueryBuilder implements PromiseLike<QueryResult> {
  private operation: 'select' | 'insert' | 'update' | 'delete' = 'select';
  private payload: Row | null = null;
  private readonly filters: Filter[] = [];
  private orderSpec: { column: string; ascending: boolean } | null = null;

  constructor(
    private readonly client: MockClient,
    private readonly table: string,
  ) {}

  select(): this {
    return this;
  }

  insert(payload: Row | Row[]): this {
    this.operation = 'insert';
    this.payload = Array.isArray(payload) ? payload[0]! : payload;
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

  private matches(row: Row): boolean {
    return this.filters.every((filter) => {
      const value = row[filter.column];
      if (filter.operation === 'eq') return value === filter.value;
      return Array.isArray(filter.value) && filter.value.includes(value);
    });
  }

  private run(): QueryResult {
    const rows = this.client.rows(this.table);

    if (this.operation === 'insert') {
      const row = { ...this.payload! };
      row.id ??= `note-${rows.length + 1}`;
      row.created_at ??= new Date().toISOString();
      row.updated_at ??= row.created_at;
      row.title ??= null;
      row.visibility ??= null;
      row.is_pinned ??= false;
      row.is_archived ??= false;
      rows.push(row);
      this.client.insertCalls.push({ table: this.table, row });
      return { data: null, error: null };
    }

    if (this.operation === 'update') {
      for (const row of rows.filter((entry) => this.matches(entry))) {
        Object.assign(row, this.payload);
      }
      this.client.updateCalls.push({ table: this.table, payload: this.payload, filters: [...this.filters] });
      return { data: null, error: null };
    }

    if (this.operation === 'delete') {
      this.client.replaceRows(this.table, rows.filter((row) => !this.matches(row)));
      this.client.deleteCalls.push({ table: this.table, filters: [...this.filters] });
      return { data: null, error: null };
    }

    let result = rows.filter((row) => this.matches(row)).map((row) => ({ ...row }));
    if (this.orderSpec) {
      const { column, ascending } = this.orderSpec;
      result = result.sort((left, right) => {
        const leftValue = left[column] as string;
        const rightValue = right[column] as string;
        if (leftValue === rightValue) return 0;
        return (leftValue < rightValue ? -1 : 1) * (ascending ? 1 : -1);
      });
    }
    return { data: result, error: null };
  }
}

class MockClient {
  readonly insertCalls: Array<{ table: string; row: Row }> = [];
  readonly updateCalls: Array<{ table: string; payload: Row; filters: Filter[] }> = [];
  readonly deleteCalls: Array<{ table: string; filters: Filter[] }> = [];
  readonly channelNames: string[] = [];
  readonly realtimeHandlers: Array<() => void> = [];
  removeChannelCalls = 0;

  constructor(private readonly data: Record<string, Row[]>) {}

  readonly auth = {
    getSession: () => Promise.resolve({ data: { session: { user: { id: 'user-1' } } }, error: null }),
  };

  rows(table: string): Row[] {
    this.data[table] ??= [];
    return this.data[table];
  }

  replaceRows(table: string, rows: Row[]): void {
    this.data[table] = rows;
  }

  from(table: string): QueryBuilder {
    return new QueryBuilder(this, table);
  }

  channel(name: string): { on: (event: string, filter: unknown, handler: () => void) => unknown; subscribe: () => unknown } {
    this.channelNames.push(name);
    const stub = {
      on: (_event: string, _filter: unknown, handler: () => void) => {
        this.realtimeHandlers.push(handler);
        return stub;
      },
      subscribe: () => undefined,
    };
    return stub;
  }

  removeChannel(): Promise<void> {
    this.removeChannelCalls += 1;
    return Promise.resolve();
  }
}

async function waitFor(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !condition(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function noteRow(id: string, createdBy: string, content: string, createdAt: string): Row {
  return {
    id,
    workspace_id: 'workspace-1',
    created_by: createdBy,
    title: null,
    content,
    visibility: null,
    is_pinned: false,
    is_archived: false,
    metadata: {},
    created_at: createdAt,
    updated_at: createdAt,
  };
}

describe('NotesService', () => {
  let service: NotesService;
  let client: MockClient;
  let data: Record<string, Row[]>;
  let online: boolean;

  beforeEach(() => {
    online = true;
    vi.spyOn(window.navigator, 'onLine', 'get').mockImplementation(() => online);
    data = {
      workspace_members: [
        { user_id: 'user-1', workspace_id: 'workspace-1' },
        { user_id: 'user-2', workspace_id: 'workspace-1' },
      ],
      profiles: [
        { id: 'user-1', display_name: 'Gabi' },
        { id: 'user-2', display_name: 'Aldara' },
      ],
      notes: [
        noteRow('note-1', 'user-1', 'Nota de Gabi', '2026-12-18T10:00:00Z'),
        noteRow('note-2', 'user-2', 'Nota de Aldara', '2026-12-19T10:00:00Z'),
      ],
    };
    client = new MockClient(data);
    TestBed.configureTestingModule({
      providers: [{ provide: SupabaseService, useValue: { client } }],
    });
    service = TestBed.inject(NotesService);
  });

  afterEach(() => {
    service.destroy();
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('loads the workspace notes newest first with the members', async () => {
    await service.load();

    expect(service.notes().map((note) => note.id)).toEqual(['note-2', 'note-1']);
    expect(service.members().map((member) => member.displayName)).toEqual(['Gabi', 'Aldara']);
    expect(service.loaded()).toBe(true);
    expect(service.error()).toBeNull();
  });

  it('keeps the loaded state visible when offline before the first load', async () => {
    online = false;
    await service.load();

    expect(service.offline()).toBe(true);
    expect(service.notes()).toHaveLength(0);
    expect(service.error()).toBeNull();
  });

  it('creates a note signed by the current user with trimmed content', async () => {
    await service.load();

    const success = await service.createNote('  Este finde nos escapamos  ');

    expect(success).toBe(true);
    expect(client.insertCalls[0]).toMatchObject({
      table: 'notes',
      row: { workspace_id: 'workspace-1', created_by: 'user-1', content: 'Este finde nos escapamos' },
    });
    expect(service.notes()[0].content).toBe('Este finde nos escapamos');
  });

  it('rejects empty or oversized notes without calling the server', async () => {
    await service.load();

    expect(await service.createNote('   ')).toBe(false);
    expect(service.error()).toContain('Escribe una nota');
    expect(await service.createNote('a'.repeat(NOTE_MAX_LENGTH + 1))).toBe(false);
    expect(service.error()).toContain(String(NOTE_MAX_LENGTH));
    expect(client.insertCalls).toHaveLength(0);
  });

  it('blocks note operations without a connection', async () => {
    await service.load();
    online = false;

    expect(await service.createNote('Hola')).toBe(false);
    expect(service.error()).toContain('Sin conexión');
    expect(client.insertCalls).toHaveLength(0);
  });

  it('only the author can update or delete a note', async () => {
    await service.load();
    const own = service.notes().find((note) => note.id === 'note-1')!;
    const foreign = service.notes().find((note) => note.id === 'note-2')!;

    expect(await service.updateNote(foreign.id, 'Cambiada')).toBe(false);
    expect(await service.deleteNote(foreign.id)).toBe(false);
    expect(client.updateCalls).toHaveLength(0);
    expect(client.deleteCalls).toHaveLength(0);
    expect(service.error()).toContain('Solo la persona que escribió la nota');

    expect(await service.updateNote(own.id, '   ')).toBe(false);
    expect(await service.updateNote(own.id, 'Cambiada')).toBe(true);
    expect(client.updateCalls[0]).toMatchObject({ table: 'notes', payload: { content: 'Cambiada' } });
    expect(client.updateCalls[0].filters).toEqual([
      { operation: 'eq', column: 'id', value: own.id },
      { operation: 'eq', column: 'workspace_id', value: 'workspace-1' },
      { operation: 'eq', column: 'created_by', value: 'user-1' },
    ]);

    expect(await service.deleteNote(own.id)).toBe(true);
    expect(data.notes.find((row) => row.id === own.id)).toBeUndefined();
    expect(client.deleteCalls[0].filters).toEqual([
      { operation: 'eq', column: 'id', value: own.id },
      { operation: 'eq', column: 'workspace_id', value: 'workspace-1' },
      { operation: 'eq', column: 'created_by', value: 'user-1' },
    ]);
  });

  it('resolves author names from the workspace members with a fallback', async () => {
    await service.load();

    expect(service.getAuthorName('user-1')).toBe('Gabi');
    expect(service.getAuthorName('user-2')).toBe('Aldara');
    expect(service.getAuthorName('unknown')).toBe('Miembro');
  });

  it('refetches the notes when a realtime change arrives', async () => {
    await service.load();

    expect(client.channelNames[0]).toBe('notes-workspace-1');
    expect(client.realtimeHandlers).toHaveLength(1);

    client.rows('notes').push(noteRow('note-3', 'user-2', 'Nota nueva', '2026-12-19T12:00:00Z'));
    client.realtimeHandlers[0]();
    await waitFor(() => service.notes().length === 3);

    expect(service.notes().map((note) => note.id)).toEqual(['note-3', 'note-2', 'note-1']);
  });

  it('removes the realtime channel when destroyed', async () => {
    await service.load();

    service.destroy();

    expect(client.removeChannelCalls).toBe(1);
  });
});

