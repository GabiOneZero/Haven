# Plan de implementación: Organizar → Notas

## Objetivo

Completar la pestaña **Notas** de la vista Organizar (`src/app/views/organize`), hoy deshabilitada con «Próximamente». Las notas son mensajes cortos del uno para los dos, firmados automáticamente por el usuario que las guarda, que se ven en una retícula de 2 columnas de tarjetas a color por autora. Solo su autora puede editarlas o borrarlas. La sincronización es en tiempo real y **online-only**.

## Contexto actual

- `organize.page.ts` declara la pestaña `notes` deshabilitada (`disabled: true, hint: 'Próximamente'`) y `setActiveTab` ya acepta `'notes'`; falta el bloque `@if (activeTab() === 'notes')` y el soporte de `?tab=notes` en `ngOnInit` (hoy solo gestiona `?tab=tasks` y `?list=shopping`).
- La tabla `public.notes` **ya existe en el proyecto Supabase remoto** (comparte el trigger `validate_workspace_user_references` con `moods`, `lists`, `tasks`, `calendar_events` y `special_dates`), pero **no hay migración en el repo** que la defina. Esquema confirmado: `id uuid (PK)`, `workspace_id uuid`, `created_by uuid`, `title text`, `content text`, `visibility text`, `is_pinned bool`, `is_archived bool`, `metadata jsonb`, `created_at` / `updated_at timestamptz`.
- Patrón de referencia del servicio: `TasksService` (online-only, señales, Realtime, listeners online/offline, `load()` perezoso con dedupe, `destroy()`). **No** usar el patrón offline/IndexedDB de `ListsService`.
- Los nombres de autor se resuelven como en Tareas: `workspace_members` + `profiles.display_name`.
- El tile **Nota** del quick-add (`src/app/shared/navbar`) hoy rota a `/tabs/organize` (caída a Listas); debe pasar a `/tabs/organize?tab=notes`. `navbar.page.spec.ts` no cubre el tile Nota (índice 3), así que el cambio no rompe tests existentes.

## Decisiones acordadas

| Tema | Decisión |
|---|---|
| Autor de la nota | Automático: `created_by = auth.uid()`. **Sin selector de autor**: el desplegable «Gabi ▾» de la captura no se implementa. La etiqueta «DE GABI / DE ALDARA» y el color de la tarjeta se derivan de `created_by`. |
| Sincronización | Online-only + Realtime (patrón `TasksService`). Sin conexión: operación bloqueada con error visible, nunca éxito falso. Sin cola offline. |
| Layout | Tarjeta clara superior = composer (titular «Escribir una nota para los dos», textarea y botón **Añadir nota →**); debajo, retícula de 2 columnas de tarjetas de nota. |
| Editar/borrar | Solo el autor, siempre con confirmación. Edición **inline** en la tarjeta (textarea + Guardar/Cancelar); borrado con diálogo en el estilo visual de «Limpiar completadas» (botones `#b9b8af` / `#8b4f46`). |
| Límites | Máximo ~500 caracteres; fechas relativas **Hoy / Ayer / dd mmm**; orden **nuevas primero**; sin límite de notas ni paginación en esta entrega. |
| Campos | La UI solo escribe/lee `content`. `title` queda sin usar (nulo); `visibility` / `is_pinned` / `is_archived` / `metadata` quedan fuera de alcance (defaults de la base de datos). La tarjeta difuminada de la captura es un artefacto del mockup: **no** hay regla de atenuación ni caducidad. |
| Colores | **Solo tokens existentes** de `src/theme/variables.scss`: Aldara → `--haven-decision-wheel-purple` (`#9882F4`); Gabi y cualquier otro miembro → `--haven-decision-wheel-coral` (`#FC7367`); texto sobre tarjeta → `--haven-text-primary` (contraste ≈ 6–7:1, AA); composer → `--haven-schedule-card-bg` + borde `--haven-card-border`; botón **Añadir nota** → fondo `--haven-decision-wheel-center` + texto `--haven-decision-wheel-cream`. No se añaden variables nuevas. |
| Quick-add | El tile Nota navega a `/tabs/organize?tab=notes`. |

## Fases de trabajo

### 1. Migración de Supabase (aditiva e idempotente)

Nuevo `supabase/migrations/202612190001_notes_schema.sql`:

1. **Inspeccionar antes de aplicar** el estado real de `public.notes` en el entorno objetivo (columnas, defaults, RLS, políticas, grants, publicación). Si difiere de la sección Contexto, **detener y reportar** la diferencia antes de aplicar nada (regla de `PLAN_TASKS_VIEW_IMPLEMENTATION.md`); no recrear la tabla ni tocar datos.
2. `create table if not exists public.notes (...)` alineado al esquema confirmado, con defaults razonables si la tabla no existiera: `is_pinned false`, `is_archived false`, `metadata '{}'::jsonb`, timestamps `default now()`. Si ya existe, no-op seguro.
3. Índices: `(workspace_id, created_at DESC)` para el listado y `(workspace_id, created_by)` para las guardas de autor.
4. Trigger de `updated_at`: `create or replace function public.set_notes_updated_at()` + trigger (patrón `set_tasks_updated_at`).
5. **RLS**: `alter table public.notes enable row level security` + 4 políticas para `authenticated` vía `public.is_workspace_member(workspace_id)` (select/insert/update/delete); el insert añade `created_by = auth.uid()` en `with check`. Usar `drop policy if exists` + `create policy` para que sea re-ejecutable.
6. Grants `select, insert, update, delete` para `authenticated`.
7. Publicación Realtime: bloque `do` con `alter publication supabase_realtime add table public.notes` tolerante a `duplicate_object` (patrón de la migración de tareas).

La condición extra `.eq('created_by', ...)` que aplica el cliente **no** sustituye a la RLS: la restricción de autor en editar/borrar vive en el servicio y en la UI; la RLS sigue siendo el control de acceso entre miembros del workspace.

### 2. `NotesService`

Nuevo `src/app/shared/services/notes.service.ts` (+ `notes.service.spec.ts`), siguiendo `TasksService`:

- `@Injectable({ providedIn: 'root' })`, inyecta `SupabaseService`.
- Tipo exportado `WorkspaceNote`: `id, workspaceId, createdBy, title: string | null, content: string, visibility: string | null, isPinned: boolean, isArchived: boolean, createdAt, updatedAt`.
- Señales: `notes`, `members` (reutiliza `WorkspaceMember` de `tasks.service.ts`), `loading`, `syncing`, `offline`, `error`.
- `load()`: perezoso con dedupe de promesa; usuario vía `auth.getSession`, workspace vía `workspace_members` (exigir exactamente uno), `fetchRemote()`, suscripción Realtime; listeners `online`/`offline`.
- `fetchRemote()`: `from('notes').select('id,workspace_id,created_by,title,content,visibility,is_pinned,is_archived,created_at,updated_at').eq('workspace_id', ...).order('created_at', { ascending: false })` + miembros vía `workspace_members` + `profiles` (mismo que `TasksService`).
- `createNote(content: string): Promise<boolean>`:
  - Trim; vacía → error «Escribe una nota antes de añadirla.»; `length > 500` → error «La nota supera los 500 caracteres.» (la UI también bloquea con `maxlength`).
  - Sin conexión → `error.set('Sin conexión. No se puede añadir la nota.')` y `false`.
  - Insert `{ workspace_id, created_by: userId, content }` (no escribir `title` ni campos fuera de alcance; si la inspección de la Fase 1 detecta columnas `NOT NULL` sin default, incluir ahí los valores necesarios).
  - Refetch tras éxito; devolver `true`/`false` y limpiar/poner `error`.
- `updateNote(noteId, content)` y `deleteNote(noteId)`:
  - **Doble guarda de autor**: local (`notes().find(...).createdBy === this.userId`) y server-side (`.eq('created_by', userId)` en el update/delete, porque la RLS permitiría a cualquier miembro del workspace).
  - Offline o nota ajena → `false` + error visible.
  - El borrado es **hard delete** (sin tombstone: no hay cola offline).
- `getCurrentUserId()`, `getAuthorName(userId)` (fallback `Miembro`).
- Realtime: canal `notes-${workspaceId}` sobre la tabla `notes` filtrada por workspace → refetch. `destroy()` cierra canal y listeners.

### 3. Pestaña Notas en `OrganizePage`

Cambios en `organize.page.ts` / `.html` / `.scss` / `.spec.ts`:

**`.ts`**

- `organizeTabs`: la opción queda `{ id: 'notes', label: 'Notas' }` (quitar `disabled`, `hint` y `ariaLabel`).
- `ngOnInit` (suscripción a `queryParamMap`): añadir `params.get('tab') === 'notes'` → `setActiveTab('notes')`.
- `setActiveTab`: para `'notes'`, carga perezosa `notesService.load()` si aún no hay notas cargadas (patrón de tasks).
- Estado nuevo (señales/propiedades, estilo de la página): `noteText` (composer, `ngModel` como el resto de la página); `noteDeleteConfirmation` (id de la nota a borrar o `null`); edición inline: `editingNoteId`, `editingNoteText`, `editingNoteOriginalText` (patrón de `editingItemName`).
- Métodos:
  - `addNote()`: trim; `notesService.createNote`; en éxito limpia `noteText` y devuelve el foco al textarea (template ref `#noteComposer`).
  - `startEditingNote(note)` / `saveNoteEdit()` / `cancelNoteEdit()`: solo si `note.createdBy === notesService.getCurrentUserId()`; trim + límite 500; `updateNote` solo si el contenido cambió (patrón `saveItemEdit`).
  - `requestDeleteNote(note)` / `cancelDeleteNote()` / `deleteNote(note)`: solo autor; diálogo de confirmación.
  - `formatNoteDate(iso)`: **Hoy** / **Ayer** (comparación por día local) / `Intl.DateTimeFormat('es', { day: 'numeric', month: 'short' })`.
  - `getNoteCardModifier(authorName)`: `aldara` (case-insensitive) → `'aldara'` (púrpura); cualquier otro → `'gabi'` (coral).
- `ngDestroy`: `notesService.destroy()`.

**`.html`** — bloque `@if (activeTab() === 'notes')`:

- Estados: `notesService.loading` → «Cargando notas...»; `error()` → párrafo `role="alert"`; `offline()` → «Sin conexión. Las operaciones requieren conexión.»; `syncing()` → «Guardando...».
- **Composer** (tarjeta clara `rounded-[1.25rem]`, `bg-(--haven-schedule-card-bg)`, `border-(--haven-card-border)`):
  - Header «Escribir una nota para los dos» (negrita, tamaño similar a los encabezados de tarjeta de Listas).
  - `<textarea #noteComposer>` con `[(ngModel)]="noteText"`, `placeholder="Un recado, un detalle cariñoso, una idea espontánea..."`, `maxlength="500"`, `aria-label`.
  - Fila inferior: botón **Añadir nota →** (pill: fondo `--haven-decision-wheel-center`, texto `--haven-decision-wheel-cream`, `disabled:opacity-50`), deshabilitado si `!noteText.trim()` o `offline/syncing`. **Sin** desplegable de autor (decisión acordada).
- **Retícula** `grid grid-cols-2 gap-3` con `@for` sobre `notesService.notes()` (ya ordenadas nuevas-primero):
  - Tarjeta base `.organize__note-card` + modificador por autora (`--aldara` / `--gabi`); fila superior con icono de nota a la izquierda y fecha relativa (`formatNoteDate`) a la derecha (pequeña, negrita); cuerpo `content` con `wrap-anywhere`; pie «DE {{ getAuthorName(note.createdBy) }}» en mayúsculas.
  - Acciones **solo si es autora** (`note.createdBy === notesService.getCurrentUserId()`):
    - Lápiz → `startEditingNote(note)`: la tarjeta muestra un `<textarea>` inline + botones mini **Guardar** / **Cancelar** (`saveNoteEdit()` / `cancelNoteEdit()`; Enter guarda, Escape cancela).
    - Papelera → `requestDeleteNote(note)`: diálogo inline estilo «Limpiar completadas» — «¿Eliminar esta nota?» + **Cancelar** (`#b9b8af`) / **Eliminar** (`#8b4f46`) → `deleteNote(note)`.
    - Ambas acciones con `aria-label`, `focus-visible` y operables por teclado.
- Estado vacío: «Aún no hay notas. Escribe la primera para los dos.»

**`.scss`** (BEM, sin tocar lo existente salvo lo imprescindible):

```scss
.organize__note-card { /* base: radio, padding, color de texto --haven-text-primary, columna flex con gap */ }
.organize__note-card--aldara { background: var(--haven-decision-wheel-purple); }
.organize__note-card--gabi { background: var(--haven-decision-wheel-coral); }
```

### 4. Quick-add

- `src/app/shared/navbar/navbar.page.ts`: `QUICK_ADD_ROUTES.note` → `'/tabs/organize?tab=notes'`.
- `src/app/shared/navbar/navbar.page.spec.ts`: test nuevo — al seleccionar el tile índice 3 se navega a `/tabs/organize?tab=notes` (los tests actuales solo cubren los índices 0–2).

### 5. Pruebas y validación

- `notes.service.spec.ts`: resolución de workspace; `createNote` (vacía, >500, offline, insert con `created_by` correcto); `updateNote`/`deleteNote` con ambas guardas de autor (nota ajena → sin llamada, error expuesto); `getAuthorName` con fallback; refetch por Realtime; `destroy()`.
- `organize.page.spec.ts`: añadir mock de `NotesService`; tests: tab Notas habilitado; `setActiveTab('notes')` carga perezosamente; `addNote` limpia el campo y llama a `createNote` (con trim); `?tab=notes` activa la pestaña; la confirmación de borrado abre/cierra y llama a `deleteNote` solo para el autor; la edición inline guarda solo si el contenido cambió.
- Al terminar **toda** la implementación: `ng build` una sola vez (regla del proyecto). Vitest **solo si el usuario lo pide**; los specs se añaden sin ejecutarlos por defecto.
- Si es posible, aplicar la migración en el entorno de desarrollo y verificar RLS y publicación, y probar el flujo en tiempo real con dos dispositivos (o una segunda sesión incógnito).

## Criterios de aceptación

- La pestaña Notas está habilitada (sin «Próximamente») y se alcanza con `?tab=notes` y desde el quick-add Nota.
- Ambos miembros ven las mismas notas y los cambios de uno aparecen en el otro sin recargar (Realtime).
- Cada tarjeta muestra el color correcto por autora (púrpura Aldara / coral Gabi), la fecha relativa (Hoy/Ayer/dd mmm) y la firma «DE {AUTORA}» automática.
- El composer crea la nota firmada por el usuario autenticado, de hasta 500 caracteres; el envío vacío está bloqueado.
- Solo la autora ve las acciones de editar/borrar; la edición es inline y el borrado pide confirmación; el otro miembro solo puede leer.
- Sin conexión, crear/editar/borrar muestra un error explícito y nunca un éxito falso; los datos ya cargados siguen visibles.
- Accesibilidad: labels, foco visible y operación por teclado en composer, edición y diálogos.
- `ng build` en verde.

## Decisiones que no deben inventarse durante la implementación

- No añadir cola offline ni IndexedDB (fuera de alcance explícito).
- No implementar el desplegable de autor del mockup, ni `visibility`, `is_pinned`, `is_archived`, `title`, ni atenuación/caducidad de notas.
- No añadir tokens CSS nuevos: solo los de la tabla de Decisiones.
- No recrear ni alterar `public.notes` más allá de la migración aditiva descrita; si el esquema remoto difiere, detener y reportar.
- No tocar el comportamiento de las pestañas Tareas/Listas ni de sus servicios.



