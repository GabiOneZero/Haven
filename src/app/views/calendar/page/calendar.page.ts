import { CommonModule } from '@angular/common';
import { Component, DestroyRef, HostListener, inject, signal, type OnInit } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { Browser } from '@capacitor/browser';
import { Capacitor } from '@capacitor/core';
import { IonContent, IonRefresher, IonRefresherContent } from '@ionic/angular';

import { EventCardComponent } from '../../../shared/components/event-card/event-card.component';
import type { SegmentedTabOption } from '../../../shared/components/segmented-tabs/segmented-tabs.component';
import { SegmentedTabsComponent } from '../../../shared/components/segmented-tabs/segmented-tabs.component';
import {
  getEventTagLabel,
  getEventTagStyles,
  type EventTagStyles,
} from '../../../shared/components/tag/event-tag.utils';
import { HeaderComponent } from '../../../shared/header/header.component';
import {
  CalendarService,
  type CalendarEvent,
  type GoogleCalendarOAuthResult,
} from '../../../shared/services/calendar.service';
import { MoodService } from '../../../shared/services/mood.service';

export type CalendarView = 'calendar' | 'events';

interface CalendarDay {
  date: Date;
  inCurrentMonth: boolean;
  isToday: boolean;
  isSelected: boolean;
  eventColors: string[];
}

@Component({
  selector: 'app-calendar',
  standalone: true,
  imports: [
    CommonModule,
    IonContent,
    IonRefresher,
    IonRefresherContent,
    HeaderComponent,
    EventCardComponent,
    SegmentedTabsComponent,
  ],
  templateUrl: './calendar.page.html',
  styleUrls: ['./calendar.page.scss'],
})
export class CalendarPage implements OnInit {
  private readonly calendarService = inject(CalendarService);
  private readonly moodService = inject(MoodService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  readonly activeView = signal<CalendarView>('calendar');
  readonly loading = signal(false);
  readonly connectionError = signal<string | null>(null);
  readonly connectionStatus = signal<'connected' | 'disconnected' | 'incomplete'>('disconnected');
  readonly currentUserName = signal('');
  readonly month = signal(this.startOfMonth(new Date()));
  readonly selectedDate = signal(this.startOfDay(new Date()));
  readonly events = signal<CalendarEvent[]>([]);
  readonly pendingDeleteEvent = signal<CalendarEvent | null>(null);
  readonly deletingEvent = signal(false);
  readonly deleteError = signal<string | null>(null);

  readonly viewTabs: readonly SegmentedTabOption[] = [
    { id: 'calendar', label: 'Calendar' },
    { id: 'events', label: 'Eventos' },
  ];
  readonly weekDays = ['L', 'M', 'X', 'J', 'V', 'S', 'D'];

  private refreshPromise: Promise<void> | null = null;
  private pendingRefresh: Promise<void> | null = null;
  private hasEnteredView = false;
  private readonly enterClass = 'calendar__enter';

  @HostListener('ionViewWillEnter')
  onViewWillEnter(): void {
    this.replayEnterAnimation();
    if (this.hasEnteredView) {
      void this.refresh(true);
    }
    this.hasEnteredView = true;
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

  ngOnInit(): void {
    void this.loadCurrentUserName();
    this.route.queryParamMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((params) => {
      const view = params.get('view');
      if (view === 'calendar' || view === 'events') {
        this.activeView.set(view);
      }

      const focusDate = this.parseFocusDate(params.get('focusDate'));
      if (focusDate) {
        this.activeView.set('calendar');
        this.month.set(this.startOfMonth(focusDate));
        this.selectedDate.set(this.startOfDay(focusDate));
        void this.refresh(true);
        void this.router
          .navigate([], {
            relativeTo: this.route,
            queryParams: { focusDate: null },
            queryParamsHandling: 'merge',
            replaceUrl: true,
          })
          .catch(() => undefined);
      }

      const result = params.get('googleCalendarOAuth');
      if (this.isOAuthReturnResult(result)) {
        void this.handleOAuthReturn(result).catch((error: unknown) => {
          this.connectionError.set(
            error instanceof Error ? error.message : 'No se pudo completar la conexión con Google Calendar.',
          );
          console.error('No se pudo procesar el retorno OAuth de Google Calendar.', error);
        });
      }
    });

    if (!this.isOAuthReturnResult(this.route.snapshot.queryParamMap.get('googleCalendarOAuth'))) {
      void this.refresh(false);
    }
  }

  get monthLabel(): string {
    return this.month().toLocaleDateString('es-ES', { month: 'long', year: 'numeric' });
  }

  get selectedDateLabel(): string {
    return this.selectedDate().toLocaleDateString('es-ES', { day: 'numeric', month: 'long' });
  }

  get connectionButtonLabel(): string {
    if (this.loading()) {
      return 'Actualizando';
    }
    if (this.connectionStatus() === 'connected') {
      return 'Sincronizado';
    }
    return this.connectionStatus() === 'incomplete' ? 'Reautorizar' : 'No conectado';
  }

  get selectedEvents(): CalendarEvent[] {
    const dateKey = this.toDateKey(this.selectedDate());
    return this.events()
      .filter((event) => this.toDateKey(event.start) === dateKey)
      .sort(
        (first, second) =>
          Number(second.allDay) - Number(first.allDay) || first.start.getTime() - second.start.getTime(),
      );
  }

  get upcomingEvents(): CalendarEvent[] {
    const now = new Date();
    const today = this.startOfDay(now);
    return this.events()
      .filter((event) => (event.allDay ? event.start >= today : event.start >= now))
      .sort((first, second) => first.start.getTime() - second.start.getTime());
  }

  get calendarDays(): CalendarDay[] {
    const month = this.month();
    const gridStart = this.startOfCalendarGrid(month);
    const days: CalendarDay[] = [];

    for (let index = 0; index < 42; index++) {
      const date = new Date(gridStart);
      date.setDate(gridStart.getDate() + index);
      const dateKey = this.toDateKey(date);
      const dayEvents = this.events()
        .filter((event) => this.toDateKey(event.start) === dateKey)
        .sort((first, second) => first.start.getTime() - second.start.getTime());
      const eventColors = dayEvents.slice(0, 5).map((event) => getEventTagStyles(event, this.currentUserName()).line);

      days.push({
        date,
        inCurrentMonth: date.getMonth() === month.getMonth(),
        isToday: dateKey === this.toDateKey(new Date()),
        isSelected: dateKey === this.toDateKey(this.selectedDate()),
        eventColors,
      });
    }

    return days;
  }

  setView(view: string): void {
    if (view === 'calendar' || view === 'events') {
      this.activeView.set(view);
    }
  }

  selectDay(day: CalendarDay): void {
    this.selectedDate.set(this.startOfDay(day.date));
  }

  previousMonth(): void {
    this.moveMonth(-1);
  }

  nextMonth(): void {
    this.moveMonth(1);
  }

  refresh(force = false): Promise<void> {
    if (this.refreshPromise) {
      if (!force) {
        return this.refreshPromise;
      }

      this.pendingRefresh ??= this.refreshPromise.then(() => {
        this.pendingRefresh = null;
        return this.refresh(true);
      });
      return this.pendingRefresh;
    }

    if (force) {
      this.calendarService.invalidateCache();
    }

    this.loading.set(true);
    this.connectionError.set(null);

    this.refreshPromise = this.loadCalendarData().finally(() => {
      this.loading.set(false);
      this.refreshPromise = null;
    });
    return this.refreshPromise;
  }

  async handleRefresh(refresher: Pick<HTMLIonRefresherElement, 'complete'>): Promise<void> {
    try {
      await this.refresh(true);
    } finally {
      await refresher.complete();
    }
  }

  private async loadCalendarData(): Promise<void> {
    try {
      const status = await this.calendarService.getConnectionStatus();
      this.connectionStatus.set(status.kind);
      if (status.kind === 'connected') {
        const start = this.startOfCalendarGrid(this.month());
        const result = await this.calendarService.getEvents(start, undefined, 250);
        this.events.set(result.events);
      } else {
        this.events.set(status.events);
      }
    } catch (error) {
      this.connectionStatus.set('disconnected');
      this.connectionError.set(error instanceof Error ? error.message : 'No se pudo actualizar Google Calendar.');
    }
  }

  async connectGoogle(): Promise<void> {
    if (this.connectionStatus() === 'connected') {
      await this.refresh(true);
      return;
    }

    try {
      const platform = Capacitor.getPlatform() === 'android' ? 'android' : 'web';
      const authorizationUrl = await this.calendarService.startGoogleConnection(platform);
      if (platform === 'android') {
        await Browser.open({ url: authorizationUrl });
        return;
      }
      window.location.assign(authorizationUrl);
    } catch (error) {
      this.connectionError.set(error instanceof Error ? error.message : 'No se pudo iniciar la conexión con Google.');
    }
  }

  private async handleOAuthReturn(result: GoogleCalendarOAuthResult): Promise<void> {
    await this.refresh(true);
    if (result === 'cancelled') {
      this.connectionError.set('Se canceló la conexión con Google Calendar.');
    } else if (result === 'error') {
      this.connectionError.set('No se pudo completar la conexión con Google Calendar. Inténtalo de nuevo.');
    }

    await this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { googleCalendarOAuth: null },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }

  private isOAuthReturnResult(value: string | null): value is GoogleCalendarOAuthResult {
    return value === 'connected' || value === 'cancelled' || value === 'error';
  }

  formatEventTime(event: CalendarEvent): string {
    if (event.allDay) {
      return 'Todo el día';
    }
    return event.start.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', hour12: false });
  }

  formatEventDate(event: CalendarEvent): string {
    return event.start.toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'short' });
  }

  getEventTagLabel(event: CalendarEvent): string {
    return getEventTagLabel(event, this.currentUserName());
  }

  getEventTagStyles(event: CalendarEvent): EventTagStyles {
    return getEventTagStyles(event, this.currentUserName());
  }

  getSelectedEventMetaLines(event: CalendarEvent): string[] {
    return this.buildEventMetaLines(event, this.formatEventTime(event));
  }

  getUpcomingEventMetaLines(event: CalendarEvent): string[] {
    return this.buildEventMetaLines(event, `${this.formatEventDate(event)} · ${this.formatEventTime(event)}`);
  }

  editEvent(event: CalendarEvent): void {
    void this.router.navigateByUrl('/tabs/event-form', { state: { event } });
  }

  requestDeleteEvent(event: CalendarEvent): void {
    this.pendingDeleteEvent.set(event);
    this.deleteError.set(null);
  }

  cancelDeleteEvent(): void {
    if (!this.deletingEvent()) {
      this.pendingDeleteEvent.set(null);
      this.deleteError.set(null);
    }
  }

  async confirmDeleteEvent(): Promise<void> {
    const event = this.pendingDeleteEvent();
    if (!event || this.deletingEvent()) {
      return;
    }

    this.deletingEvent.set(true);
    this.deleteError.set(null);
    try {
      await this.calendarService.deleteEvent(event);
      this.pendingDeleteEvent.set(null);
      await this.refresh(true);
    } catch (error) {
      this.deleteError.set(error instanceof Error ? error.message : 'No se pudo eliminar el evento.');
    } finally {
      this.deletingEvent.set(false);
    }
  }

  private buildEventMetaLines(event: CalendarEvent, when: string): string[] {
    const owner = event.source === 'personal' ? 'Personal' : 'Compartido';
    const lines = [`${when} · ${owner}`];

    if (event.location) {
      lines.push(event.location);
    }

    return lines;
  }

  private async loadCurrentUserName(): Promise<void> {
    try {
      const [currentUserMood] = await this.moodService.getCurrentWorkspaceMoods();
      this.currentUserName.set(currentUserMood.displayName.trim());
    } catch (error) {
      console.error('Error fetching workspace member name for calendar tags:', error);
    }
  }

  private moveMonth(offset: number): void {
    const current = this.month();
    const next = new Date(current.getFullYear(), current.getMonth() + offset, 1);
    this.month.set(next);

    const selected = this.selectedDate();
    const movedSelection = new Date(next.getFullYear(), next.getMonth(), Math.min(selected.getDate(), 28));
    this.selectedDate.set(this.startOfDay(movedSelection));
    void this.refresh(true);
  }

  private startOfMonth(date: Date): Date {
    return new Date(date.getFullYear(), date.getMonth(), 1);
  }

  private startOfDay(date: Date): Date {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate());
  }

  private startOfCalendarGrid(month: Date): Date {
    const first = new Date(month.getFullYear(), month.getMonth(), 1);
    const mondayOffset = (first.getDay() + 6) % 7;
    const gridStart = new Date(first);
    gridStart.setDate(first.getDate() - mondayOffset);
    return gridStart;
  }

  private parseFocusDate(value: string | null): Date | null {
    if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return null;
    }
    const [year, month, day] = value.split('-').map(Number);
    const date = new Date(year, month - 1, day);
    return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date : null;
  }

  private toDateKey(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }
}
