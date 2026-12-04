import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ListsService } from '../../../shared/services/lists.service';
import type { WorkspaceListItem } from '../../../shared/services/lists.service';

import { OrganizePage } from './organize.page';

describe('OrganizePage', () => {
  let component: OrganizePage;
  let fixture: ComponentFixture<OrganizePage>;
  let loadingState = signal(false);

  beforeEach(async () => {
    loadingState = signal(false);
    const listsService = {
      loading: loadingState,
      syncing: signal(false),
      error: signal<string | null>(null),
      lists: signal([]),
      items: signal([]),
      load: vi.fn().mockResolvedValue(undefined),
      destroy: vi.fn(),
      getActiveLists: vi.fn(() => []),
      getActiveItems: vi.fn(() => []),
      createList: vi.fn(),
      renameList: vi.fn(),
      deleteList: vi.fn(),
      createItem: vi.fn(),
      renameItem: vi.fn(),
      toggleItem: vi.fn(),
      deleteItem: vi.fn(),
      clearCompleted: vi.fn(),
    };
    await TestBed.configureTestingModule({
      imports: [OrganizePage],
      providers: [provideRouter([]), { provide: ListsService, useValue: listsService }],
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
});
