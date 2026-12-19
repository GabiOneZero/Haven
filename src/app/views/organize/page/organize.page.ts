import type { CdkDragDrop } from '@angular/cdk/drag-drop';
import { DragDropModule, moveItemInArray } from '@angular/cdk/drag-drop';
import { CommonModule } from '@angular/common';
import { Component, effect, ElementRef, HostListener, inject, signal, ViewChild } from '@angular/core';
import type { OnDestroy, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { IonContent } from '@ionic/angular';
import type { Subscription } from 'rxjs';

import { IconComponent } from '../../../shared/components/icon/icon.component';
import { getOwnerStyles } from '../../../shared/components/tag/event-tag.utils';
import { TagComponent } from '../../../shared/components/tag/tag.component';
import { SegmentedTabsComponent } from '../../../shared/components/segmented-tabs/segmented-tabs.component';
import type { SegmentedTabOption } from '../../../shared/components/segmented-tabs/segmented-tabs.component';
import { SkeletonListsComponent } from '../../../shared/components/skeletons/skeleton-lists/skeleton-lists.component';
import { HeaderComponent } from '../../../shared/header/header.component';
import { ListsService, type WorkspaceList, type WorkspaceListItem } from '../../../shared/services/lists.service';
import { NotesService, type WorkspaceNote } from '../../../shared/services/notes.service';
import {
  TasksService,
  type TaskOccurrence,
  type TaskRecurrence,
  type WorkspaceTask,
} from '../../../shared/services/tasks.service';

@Component({
  selector: 'app-organize',
  standalone: true,
  imports: [
    CommonModule,
    DragDropModule,
    FormsModule,
    IonContent,
    HeaderComponent,
    IconComponent,
    TagComponent,
    SegmentedTabsComponent,
    SkeletonListsComponent,
  ],
  templateUrl: './organize.page.html',
  styleUrls: ['./organize.page.scss'],
})
export class OrganizePage implements OnInit, OnDestroy {
  private readonly listsService = inject(ListsService);
  private readonly tasksService = inject(TasksService);
  private readonly notesService = inject(NotesService);
  private readonly route = inject(ActivatedRoute);

  readonly loading = this.listsService.loading;
  readonly syncing = this.listsService.syncing;
  readonly offline = this.listsService.offline;
  readonly error = this.listsService.error;
  readonly organizeTabs: readonly SegmentedTabOption[] = [
    { id: 'tasks', label: 'Tareas' },
    { id: 'lists', label: 'Listas' },
    { id: 'notes', label: 'Notas' },
  ];
  readonly activeTab = signal<'tasks' | 'lists' | 'notes'>('lists');
  readonly taskSection = signal<'pending' | 'completed' | 'recurring'>('pending');
  readonly taskAssigneeFilter = signal<'all' | string>('all');
  readonly taskModalOpen = signal(false);
  readonly taskClearConfirmation = signal(false);
  readonly taskTitle = signal('');
  readonly taskAssignedTo = signal<string | null>(null);
  readonly taskWeekly = signal(false);
  private taskModalOpener: HTMLElement | null = null;
  private routeParamsSubscription?: Subscription;
  readonly selectedListId = signal<string | null>(null);
  readonly editingItemId = signal<string | null>(null);
  readonly newListName = signal('');
  readonly newItemName = signal('');
  readonly clearConfirmation = signal(false);
  readonly hideClearConfirmation = signal(false);
  newListNameText = '';
  newItemNameText = '';
  editingItemName = '';
  private editingItemOriginalName = '';
  hideClearConfirmationValue = false;
  noteText = '';
  readonly noteDeleteConfirmation = signal<string | null>(null);
  readonly editingNoteId = signal<string | null>(null);
  editingNoteText = '';
  private editingNoteOriginalText = '';
  private noteComposer?: ElementRef<HTMLTextAreaElement>;

  private readonly enterClass = 'organize__enter';

  @ViewChild('itemEditor', { read: ElementRef })
  set itemEditor(input: ElementRef<HTMLInputElement> | undefined) {
    if (input) {
      input.nativeElement.focus();
      input.nativeElement.select();
    }
  }

  @ViewChild('noteComposer', { read: ElementRef })
  set noteComposerRef(ref: ElementRef<HTMLTextAreaElement> | undefined) {
    this.noteComposer = ref;
  }

  constructor() {
    // If the selected list is deleted locally or by the other workspace member,
    // fall back to the shopping list (or the first available one).
    effect(() => {
      const lists = this.lists;
      const selectedListId = this.selectedListId();
      if (lists.length === 0) return;
      if (selectedListId && lists.some((list) => list.id === selectedListId)) return;

      const fallback = lists.find((list) => list.isDefault) ?? lists[0];
      this.selectedListId.set(fallback.id);
      sessionStorage.setItem('haven-selected-list', fallback.id);
    });
  }

  @HostListener('ionViewWillEnter')
  onViewWillEnter(): void {
    this.replayEnterAnimation();
  }

  private replayEnterAnimation(): void {
    const target = document.querySelector<HTMLElement>(`.${this.enterClass}`);
    if (!target) {
      requestAnimationFrame(() => this.replayEnterAnimation());
      return;
    }
    target.classList.remove(this.enterClass);
    void target.offsetWidth;
    target.classList.add(this.enterClass);
  }

  async ngOnInit(): Promise<void> {
    await this.listsService.load();
    const rememberedList = sessionStorage.getItem('haven-selected-list');
    const shopping = this.listsService.getActiveLists().find((list) => list.key === 'shopping');
    this.selectedListId.set(
      rememberedList ?? shopping?.id ?? this.listsService.getActiveLists()[0]?.id ?? null,
    );

    this.routeParamsSubscription = this.route.queryParamMap.subscribe((params) => {
      const listParam = params.get('list');
      const requestedList =
        listParam === 'shopping'
          ? shopping
          : this.listsService.getActiveLists().find((list) => list.id === listParam);

      if (requestedList) this.selectList(requestedList.id);

      if (params.get('tab') === 'tasks') {
        this.setActiveTab('tasks');
      } else if (params.get('tab') === 'notes') {
        this.setActiveTab('notes');
      } else if (listParam === 'shopping') {
        this.setActiveTab('lists');
      }
    });
  }

  ngOnDestroy(): void {
    this.routeParamsSubscription?.unsubscribe();
    this.listsService.destroy();
    this.tasksService.destroy();
    this.notesService.destroy();
  }

  get taskLoading(): boolean {
    return this.tasksService.loading();
  }

  get taskSyncing(): boolean {
    return this.tasksService.syncing();
  }

  get taskOffline(): boolean {
    return this.tasksService.offline();
  }

  get taskError(): string | null {
    return this.tasksService.error();
  }

  get taskMembers() {
    return this.tasksService.members();
  }

  get pendingOccurrences(): TaskOccurrence[] {
    return this.filteredOccurrences('pending').sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
  }

  get completedOccurrences(): TaskOccurrence[] {
    return this.filteredOccurrences('completed').sort((a, b) =>
      (b.completedAt ?? b.updatedAt).localeCompare(a.completedAt ?? a.updatedAt),
    );
  }

  get recurringTasks(): Array<{ task: WorkspaceTask; recurrence: TaskRecurrence; occurrence: TaskOccurrence | null }> {
    const activeTaskIds = new Set(this.tasksService.tasks().map((task) => task.id));
    return this.tasksService
      .recurrences()
      .filter((recurrence) => activeTaskIds.has(recurrence.taskId))
      .map((recurrence) => ({
        task: this.tasksService.tasks().find((task) => task.id === recurrence.taskId)!,
        recurrence,
        occurrence:
          this.tasksService
            .occurrences()
            .filter((occurrence) => occurrence.taskId === recurrence.taskId && occurrence.status === 'pending')
            .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt))[0] ?? null,
      }))
      .filter((entry) => this.matchesAssignee(entry.task.assignedTo))
      .sort((a, b) => (a.recurrence.nextOccurrence ?? '').localeCompare(b.recurrence.nextOccurrence ?? ''));
  }

  getMemberName(userId: string | null): string {
    if (!userId) return 'Sin asignar';
    return this.taskMembers.find((member) => member.id === userId)?.displayName ?? 'Miembro';
  }

  getTaskAssigneeTagStyle(userId: string | null): { backgroundColor: string; textColor: string } {
    const member = this.taskMembers.find((entry) => entry.id === userId);
    if (!member) {
      return { backgroundColor: '#E5E7EB', textColor: '#374151' };
    }

    const ownerStyles = getOwnerStyles(member.displayName);
    return { backgroundColor: ownerStyles.badgeBg, textColor: ownerStyles.badgeText };
  }

  getAssigneeChipStyle(filter: string): { backgroundColor: string; borderColor: string; color: string } {
    if (this.taskAssigneeFilter() !== filter) {
      return {
        backgroundColor: 'var(--haven-nav-background)',
        borderColor: 'var(--haven-card-border)',
        color: 'var(--haven-icon-unselected)',
      };
    }

    if (filter === 'all') {
      return {
        backgroundColor: 'var(--haven-event-badge-green-bg)',
        borderColor: 'var(--haven-event-line-green)',
        color: 'var(--haven-event-badge-green-text)',
      };
    }

    const member = this.taskMembers.find((entry) => entry.id === filter);
    const displayName = member?.displayName.trim().toLocaleLowerCase('es-ES');
    if (member && (displayName === 'gabi' || displayName === 'aldara')) {
      const ownerStyles = getOwnerStyles(member.displayName);
      return {
        backgroundColor: ownerStyles.badgeBg,
        borderColor: ownerStyles.line,
        color: ownerStyles.badgeText,
      };
    }

    return {
      backgroundColor: 'var(--haven-event-badge-green-bg)',
      borderColor: 'var(--haven-event-line-green)',
      color: 'var(--haven-event-badge-green-text)',
    };
  }

  formatTaskDate(value: string | null): string {
    if (!value) return 'Sin próxima fecha';
    const date = new Date(value);
    return new Intl.DateTimeFormat('es', { weekday: 'short', day: 'numeric', month: 'short' }).format(date);
  }

  openTaskModal(event?: Event): void {
    this.taskModalOpener = event?.currentTarget as HTMLElement | null;
    this.taskTitle.set('');
    this.taskAssignedTo.set(this.tasksService.getCurrentUserId());
    this.taskWeekly.set(false);
    this.taskModalOpen.set(true);
  }

  closeTaskModal(): void {
    this.taskModalOpen.set(false);
    queueMicrotask(() => this.taskModalOpener?.focus());
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.taskModalOpen()) this.closeTaskModal();
    if (this.noteDeleteConfirmation()) this.cancelDeleteNote();
  }

  setTaskSection(section: string): void {
    if (section === 'pending' || section === 'completed' || section === 'recurring') {
      this.taskSection.set(section);
    }
  }

  async saveTask(): Promise<void> {
    const success = await this.tasksService.createTask({
      title: this.taskTitle(),
      assignedTo: this.taskAssignedTo(),
      isWeeklyRecurrent: this.taskWeekly(),
    });
    if (success) this.closeTaskModal();
  }

  async toggleTaskOccurrence(occurrence: TaskOccurrence): Promise<void> {
    if (occurrence.status === 'completed') {
      await this.tasksService.uncompleteOccurrence(occurrence.id);
    } else {
      await this.tasksService.completeOccurrence(occurrence.id);
    }
  }

  requestClearTaskCompleted(): void {
    this.taskClearConfirmation.set(true);
  }

  cancelClearTaskCompleted(): void {
    this.taskClearConfirmation.set(false);
  }

  async clearTaskCompleted(): Promise<void> {
    const success = await this.tasksService.clearCompleted();
    if (success) this.taskClearConfirmation.set(false);
  }

  private filteredOccurrences(status: 'pending' | 'completed'): TaskOccurrence[] {
    return this.tasksService
      .occurrences()
      .filter(
        (occurrence) =>
          occurrence.status === status &&
          occurrence.task?.isActive !== false &&
          this.matchesAssignee(occurrence.task?.assignedTo ?? null),
      );
  }

  private matchesAssignee(assignedTo: string | null): boolean {
    const filter = this.taskAssigneeFilter();
    return filter === 'all' || assignedTo === filter;
  }

  get notes(): WorkspaceNote[] {
    return this.notesService.notes();
  }

  get noteLoading(): boolean {
    return this.notesService.loading();
  }

  get noteSyncing(): boolean {
    return this.notesService.syncing();
  }

  get noteOffline(): boolean {
    return this.notesService.offline();
  }

  get noteError(): string | null {
    return this.notesService.error();
  }

  getNoteAuthorName(userId: string | null): string {
    return this.notesService.getAuthorName(userId);
  }

  isNoteAuthor(note: WorkspaceNote): boolean {
    return note.createdBy === this.notesService.getCurrentUserId();
  }

  getNoteCardModifier(note: WorkspaceNote): 'aldara' | 'gabi' {
    return this.getNoteAuthorName(note.createdBy).trim().toLocaleLowerCase('es-ES') === 'aldara'
      ? 'aldara'
      : 'gabi';
  }

  formatNoteDate(value: string): string {
    const date = new Date(value);
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const startOfNote = new Date(date);
    startOfNote.setHours(0, 0, 0, 0);
    const days = Math.round((startOfToday.getTime() - startOfNote.getTime()) / 86_400_000);
    if (days === 0) return 'Hoy';
    if (days === 1) return 'Ayer';
    return new Intl.DateTimeFormat('es', { day: 'numeric', month: 'short' }).format(date);
  }

  async addNote(): Promise<void> {
    if (!this.noteText.trim()) return;
    const success = await this.notesService.createNote(this.noteText);
    if (success) {
      this.noteText = '';
      this.noteComposer?.nativeElement.focus();
    }
  }

  startEditingNote(note: WorkspaceNote): void {
    if (!this.isNoteAuthor(note) || this.noteDeleteConfirmation() || this.editingNoteId()) return;
    this.editingNoteId.set(note.id);
    this.editingNoteText = note.content;
    this.editingNoteOriginalText = note.content;
  }

  async saveNoteEdit(): Promise<void> {
    const noteId = this.editingNoteId();
    if (!noteId) return;
    const cleaned = this.editingNoteText.trim();
    const changed = cleaned !== this.editingNoteOriginalText.trim();
    this.cancelNoteEdit();
    if (cleaned && changed) await this.notesService.updateNote(noteId, cleaned);
  }

  cancelNoteEdit(): void {
    this.editingNoteId.set(null);
    this.editingNoteText = '';
    this.editingNoteOriginalText = '';
  }

  requestDeleteNote(note: WorkspaceNote): void {
    if (!this.isNoteAuthor(note)) return;
    this.cancelNoteEdit();
    this.noteDeleteConfirmation.set(note.id);
  }

  cancelDeleteNote(): void {
    this.noteDeleteConfirmation.set(null);
  }

  async deleteNote(noteId: string): Promise<void> {
    const success = await this.notesService.deleteNote(noteId);
    if (success) this.noteDeleteConfirmation.set(null);
  }

  get lists(): WorkspaceList[] {
    return this.listsService.getActiveLists();
  }

  get selectedList(): WorkspaceList | null {
    return this.lists.find((list) => list.id === this.selectedListId()) ?? null;
  }

  get items(): WorkspaceListItem[] {
    return this.selectedListId() ? this.listsService.getActiveItems(this.selectedListId()!) : [];
  }

  get completedCount(): number {
    return this.items.filter((item) => item.completed).length;
  }

  selectList(listId: string): void {
    this.selectedListId.set(listId);
    sessionStorage.setItem('haven-selected-list', listId);
  }

  async addList(): Promise<void> {
    await this.listsService.createList(this.newListNameText);
    this.newListNameText = '';
  }

  async renameList(list: WorkspaceList): Promise<void> {
    if (list.isDefault) return;
    const name = window.prompt('Nuevo nombre de la lista', list.name)?.trim();
    if (name) await this.listsService.renameList(list.id, name);
  }

  async removeList(list: WorkspaceList): Promise<void> {
    if (list.isDefault) return;
    if (!window.confirm(`¿Eliminar "${list.name}" y sus elementos?`)) return;
    await this.listsService.deleteList(list.id);
    if (this.selectedListId() === list.id) {
      this.selectList(this.lists[0]?.id ?? '');
    }
  }

  async addItem(): Promise<void> {
    if (!this.selectedListId()) return;
    await this.listsService.createItem(this.selectedListId()!, this.newItemNameText);
    this.newItemNameText = '';
  }

  startEditingItem(item: WorkspaceListItem): void {
    this.editingItemId.set(item.id);
    this.editingItemName = item.name;
    this.editingItemOriginalName = item.name;
  }

  async saveItemEdit(): Promise<void> {
    const itemId = this.editingItemId();
    if (!itemId) return;
    const name = this.editingItemName.trim();
    const changed = name !== this.editingItemOriginalName.trim();
    this.cancelItemEdit();
    if (name && changed) await this.listsService.renameItem(itemId, name);
  }

  cancelItemEdit(): void {
    this.editingItemId.set(null);
    this.editingItemName = '';
    this.editingItemOriginalName = '';
  }

  async toggleItem(item: WorkspaceListItem): Promise<void> {
    await this.listsService.toggleItem(item.id);
  }

  async removeItem(item: WorkspaceListItem): Promise<void> {
    await this.listsService.deleteItem(item.id);
  }

  requestClearCompleted(): void {
    if (localStorage.getItem('haven-hide-clear-confirmation') === 'true') {
      void this.clearCompleted();
      return;
    }
    this.clearConfirmation.set(true);
  }

  async clearCompleted(): Promise<void> {
    if (!this.selectedListId()) return;
    if (this.hideClearConfirmationValue) {
      localStorage.setItem('haven-hide-clear-confirmation', 'true');
    }
    await this.listsService.clearCompleted(this.selectedListId()!);
    this.clearConfirmation.set(false);
  }

  cancelClearCompleted(): void {
    this.clearConfirmation.set(false);
  }

  async onListDrop(event: CdkDragDrop<WorkspaceList[]>): Promise<void> {
    if (event.previousIndex === event.currentIndex) return;

    const orderedLists = [...this.lists];
    moveItemInArray(orderedLists, event.previousIndex, event.currentIndex);
    await this.listsService.reorderLists(orderedLists.map((list) => list.id));
  }

  async onItemDrop(event: CdkDragDrop<WorkspaceListItem[]>): Promise<void> {
    const listId = this.selectedListId();
    if (!listId || event.previousIndex === event.currentIndex) return;

    const orderedItems = [...this.items];
    moveItemInArray(orderedItems, event.previousIndex, event.currentIndex);
    await this.listsService.reorderItems(
      listId,
      orderedItems.map((item) => item.id),
    );
  }

  setActiveTab(tab: string): void {
    if (tab !== 'tasks' && tab !== 'lists' && tab !== 'notes') return;
    this.activeTab.set(tab);
    if (tab === 'tasks' && this.tasksService.tasks().length === 0 && this.tasksService.occurrences().length === 0) {
      void this.tasksService.load();
    }
    if (tab === 'notes' && !this.notesService.loaded()) {
      void this.notesService.load();
    }
  }
}
