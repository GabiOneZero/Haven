import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CalendarError, CalendarService, type CalendarEvent } from '../../../../shared/services/calendar.service';

import { EventFormComponent } from './event-form.component';

const calendarServiceMock = {
  createEvent: vi.fn(),
  updateEvent: vi.fn(),
};

describe('EventFormComponent', () => {
  let component: EventFormComponent;
  let fixture: ComponentFixture<EventFormComponent>;
  let router: Router;

  beforeEach(async () => {
    calendarServiceMock.createEvent.mockReset();
    calendarServiceMock.updateEvent.mockReset();

    await TestBed.configureTestingModule({
      imports: [EventFormComponent],
      providers: [provideRouter([]), { provide: CalendarService, useValue: calendarServiceMock }],
    }).compileComponents();

    fixture = TestBed.createComponent(EventFormComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();

    router = TestBed.inject(Router);
  });

  function fillValidForm(): void {
    const form = component.form;
    form.controls.title.setValue('Cine');
    form.controls.date.setValue('2026-11-27');
    form.controls.startTime.setValue('10:00');
  }

  it('navigates back to the calendar', () => {
    const navigateByUrl = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);

    component.goBack();

    expect(navigateByUrl).toHaveBeenCalledWith('/tabs/calendar');
  });

  it('does not call the service when the form is invalid', () => {
    const navigateByUrl = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
    fillValidForm();
    component.form.controls.title.setValue('   ');

    component.onSubmit();

    expect(calendarServiceMock.createEvent).not.toHaveBeenCalled();
    expect(navigateByUrl).not.toHaveBeenCalled();
  });

  it('submits a valid event and returns to the calendar focused on its date', async () => {
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    calendarServiceMock.createEvent.mockResolvedValueOnce({} as CalendarEvent);
    fillValidForm();

    component.onSubmit();

    await vi.waitFor(() =>
      expect(navigate).toHaveBeenCalledWith(['/tabs/calendar'], {
        queryParams: { focusDate: '2026-11-27' },
      }),
    );
    expect(calendarServiceMock.createEvent).toHaveBeenCalledWith({
      calendar: 'personal',
      title: 'Cine',
      date: '2026-11-27',
      allDay: false,
      startTime: '10:00',
      endTime: undefined,
      location: undefined,
      description: undefined,
      category: undefined,
    });
    expect(component.error()).toBeNull();
    expect(component.submitting()).toBe(false);
  });

  it('prefills an existing event and submits changes through the update operation', async () => {
    const event: CalendarEvent = {
      id: 'event-1',
      calendarId: 'primary',
      eventId: 'event-1',
      title: 'Cine',
      source: 'personal',
      start: new Date(2026, 10, 27, 10),
      end: new Date(2026, 10, 27, 11),
      allDay: false,
      location: 'Cine Lumen',
      description: 'Sesión de tarde',
      eventLabel: { id: 'juntos', name: 'Juntos' },
    };
    window.history.replaceState({ event }, '', window.location.href);
    const editFixture = TestBed.createComponent(EventFormComponent);
    const editComponent = editFixture.componentInstance;
    editFixture.detectChanges();
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    calendarServiceMock.updateEvent.mockResolvedValueOnce(undefined);

    expect(editComponent.pageTitle).toBe('Editar evento');
    expect(editComponent.form.getRawValue()).toMatchObject({
      title: 'Cine',
      date: '2026-11-27',
      startTime: '10:00',
      endTime: '11:00',
      location: 'Cine Lumen',
      description: 'Sesión de tarde',
      category: 'juntos',
      calendar: 'personal',
    });

    editComponent.form.controls.title.setValue('Cine y cena');
    editComponent.onSubmit();

    await vi.waitFor(() =>
      expect(navigate).toHaveBeenCalledWith(['/tabs/calendar'], {
        queryParams: { focusDate: '2026-11-27' },
      }),
    );
    expect(calendarServiceMock.updateEvent).toHaveBeenCalledWith(
      event,
      expect.objectContaining({ title: 'Cine y cena', category: 'juntos' }),
    );
    expect(calendarServiceMock.createEvent).not.toHaveBeenCalled();

    editFixture.destroy();
    window.history.replaceState({}, '', window.location.href);
  });

  it('shows a CalendarError and preserves the form values', async () => {
    vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
    calendarServiceMock.createEvent.mockRejectedValueOnce(
      new CalendarError('not_connected', 'Google Calendar no está conectado.'),
    );
    fillValidForm();

    component.onSubmit();

    await vi.waitFor(() => expect(component.error()).not.toBeNull());
    expect(component.error()?.code).toBe('not_connected');
    expect(component.error()?.message).toBe('Google Calendar no está conectado.');
    expect(component.form.controls.title.value).toBe('Cine');
    expect(component.form.controls.startTime.value).toBe('10:00');
    expect(component.submitting()).toBe(false);
  });

  it('disables the time inputs when the event is all-day', () => {
    component.form.controls.allDay.setValue(true);
    fixture.detectChanges();

    expect(component.form.controls.startTime.disabled).toBe(true);
    expect(component.form.controls.endTime.disabled).toBe(true);

    component.form.controls.allDay.setValue(false);
    fixture.detectChanges();

    expect(component.form.controls.startTime.disabled).toBe(false);
    expect(component.form.controls.endTime.disabled).toBe(false);
  });
});
