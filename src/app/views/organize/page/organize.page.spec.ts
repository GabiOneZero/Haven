import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ListsService } from '../../../shared/services/lists.service';
import type { WorkspaceListItem } from '../../../shared/services/lists.service';
import { NotesService, type WorkspaceNote } from '../../../shared/services/notes.service';
import { TasksService } from '../../../shared/services/tasks.service';

import { OrganizePage } from './organize.page';

describe('OrganizePage', () => {
  let component: OrganizePage;
  let fixture: ComponentFixture<OrganizePage>;
  let loadingState = signal(false);
  let routeParams: BehaviorSubject<ReturnType<typeof convertToParamMap>>;

  beforeEach(async () => {
    loadingState = signal(false);
    routeParams = new BehaviorSubject(convertToParamMap({}));
    const availableLists = [
      { id: 'shopping-list', key: 'shopping', name: 'Compra', isDefault: true },
      { id: 'other-list', key: 'other', name: 'Otra', isDefault: false },
    ];
    const listsService = {
      loading: loadingState,
      syncing: signal(false),
      offline: signal(false),
      error: signal<string | null>(null),
      lists: signal([]),
      items: signal([]),
      load: vi.fn().mockResolvedValue(undefined),
      destroy: vi.fn(),
      getActiveLists: vi.fn(() => availableLists),
      getActiveItems: vi.fn(() => []),
      createList: vi.fn(),
      renameList: vi.fn(),
      deleteList: vi.fn(),
      createItem: vi.fn(),
      renameItem: vi.fn(),
      toggleItem: vi.fn(),
      deleteItem: vi.fn(),
      clearCompleted: vi.fn(),
      reorderLists: vi.fn().mockResolvedValue(undefined),
      reorderItems: vi.fn().mockResolvedValue(undefined),
    };
    const tasksService = {
      loading: signal(false),
      syncing: signal(false),
      offline: signal(false),
      error: signal<string | null>(null),
      tasks: signal([]),
      occurrences: signal([]),
      recurrences: signal([]),
      members: signal([]),
      load: vi.fn().mockResolvedValue(undefined),
      destroy: vi.fn(),
      getCurrentUserId: vi.fn(() => 'user-1'),
      createTask: vi.fn().mockResolvedValue(true),
      completeOccurrence: vi.fn().mockResolvedValue(true),
      uncompleteOccurrence: vi.fn().mockResolvedValue(true),
      clearCompleted: vi.fn().mockResolvedValue(true),
    };
    const notesService = {
      notes: signal<WorkspaceNote[]>([]),
      members: signal([]),
      loaded: signal(false),
      loading: signal(false),
      syncing: signal(false),
      offline: signal(false),
      error: signal<string | null>(null),
      load: vi.fn().mockResolvedValue(undefined),
      refresh: vi.fn().mockResolvedValue(undefined),
      createNote: vi.fn().mockResolvedValue(true),
      updateNote: vi.fn().mockResolvedValue(true),
      deleteNote: vi.fn().mockResolvedValue(true),
      getCurrentUserId: vi.fn(() => 'user-1'),
      getAuthorName: vi.fn((userId: string | null) => {
        if (userId === 'user-1') return 'Gabi';
        if (userId === 'user-2') return 'Aldara';
        return 'Miembro';
      }),
      isNoteOwnedByCurrent: vi.fn(() => true),
      destroy: vi.fn(),
    };
    await TestBed.configureTestingModule({
      imports: [OrganizePage],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { queryParamMap: routeParams.asObservable() } },
        { provide: ListsService, useValue: listsService },
        { provide: TasksService, useValue: tasksService },
        { provide: NotesService, useValue: notesService },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(OrganizePage);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('shows the lists skeleton while lists are loading', () => {
    loadingState.set(true);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('app-skeleton-lists [aria-busy="true"]')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('nav[aria-label="Colecciones"]')).toBeNull();
  });

  it('saves trimmed inline item edits and can cancel them', async () => {
    const item: WorkspaceListItem = {
      id: 'item-1',
      workspaceId: 'workspace-1',
      listId: 'list-1',
      name: 'Leche',
      completed: false,
      sortOrder: 0,
      deletedAt: null,
    };
    const listsService = TestBed.inject(ListsService);
    component.startEditingItem(item);
    await component.saveItemEdit();
    expect(listsService.renameItem).not.toHaveBeenCalled();

    component.startEditingItem(item);
    component.editingItemName = ' Leche entera ';
    await component.saveItemEdit();
    expect(listsService.renameItem).toHaveBeenCalledWith(item.id, 'Leche entera');
    expect(component.editingItemId()).toBeNull();

    component.startEditingItem(item);
    component.cancelItemEdit();
    expect(listsService.renameItem).toHaveBeenCalledTimes(1);
    expect(component.editingItemId()).toBeNull();
  });

  it('activates tasks lazily and opens the task modal', () => {
    component.setActiveTab('tasks');
    expect(component.activeTab()).toBe('tasks');
    expect(TestBed.inject(TasksService).load).toHaveBeenCalled();

    component.openTaskModal();
    expect(component.taskModalOpen()).toBe(true);
  });

  it('switches to the requested view when quick-add query params change', async () => {
    await fixture.whenStable();

    routeParams.next(convertToParamMap({ tab: 'tasks' }));
    expect(component.activeTab()).toBe('tasks');
    expect(TestBed.inject(TasksService).load).toHaveBeenCalled();

    component.selectList('other-list');
    routeParams.next(convertToParamMap({ list: 'shopping' }));
    expect(component.activeTab()).toBe('lists');
    expect(component.selectedListId()).toBe('shopping-list');
  });

  it('uses the existing green, orange, and purple palettes for assignee chips', () => {
    const tasksService = TestBed.inject(TasksService);
    tasksService.members.set([
      { id: 'user-1', displayName: 'Gabi' },
      { id: 'user-2', displayName: 'Aldara' },
    ]);

    component.taskAssigneeFilter.set('all');
    expect(component.getAssigneeChipStyle('all')).toEqual({
      backgroundColor: 'var(--haven-event-badge-green-bg)',
      borderColor: 'var(--haven-event-line-green)',
      color: 'var(--haven-event-badge-green-text)',
    });

    component.taskAssigneeFilter.set('user-1');
    expect(component.getAssigneeChipStyle('user-1').backgroundColor).toBe('var(--haven-event-badge-orange-bg)');

    component.taskAssigneeFilter.set('user-2');
    expect(component.getAssigneeChipStyle('user-2').backgroundColor).toBe('var(--haven-event-badge-purple-bg)');
  });

  it('uses the agenda tag palette for task assignees', () => {
    const tasksService = TestBed.inject(TasksService);
    tasksService.members.set([
      { id: 'user-1', displayName: 'Gabi' },
      { id: 'user-2', displayName: 'Aldara' },
    ]);

    expect(component.getTaskAssigneeTagStyle('user-1')).toEqual({
      backgroundColor: 'var(--haven-event-badge-orange-bg)',
      textColor: 'var(--haven-event-badge-orange-text)',
    });
    expect(component.getTaskAssigneeTagStyle('user-2')).toEqual({
      backgroundColor: 'var(--haven-event-badge-purple-bg)',
      textColor: 'var(--haven-event-badge-purple-text)',
    });
    expect(component.getTaskAssigneeTagStyle(null)).toEqual({
      backgroundColor: '#E5E7EB',
      textColor: '#374151',
    });
  });

  function noteFixture(overrides: Partial<WorkspaceNote> = {}): WorkspaceNote {
    return {
      id: 'note-1',
      workspaceId: 'workspace-1',
      createdBy: 'user-1',
      title: null,
      content: 'Este finde nos escapamos. Sin prisas, solo nosotros dos.',
      visibility: null,
      isPinned: false,
      isArchived: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      ...overrides,
    };
  }

  it('enables the notes tab and loads notes lazily', () => {
    const notesService = TestBed.inject(NotesService);
    expect(notesService.load).not.toHaveBeenCalled();

    component.setActiveTab('notes');
    expect(component.activeTab()).toBe('notes');
    expect(notesService.load).toHaveBeenCalledTimes(1);

    notesService.loaded.set(true);
    component.setActiveTab('notes');
    expect(notesService.load).toHaveBeenCalledTimes(1);
  });

  it('adds a trimmed note and clears the composer on success', async () => {
    const notesService = TestBed.inject(NotesService);
    component.noteText = '  He dejado tu café favorito listo  ';

    await component.addNote();

    expect(notesService.createNote).toHaveBeenCalledWith('He dejado tu café favorito listo');
    expect(component.noteText).toBe('');

    component.noteText = '   ';
    await component.addNote();
    expect(notesService.createNote).toHaveBeenCalledTimes(1);
  });

  it('activates the notes tab from the tab=notes query param', async () => {
    await fixture.whenStable();
    const notesService = TestBed.inject(NotesService);
    notesService.load.mockClear();

    routeParams.next(convertToParamMap({ tab: 'notes' }));
    await fixture.whenStable();

    expect(component.activeTab()).toBe('notes');
    expect(notesService.load).toHaveBeenCalledTimes(1);
  });

  it('only the author can confirm deletion, editing, or removing a note', async () => {
    const notesService = TestBed.inject(NotesService);
    const own = noteFixture();
    const foreign = noteFixture({ id: 'note-2', createdBy: 'user-2' });
    notesService.notes.set([foreign, own]);

    component.requestDeleteNote(foreign);
    expect(component.noteDeleteConfirmation()).toBeNull();
    component.startEditingNote(foreign);
    expect(component.editingNoteId()).toBeNull();

    component.requestDeleteNote(own);
    expect(component.noteDeleteConfirmation()).toBe(own.id);
    await component.deleteNote(own.id);
    expect(notesService.deleteNote).toHaveBeenCalledWith(own.id);
    expect(component.noteDeleteConfirmation()).toBeNull();
  });

  it('saves inline note edits only when the content changed', async () => {
    const notesService = TestBed.inject(NotesService);
    const own = noteFixture({ content: 'Hola' });
    notesService.notes.set([own]);

    component.startEditingNote(own);
    expect(component.editingNoteId()).toBe(own.id);

    component.editingNoteText = '  Hola  ';
    await component.saveNoteEdit();
    expect(notesService.updateNote).not.toHaveBeenCalled();

    component.startEditingNote(own);
    component.editingNoteText = 'Hola de nuevo';
    await component.saveNoteEdit();
    expect(notesService.updateNote).toHaveBeenCalledWith(own.id, 'Hola de nuevo');
    expect(component.editingNoteId()).toBeNull();
  });
});
