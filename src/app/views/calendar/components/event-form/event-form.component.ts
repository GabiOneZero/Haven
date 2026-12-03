import { CommonModule } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import {
  FormBuilder,
  ReactiveFormsModule,
  Validators,
  type AbstractControl,
  type ValidationErrors,
} from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { IonContent } from '@ionic/angular';

import {
  CalendarError,
  CalendarService,
  type CreateCalendarEventInput,
  type CalendarEvent,
  type EventCategory,
} from '../../../../shared/services/calendar.service';

const CATEGORY_VALUES: readonly EventCategory[] = ['gabi', 'aldara', 'juntos'];

function isEventCategory(value: string): value is EventCategory {
  return (CATEGORY_VALUES as readonly string[]).includes(value);
}

function requiredAfterTrim(control: AbstractControl): ValidationErrors | null {
  const value = control.value;
  return typeof value === 'string' && value.trim() ? null : { required: true };
}

function timeToMinutes(value: string): number {
  const [hours, minutes] = value.split(':').map(Number);
  return (hours ?? 0) * 60 + (minutes ?? 0);
}

function timesOrderValidator(group: AbstractControl): ValidationErrors | null {
  if (group.get('allDay')?.value) {
    return null;
  }
  const start = group.get('startTime')?.value;
  const end = group.get('endTime')?.value;
  if (typeof start !== 'string' || typeof end !== 'string' || !start.trim() || !end.trim()) {
    return null;
  }
  return timeToMinutes(end) > timeToMinutes(start) ? null : { endAfterStart: true };
}

function isCalendarEvent(value: unknown): value is CalendarEvent {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const event = value as Partial<CalendarEvent>;
  return (
    typeof event.eventId === 'string' &&
    (event.source === 'personal' || event.source === 'shared') &&
    event.start instanceof Date &&
    event.end instanceof Date
  );
}

@Component({
  selector: 'app-event-form',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule, RouterLink, IonContent],
  templateUrl: './event-form.component.html',
  styleUrls: ['./event-form.component.scss'],
})
export class EventFormComponent {
  private readonly router = inject(Router);
  private readonly calendarService = inject(CalendarService);
  private readonly formBuilder = inject(FormBuilder);
  private readonly eventToEdit = this.readEventFromNavigationState();

  readonly submitting = signal(false);
  readonly error = signal<CalendarError | null>(null);
  private readonly submitted = signal(false);

  readonly form = this.formBuilder.group(
    {
      title: this.formBuilder.control('', [Validators.required, requiredAfterTrim]),
      date: this.formBuilder.control('', [Validators.required]),
      startTime: this.formBuilder.control('', [Validators.required, requiredAfterTrim]),
      endTime: this.formBuilder.control(''),
      allDay: this.formBuilder.control(false),
      calendar: this.formBuilder.control('personal'),
      location: this.formBuilder.control(''),
      description: this.formBuilder.control(''),
      category: this.formBuilder.control(''),
    },
    { validators: [timesOrderValidator] },
  );

  constructor() {
    this.form.controls.allDay.valueChanges.subscribe((value) => {
      const disabled = value === true;
      this.form.controls.startTime.disable({ emitEvent: false });
      this.form.controls.endTime.disable({ emitEvent: false });
      if (!disabled) {
        this.form.controls.startTime.enable({ emitEvent: false });
        this.form.controls.endTime.enable({ emitEvent: false });
      }
    });

    if (this.eventToEdit) {
      this.populateForm(this.eventToEdit);
    }
  }

  get isEditing(): boolean {
    return this.eventToEdit !== null;
  }

  get pageTitle(): string {
    return this.isEditing ? 'Editar evento' : 'Nuevo evento';
  }

  goBack(): void {
    void this.router.navigateByUrl('/tabs/calendar');
  }

  get canReconnect(): boolean {
    const code = this.error()?.code;
    return code === 'not_connected' || code === 'authorization_revoked' || code === 'scope_missing';
  }

  isAllDay(): boolean {
    return this.form.controls.allDay.value === true;
  }

  showTimesOrderError(): boolean {
    return this.submitted() && !this.isAllDay() && this.form.hasError('endAfterStart');
  }

  onSubmit(): void {
    if (this.submitting()) {
      return;
    }
    this.error.set(null);

    if (this.form.invalid) {
      this.submitted.set(true);
      this.form.markAllAsTouched();
      return;
    }

    const value = this.form.getRawValue();
    const title = value.title ?? '';
    const date = value.date ?? '';
    const startTime = value.startTime ?? '';
    const category = value.category ?? '';
    const details: Omit<CreateCalendarEventInput, 'calendar'> = {
      title: title.trim(),
      date,
      allDay: value.allDay === true,
      location: value.location?.trim() || undefined,
      description: value.description?.trim() || undefined,
      category: isEventCategory(category) ? category : undefined,
    };
    if (!details.allDay) {
      details.startTime = startTime.trim();
      details.endTime = value.endTime?.trim() || undefined;
    }

    const input: CreateCalendarEventInput = {
      calendar: this.eventToEdit?.source ?? (value.calendar === 'shared' ? 'shared' : 'personal'),
      ...details,
    };
    this.submitting.set(true);
    const saveRequest = this.eventToEdit
      ? this.calendarService.updateEvent(this.eventToEdit, details)
      : this.calendarService.createEvent(input);
    saveRequest
      .then(() => this.goToSavedEvent(details.date))
      .catch((error: unknown) => {
        this.error.set(
          error instanceof CalendarError
            ? error
            : new CalendarError('unknown', 'No se pudo guardar el evento. Inténtalo de nuevo.'),
        );
      })
      .finally(() => this.submitting.set(false));
  }

  private readEventFromNavigationState(): CalendarEvent | null {
    const navigationEvent = this.router.getCurrentNavigation()?.extras.state?.['event'];
    const historyState: unknown = typeof window === 'undefined' ? undefined : window.history.state;
    const historyStateEvent =
      historyState && typeof historyState === 'object' ? (historyState as Record<string, unknown>)['event'] : undefined;
    const event = navigationEvent ?? historyStateEvent;
    return isCalendarEvent(event) ? event : null;
  }

  private populateForm(event: CalendarEvent): void {
    this.form.patchValue({
      title: event.title,
      date: this.toDateInputValue(event.start),
      startTime: event.allDay ? '' : this.toTimeInputValue(event.start),
      endTime: event.allDay ? '' : this.toTimeInputValue(event.end),
      allDay: event.allDay,
      calendar: event.source,
      location: event.location ?? '',
      description: event.description ?? '',
      category: isEventCategory(event.eventLabel?.name?.trim().toLowerCase() ?? '')
        ? (event.eventLabel?.name?.trim().toLowerCase() ?? '')
        : '',
    });
    this.form.controls.calendar.disable({ emitEvent: false });
  }

  private toDateInputValue(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  private toTimeInputValue(date: Date): string {
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    return `${hours}:${minutes}`;
  }

  private goToSavedEvent(date: string): void {
    void this.router.navigate(['/tabs/calendar'], { queryParams: { focusDate: date } });
  }
}
