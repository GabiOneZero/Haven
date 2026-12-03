import { TestBed } from '@angular/core/testing';
import type { Session } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CalendarError, CalendarService, type CreateCalendarEventInput } from './calendar.service';
import { SupabaseService } from './supabase.service';

const CREATE_EVENT_URL = 'https://idwvzaculamfmywkbbou.supabase.co/functions/v1/google-calendar-oauth/create-event';
const UPDATE_EVENT_URL = 'https://idwvzaculamfmywkbbou.supabase.co/functions/v1/google-calendar-oauth/update-event';
const DELETE_EVENT_URL = 'https://idwvzaculamfmywkbbou.supabase.co/functions/v1/google-calendar-oauth/delete-event';
const PUBLISHABLE_KEY = 'sb_publishable__wT0kabupLV4Dg4KvMhOcw_leS3TDkZ';

function createSession(): Session {
  return {
    access_token: 'test-access-token',
    expires_at: 1,
    expires_in: 3600,
    refresh_token: 'test-refresh-token',
    token_type: 'bearer',
    user: {},
  } as Session;
}

function createResponse(body: unknown, status: number): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: vi.fn().mockResolvedValue(body),
  } as unknown as Response;
}

function validInput(): CreateCalendarEventInput {
  return {
    calendar: 'personal',
    title: 'Cine',
    date: '2026-11-27',
    allDay: false,
    startTime: '10:00',
  };
}

function sentBody(callIndex: number, fetchMock: ReturnType<typeof vi.fn>): Record<string, unknown> {
  const [, init] = fetchMock.mock.calls[callIndex] as [string, RequestInit | undefined];
  return JSON.parse(init?.body as string);
}

describe('CalendarService', () => {
  let service: CalendarService;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
      timeZone: 'Europe/Madrid',
    } as Intl.ResolvedDateTimeFormatOptions);

    TestBed.configureTestingModule({
      providers: [
        CalendarService,
        {
          provide: SupabaseService,
          useValue: {
            client: {
              auth: {
                getSession: vi.fn().mockResolvedValue({ data: { session: createSession() }, error: null }),
              },
            },
          },
        },
      ],
    });
    service = TestBed.inject(CalendarService);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('POSTs a timed event with the expected body and auth headers and maps the created event', async () => {
    fetchMock.mockResolvedValueOnce(
      createResponse(
        {
          event: {
            id: 'google-event-1',
            calendarId: 'primary',
            eventId: 'google-event-1',
            title: 'Cine',
            source: 'personal',
            start: '2026-11-27T10:00',
            end: '2026-11-27T11:00',
            allDay: false,
            location: 'Cine Lumen',
            etag: '"etag-1"',
          },
        },
        201,
      ),
    );

    const event = await service.createEvent({
      calendar: 'personal',
      title: 'Cine',
      date: '2026-11-27',
      allDay: false,
      startTime: '10:00',
      location: 'Cine Lumen',
      category: 'juntos',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit | undefined];
    expect(url).toBe(CREATE_EVENT_URL);
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(
      JSON.stringify({
        calendar: 'personal',
        title: 'Cine',
        date: '2026-11-27',
        allDay: false,
        startTime: '10:00',
        endTime: '11:00',
        location: 'Cine Lumen',
        category: 'juntos',
        timeZone: 'Europe/Madrid',
      }),
    );
    expect(init?.headers).toEqual({
      apikey: PUBLISHABLE_KEY,
      Authorization: 'Bearer test-access-token',
      'Content-Type': 'application/json',
    });

    expect(event.eventId).toBe('google-event-1');
    expect(event.calendarId).toBe('primary');
    expect(event.source).toBe('personal');
    expect(event.start.getTime()).toBe(new Date('2026-11-27T10:00').getTime());
    expect(event.end.getTime()).toBe(new Date('2026-11-27T11:00').getTime());
  });

  it('defaults the end time to start plus one hour when it is missing', async () => {
    fetchMock.mockResolvedValueOnce(
      createResponse(
        {
          event: {
            id: 'e',
            calendarId: 'primary',
            eventId: 'e',
            title: 't',
            source: 'personal',
            start: '2026-11-27T09:15',
            end: '2026-11-27T10:15',
            allDay: false,
          },
        },
        201,
      ),
    );

    await service.createEvent({
      calendar: 'personal',
      title: 't',
      date: '2026-11-27',
      allDay: false,
      startTime: '09:15',
    });

    const body = sentBody(0, fetchMock);
    expect(body['startTime']).toBe('09:15');
    expect(body['endTime']).toBe('10:15');
  });

  it('rejects a default end time that would cross midnight before calling fetch', async () => {
    const rejection = await service
      .createEvent({
        calendar: 'personal',
        title: 't',
        date: '2026-11-27',
        allDay: false,
        startTime: '23:30',
      })
      .catch((error: unknown) => error);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(rejection).toBeInstanceOf(CalendarError);
    expect((rejection as CalendarError).code).toBe('invalid_input');
    expect((rejection as CalendarError).message).toContain('medianoche');
  });

  it('rejects a malformed explicit end time before calling fetch', async () => {
    const rejection = await service
      .createEvent({
        calendar: 'personal',
        title: 't',
        date: '2026-11-27',
        allDay: false,
        startTime: '10:00',
        endTime: '12:xx',
      })
      .catch((error: unknown) => error);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(rejection).toBeInstanceOf(CalendarError);
    expect((rejection as CalendarError).code).toBe('invalid_input');
  });

  it('rejects an end time that is not after the start time before calling fetch', async () => {
    const rejection = await service
      .createEvent({
        calendar: 'personal',
        title: 't',
        date: '2026-11-27',
        allDay: false,
        startTime: '10:00',
        endTime: '09:00',
      })
      .catch((error: unknown) => error);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(rejection).toBeInstanceOf(CalendarError);
    expect((rejection as CalendarError).code).toBe('invalid_input');
  });

  it('sends no times for all-day events and maps civil dates to local midnight', async () => {
    fetchMock.mockResolvedValueOnce(
      createResponse(
        {
          event: {
            id: 'e2',
            calendarId: 'primary',
            eventId: 'e2',
            title: 't',
            source: 'personal',
            start: '2026-11-27',
            end: '2026-11-28',
            allDay: true,
          },
        },
        201,
      ),
    );

    const event = await service.createEvent({
      calendar: 'personal',
      title: 't',
      date: '2026-11-27',
      allDay: true,
    });

    const body = sentBody(0, fetchMock);
    expect(body['startTime']).toBeUndefined();
    expect(body['endTime']).toBeUndefined();
    expect(event.allDay).toBe(true);
    expect(event.start.getTime()).toBe(new Date(2026, 10, 27).getTime());
    expect(event.end.getTime()).toBe(new Date(2026, 10, 28).getTime());
  });

  it('rejects a timed event without a start time before calling fetch', async () => {
    const rejection = await service
      .createEvent({ calendar: 'personal', title: 't', date: '2026-11-27', allDay: false })
      .catch((error: unknown) => error);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(rejection).toBeInstanceOf(CalendarError);
    expect((rejection as CalendarError).code).toBe('invalid_input');
  });

  it('maps a 409 not_connected response to a CalendarError', async () => {
    fetchMock.mockResolvedValueOnce(
      createResponse({ code: 'not_connected', message: 'Google Calendar no está conectado.' }, 409),
    );

    const rejection = await service.createEvent(validInput()).catch((error: unknown) => error);

    expect(rejection).toBeInstanceOf(CalendarError);
    expect((rejection as CalendarError).code).toBe('not_connected');
    expect((rejection as CalendarError).message).toBe('Google Calendar no está conectado.');
  });

  it('maps a 503 shared_calendar_missing response to a CalendarError', async () => {
    fetchMock.mockResolvedValueOnce(
      createResponse({ code: 'shared_calendar_missing', message: 'Falta configurar el calendario compartido.' }, 503),
    );

    const rejection = await service.createEvent(validInput()).catch((error: unknown) => error);

    expect(rejection).toBeInstanceOf(CalendarError);
    expect((rejection as CalendarError).code).toBe('shared_calendar_missing');
    expect((rejection as CalendarError).message).toBe('Falta configurar el calendario compartido.');
  });

  it('maps a 403 shared_permission_denied response to a CalendarError', async () => {
    fetchMock.mockResolvedValueOnce(
      createResponse(
        {
          code: 'shared_permission_denied',
          message: 'Tu cuenta Google no tiene permisos de escritura en el calendario.',
        },
        403,
      ),
    );

    const rejection = await service.createEvent(validInput()).catch((error: unknown) => error);

    expect(rejection).toBeInstanceOf(CalendarError);
    expect((rejection as CalendarError).code).toBe('shared_permission_denied');
  });

  it('maps a 502 google_failure response to a CalendarError', async () => {
    fetchMock.mockResolvedValueOnce(
      createResponse(
        { code: 'google_failure', message: 'No se pudo procesar el evento en Google. Inténtalo de nuevo.' },
        502,
      ),
    );

    const rejection = await service.createEvent(validInput()).catch((error: unknown) => error);

    expect(rejection).toBeInstanceOf(CalendarError);
    expect((rejection as CalendarError).code).toBe('google_failure');
    expect((rejection as CalendarError).message).toBe('No se pudo procesar el evento en Google. Inténtalo de nuevo.');
  });

  it('falls back to an unknown code and a generic message when the response has no code', async () => {
    fetchMock.mockResolvedValueOnce(createResponse({ message: 'Servicio caído.' }, 500));

    const rejection = await service.createEvent(validInput()).catch((error: unknown) => error);

    expect(rejection).toBeInstanceOf(CalendarError);
    expect((rejection as CalendarError).code).toBe('unknown');
  });

  it('updates an event in its existing calendar and clears optional text fields', async () => {
    fetchMock.mockResolvedValueOnce(createResponse({ updated: true }, 200));

    await service.updateEvent(
      { eventId: 'google-event-2', source: 'shared' },
      {
        title: 'Cine',
        date: '2026-11-27',
        allDay: false,
        startTime: '10:00',
        endTime: '12:00',
      },
    );

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit | undefined];
    expect(url).toBe(UPDATE_EVENT_URL);
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({
      calendar: 'shared',
      title: 'Cine',
      date: '2026-11-27',
      allDay: false,
      startTime: '10:00',
      endTime: '12:00',
      timeZone: 'Europe/Madrid',
      eventId: 'google-event-2',
      location: '',
      description: '',
    });
  });

  it('deletes an event using its source calendar and reports service errors', async () => {
    fetchMock.mockResolvedValueOnce(createResponse({ deleted: true }, 200));

    await service.deleteEvent({ eventId: 'google-event-3', source: 'personal' });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit | undefined];
    expect(url).toBe(DELETE_EVENT_URL);
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({
      calendar: 'personal',
      eventId: 'google-event-3',
    });

    fetchMock.mockResolvedValueOnce(
      createResponse({ code: 'event_not_found', message: 'El evento ya no existe.' }, 404),
    );
    const rejection = await service
      .deleteEvent({ eventId: 'missing', source: 'personal' })
      .catch((error: unknown) => error);

    expect(rejection).toBeInstanceOf(CalendarError);
    expect((rejection as CalendarError).code).toBe('event_not_found');
    expect((rejection as CalendarError).message).toBe('El evento ya no existe.');
  });
});
