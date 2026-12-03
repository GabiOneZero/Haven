import { inject, Injectable } from '@angular/core';

import { environment } from '../../../environments/environment';

import { SupabaseService } from './supabase.service';

export type CalendarSource = 'personal' | 'shared';
export type GoogleCalendarOAuthResult = 'connected' | 'cancelled' | 'error';

export interface CalendarEventLabel {
  id: string;
  name?: string;
  backgroundColor?: string;
}

export interface CalendarEvent {
  id: string;
  calendarId: string;
  eventId: string;
  title: string;
  source: CalendarSource;
  start: Date;
  end: Date;
  allDay: boolean;
  eventLabelId?: string;
  eventLabel?: CalendarEventLabel;
  location?: string;
  description?: string;
  recurringEventId?: string;
  etag?: string;
}

export interface CalendarConnectionStatus {
  kind: 'connected' | 'disconnected' | 'incomplete';
  events: CalendarEvent[];
  message?: string;
}

export type EventCategory = 'gabi' | 'aldara' | 'juntos';

export interface CreateCalendarEventInput {
  calendar: CalendarSource;
  title: string;
  date: string;
  allDay: boolean;
  startTime?: string;
  endTime?: string;
  location?: string;
  description?: string;
  category?: EventCategory;
}

export type CalendarErrorCode =
  | 'not_connected'
  | 'authorization_revoked'
  | 'scope_missing'
  | 'shared_calendar_missing'
  | 'shared_permission_denied'
  | 'invalid_input'
  | 'event_not_found'
  | 'google_failure'
  | 'unknown';

export class CalendarError extends Error {
  readonly code: CalendarErrorCode;

  constructor(code: CalendarErrorCode, message: string) {
    super(message);
    this.name = 'CalendarError';
    this.code = code;
  }
}

type RawCalendarEventPayload = Omit<CalendarEvent, 'start' | 'end'> & { start: string; end: string };

interface CreateEventRequest {
  calendar: CalendarSource;
  title: string;
  date: string;
  allDay: boolean;
  startTime?: string;
  endTime?: string;
  location?: string;
  description?: string;
  category?: EventCategory;
  timeZone?: string;
}

const KNOWN_CALENDAR_ERROR_CODES: readonly string[] = [
  'not_connected',
  'authorization_revoked',
  'scope_missing',
  'shared_calendar_missing',
  'shared_permission_denied',
  'invalid_input',
  'event_not_found',
  'google_failure',
];

const TIME_OF_DAY_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

function timeToMinutes(value: string): number {
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
}

function minutesToTime(total: number): string {
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function toCalendarErrorCode(value: string | undefined): CalendarErrorCode {
  return KNOWN_CALENDAR_ERROR_CODES.includes(value ?? '') ? (value as CalendarErrorCode) : 'unknown';
}

@Injectable({ providedIn: 'root' })
export class CalendarService {
  private readonly supabase = inject(SupabaseService);
  private connectionStatusCache: Promise<CalendarConnectionStatus> | null = null;
  private readonly eventsCache = new Map<
    string,
    Promise<{ events: CalendarEvent[]; failedSources: CalendarSource[] }>
  >();

  invalidateCache(): void {
    this.connectionStatusCache = null;
    this.eventsCache.clear();
  }

  async getConnectionStatus(): Promise<CalendarConnectionStatus> {
    if (this.connectionStatusCache) {
      return this.connectionStatusCache;
    }

    this.connectionStatusCache = this.fetchConnectionStatus().catch((error: unknown) => {
      this.connectionStatusCache = null;
      throw error;
    });
    return this.connectionStatusCache;
  }

  private async fetchConnectionStatus(): Promise<CalendarConnectionStatus> {
    try {
      const response = await fetch(`${this.getFunctionsUrl()}/google-calendar-oauth/status`, {
        headers: await this.getAuthHeaders(),
      });

      if (response.status === 404) {
        return { kind: 'disconnected', events: [], message: 'Google Calendar todavía no está desplegado.' };
      }

      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { message?: string } | null;
        throw new Error(body?.message ?? 'No se pudo consultar Google Calendar.');
      }

      const status = (await response.json()) as {
        kind: 'connected' | 'disconnected' | 'incomplete';
        message?: string;
      };
      return { kind: status.kind, events: [], message: status.message };
    } catch (error) {
      if (error instanceof Error) {
        throw error;
      }
      throw new Error('No se pudo consultar Google Calendar.', { cause: error });
    }
  }

  async startGoogleConnection(platform: 'web' | 'android' = 'web'): Promise<string> {
    const requestBody: { platform: 'web' | 'android'; redirectDestination?: string } = { platform };
    if (platform === 'web') {
      requestBody.redirectDestination =
        typeof window === 'undefined' ? '/tabs/calendar' : `${window.location.origin}/tabs/calendar`;
    }

    const response = await fetch(`${this.getFunctionsUrl()}/google-calendar-oauth/start`, {
      method: 'POST',
      headers: await this.getAuthHeaders(),
      body: JSON.stringify(requestBody),
    });

    const responseBody = (await response.json().catch(() => null)) as {
      authorizationUrl?: string;
      message?: string;
    } | null;
    if (!response.ok || !responseBody?.authorizationUrl) {
      throw new Error(responseBody?.message ?? 'No se pudo iniciar la conexión con Google.');
    }
    return responseBody.authorizationUrl;
  }

  async disconnectGoogle(): Promise<void> {
    const response = await fetch(`${this.getFunctionsUrl()}/google-calendar-oauth/disconnect`, {
      method: 'POST',
      headers: await this.getAuthHeaders(),
    });
    if (!response.ok) {
      throw new Error('No se pudo desconectar Google Calendar.');
    }
  }

  async getEvents(
    timeMin: Date,
    timeMax?: Date,
    maxResultsPerSource?: number,
  ): Promise<{
    events: CalendarEvent[];
    failedSources: CalendarSource[];
  }> {
    const cacheKey = `${timeMin.toISOString()}|${timeMax?.toISOString() ?? ''}|${maxResultsPerSource ?? ''}`;
    const cached = this.eventsCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    const request = this.fetchEvents(timeMin, timeMax, maxResultsPerSource).catch((error: unknown) => {
      this.eventsCache.delete(cacheKey);
      throw error;
    });
    this.eventsCache.set(cacheKey, request);
    return request;
  }

  private async fetchEvents(
    timeMin: Date,
    timeMax?: Date,
    maxResultsPerSource?: number,
  ): Promise<{
    events: CalendarEvent[];
    failedSources: CalendarSource[];
  }> {
    const response = await fetch(`${this.getFunctionsUrl()}/google-calendar-oauth/events`, {
      method: 'POST',
      headers: await this.getAuthHeaders(),
      body: JSON.stringify({
        timeMin: timeMin.toISOString(),
        ...(timeMax ? { timeMax: timeMax.toISOString() } : {}),
        ...(maxResultsPerSource ? { maxResultsPerSource } : {}),
      }),
    });

    if (response.status === 409) {
      const body = (await response.json().catch(() => null)) as { code?: string; message?: string } | null;
      throw new Error(body?.message ?? 'Google Calendar no está conectado.');
    }
    if (!response.ok) {
      throw new Error('No se pudo cargar Google Calendar.');
    }

    const body = (await response.json()) as {
      events: RawCalendarEventPayload[];
      failedSources: CalendarSource[];
    };
    return {
      events: body.events.map((event) => this.mapEventPayload(event)),
      failedSources: body.failedSources,
    };
  }

  async createEvent(input: CreateCalendarEventInput): Promise<CalendarEvent> {
    const request = this.buildEventRequest(input);

    let response: Response;
    try {
      response = await fetch(`${this.getFunctionsUrl()}/google-calendar-oauth/create-event`, {
        method: 'POST',
        headers: await this.getAuthHeaders(),
        body: JSON.stringify(request),
      });
    } catch {
      throw new CalendarError('unknown', 'No se pudo conectar con Haven para crear el evento.');
    }

    if (!response.ok) {
      const errorBody = (await response.json().catch(() => null)) as { code?: string; message?: string } | null;
      throw new CalendarError(
        toCalendarErrorCode(errorBody?.code),
        errorBody?.message ?? 'No se pudo crear el evento en Google Calendar.',
      );
    }

    const body = (await response.json().catch(() => null)) as { event?: RawCalendarEventPayload } | null;
    if (!body?.event) {
      throw new CalendarError('unknown', 'No se pudo crear el evento en Google Calendar.');
    }
    this.invalidateCache();
    return this.mapEventPayload(body.event);
  }

  async updateEvent(
    event: Pick<CalendarEvent, 'eventId' | 'source'>,
    input: Omit<CreateCalendarEventInput, 'calendar'>,
  ): Promise<void> {
    const request = this.buildEventRequest({ ...input, calendar: event.source });
    await this.postEventMutation(
      'update-event',
      {
        ...request,
        eventId: event.eventId,
        location: input.location?.trim() ?? '',
        description: input.description?.trim() ?? '',
      },
      'No se pudo actualizar el evento en Google Calendar.',
      'No se pudo conectar con Haven para actualizar el evento.',
    );
    this.invalidateCache();
  }

  async deleteEvent(event: Pick<CalendarEvent, 'eventId' | 'source'>): Promise<void> {
    await this.postEventMutation(
      'delete-event',
      { calendar: event.source, eventId: event.eventId },
      'No se pudo eliminar el evento de Google Calendar.',
      'No se pudo conectar con Haven para eliminar el evento.',
    );
    this.invalidateCache();
  }

  private buildEventRequest(input: CreateCalendarEventInput): CreateEventRequest {
    const startTime = input.startTime?.trim() || undefined;
    if (!input.allDay && !startTime) {
      throw new CalendarError('invalid_input', 'Indica la hora de inicio del evento.');
    }
    if (!input.allDay && startTime && !TIME_OF_DAY_PATTERN.test(startTime)) {
      throw new CalendarError('invalid_input', 'La hora de inicio no es válida.');
    }

    const request: CreateEventRequest = {
      calendar: input.calendar,
      title: input.title,
      date: input.date,
      allDay: input.allDay,
    };
    if (!input.allDay && startTime) {
      request.startTime = startTime;
      const explicitEndTime = input.endTime?.trim() || undefined;
      if (explicitEndTime && !TIME_OF_DAY_PATTERN.test(explicitEndTime)) {
        throw new CalendarError('invalid_input', 'La hora de fin no es válida.');
      }
      const endTime = explicitEndTime || this.defaultEndTime(startTime);
      if (timeToMinutes(endTime) <= timeToMinutes(startTime)) {
        throw new CalendarError('invalid_input', 'La hora de fin debe ser posterior a la de inicio.');
      }
      request.endTime = endTime;
    }
    if (input.location?.trim()) {
      request.location = input.location.trim();
    }
    if (input.description?.trim()) {
      request.description = input.description.trim();
    }
    if (input.category) {
      request.category = input.category;
    }
    request.timeZone = this.deviceTimeZone();
    return request;
  }

  private async postEventMutation(
    action: 'update-event' | 'delete-event',
    body: unknown,
    fallbackMessage: string,
    connectionErrorMessage: string,
  ): Promise<void> {
    let response: Response;
    try {
      response = await fetch(`${this.getFunctionsUrl()}/google-calendar-oauth/${action}`, {
        method: 'POST',
        headers: await this.getAuthHeaders(),
        body: JSON.stringify(body),
      });
    } catch {
      throw new CalendarError('unknown', connectionErrorMessage);
    }

    if (!response.ok) {
      const errorBody = (await response.json().catch(() => null)) as { code?: string; message?: string } | null;
      throw new CalendarError(toCalendarErrorCode(errorBody?.code), errorBody?.message ?? fallbackMessage);
    }
  }

  private defaultEndTime(startTime: string): string {
    const total = timeToMinutes(startTime) + 60;
    if (total >= 1440) {
      throw new CalendarError(
        'invalid_input',
        'La duración predeterminada cruzaría la medianoche. Indica una hora de fin.',
      );
    }
    return minutesToTime(total);
  }

  private deviceTimeZone(): string {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      return 'UTC';
    }
  }

  private mapEventPayload(payload: RawCalendarEventPayload): CalendarEvent {
    return {
      ...payload,
      start: payload.allDay ? this.parseCivilDate(payload.start) : new Date(payload.start),
      end: payload.allDay ? this.parseCivilDate(payload.end) : new Date(payload.end),
    };
  }

  private getFunctionsUrl(): string {
    return 'https://idwvzaculamfmywkbbou.supabase.co/functions/v1';
  }

  private async getAuthHeaders(): Promise<Record<string, string>> {
    const { data } = await this.supabase.client.auth.getSession();
    if (!data.session) {
      throw new Error('Inicia sesión en Haven para consultar Google Calendar.');
    }

    return {
      apikey: environment.supabasePublishableKey,
      Authorization: `Bearer ${data.session.access_token}`,
      'Content-Type': 'application/json',
    };
  }

  private parseCivilDate(value: string): Date {
    const datePart = value.slice(0, 10);
    const [year, month, day] = datePart.split('-').map(Number);
    return new Date(year, month - 1, day);
  }
}
