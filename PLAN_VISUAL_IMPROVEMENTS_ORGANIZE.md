# Plan de mejoras visuales — Vista Organizar

## Contexto

La vista Organizar ya cuenta con toda la lógica de negocio implementada (servicio `ListsService`, realtime, cola offline). Lo que queda es ajustar la interfaz para que coincida con el lenguaje visual del resto de la app.

Como referencia de **forma** se usa el componente `event-card` (botones circulares `size-9`, SVG `size-6` con `stroke-width: 1.8`), pero **adaptando la paleta a la tarjeta clara** de esta vista.

> **Nota de diseño (no revertir):** `event-card` vive sobre una tarjeta oscura (`--haven-feature-card-bg: #262625`), por eso sus colores `text-[#a4a498]`, `hover:bg-white/10` y `hover:text-[#f5f0e8]` funcionan allí. La tarjeta de listas de Organizar es clara (`--haven-schedule-card-bg: #F2F0E6`): copiar esos colores tal cual haría los iconos prácticamente invisibles (contraste ≈ 2:1, por debajo del mínimo 3:1 de WCAG para iconos). Por eso este plan usa la paleta adaptada de la sección siguiente.

## Paleta adaptada a tarjeta clara

| Rol | Clases | Notas |
|-----|--------|-------|
| Icono neutro (lápiz) | `text-(--haven-text-secondary)` (`#3A3A35`) | ≈ 10:1 sobre `#F2F0E6` |
| Hover neutro | `hover:bg-black/5 hover:text-(--haven-text-primary)` | `bg-white/10` es invisible en claro |
| Icono peligro (papelera / brocha) | `text-[#7c4941]` + `hover:bg-[#f1dad5] hover:text-[#8b4f46]` | ≈ 6,5:1; mismos tonos que el diálogo de confirmar limpieza |
| Anillo de foco | `focus-visible:outline focus-visible:outline-offset-1 focus-visible:outline-(--haven-text-primary)` (peligro: `outline-[#7c4941]`) | el verde `#bfd487` de event-card da ≈ 1,9:1 en claro |
| Botón + verde | `h-[1.65rem] w-[1.65rem] rounded-full bg-(--haven-question-accent) text-(--haven-icon-selected)` | idéntico al de crear lista |

SVG (viewBox `0 0 24 24`, `fill="none"`, `stroke="currentColor"`, `stroke-linecap="round"`, `stroke-linejoin="round"`, `stroke-width="1.8"`, `class="size-6"`):

- Lápiz: `m14 5 5 5M4 20l4.5-1 10-10a2.1 2.1 0 0 0-3-3l-10 10L4 20Z`
- Papelera: `M4 7h16M10 11v6m4-6v6M5 7l1 14h12l1-14M9 7V4h6v3`
- Brocha: `M12 2v7M8 5h8M6 9h12l-1 11H7L6 9zM5 14h14`

## Archivos a modificar

| Archivo | Cambio |
|---------|--------|
| `src/app/views/organize/page/organize.page.html` | Paso 1 (botón +), Paso 2 (iconos en filas), Paso 3 (brocha), Paso 5 (variable indefinida) |
| `src/app/views/organize/page/organize.page.scss` | Paso 4 (borde del input) |
| `src/app/shared/components/skeletons/skeleton-lists/skeleton-lists.component.html` | Paso 6 (skeleton coherente) |

## Archivos que NO se modifican

- `organize.page.ts` — la lógica no cambia, solo la plantilla.
- `lists.service.ts` — sin cambios.
- `event-card.component.*` — solo referencia de forma.
- `organize.page.spec.ts` — el spec actual solo consulta `app-skeleton-lists [aria-busy="true"]` y `nav[aria-label="Colecciones"]`; ningún paso toca esos nodos, así que **no se esperan cambios**. Si alguna comprobación fallara por selectores, actualizarla.

## Paso 1 — Botón + verde para añadir elemento (reemplaza la flecha)

En `organize.page.html`, localiza el bloque de las líneas 178–195 (el `<form>` con `(ngSubmit)="addItem()"` y el botón `→`) y sustitúyelo por:

```html
      <div class="organize__add-item-form mt-3 flex items-center gap-1.5">
        <input
          [(ngModel)]="newItemNameText"
          name="newItemName"
          [attr.aria-label]="'Añadir elemento a ' + list.name"
          placeholder="Añadir elemento a la lista..."
          maxlength="120"
          class="min-h-8 min-w-0 flex-1 border-0 bg-transparent text-[0.7rem] text-inherit outline-none placeholder:text-(--haven-feature-card-muted)"
          (keyup.enter)="addItem()"
        />
        <button
          type="button"
          aria-label="Añadir elemento"
          (click)="addItem()"
          [disabled]="!newItemNameText.trim()"
          class="h-[1.65rem] w-[1.65rem] shrink-0 rounded-full border-0 bg-(--haven-question-accent) p-0 text-base font-bold leading-none text-(--haven-icon-selected) disabled:opacity-50 transition-opacity duration-150"
        >
          +
        </button>
      </div>
```

Cambios clave:

- Se elimina el `<form>` con `(ngSubmit)`; el input recibe `(keyup.enter)` directamente.
- El botón + verde coincide con el de crear lista superior: `bg-(--haven-question-accent)` y `disabled:opacity-50` (el superior ya usa 50; se alinea el nuevo con él).
- El placeholder deja el `+` inicial, usa la variable existente `--haven-feature-card-muted` y elimina `placeholder:opacity-100` (ya no es necesario).
- Se añade la clase `organize__add-item-form` para el borde del Paso 4.

## Paso 2 — Iconos SVG para editar y eliminar elementos

En `organize.page.html`, localiza el `<li>` de cada elemento (líneas 145–173) y reemplázalo por:

```html
        <li class="grid min-h-[3.125rem] grid-cols-[1.75rem_minmax(0,1fr)_auto] items-center border-t border-(--haven-hr) px-1">
          <input
            type="checkbox"
            [checked]="item.completed"
            (change)="toggleItem(item)"
            [attr.aria-label]="'Marcar ' + item.name"
            [style.background-image]="item.completed ? 'url(&quot;data:image/svg+xml,%3Csvg%20xmlns=%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox=%220%200%2016%2016%22%3E%3Cpath%20d=%22M3.5%208.5l3%203%206-7%22%20fill=%22none%22%20stroke=%22%23171716%22%20stroke-width=%221.35%22%20stroke-linecap=%22round%22%20stroke-linejoin=%22round%22/%3E%3C/svg%3E&quot;)' : null"
            [ngClass]="item.completed
              ? 'border-(--haven-question-accent)! bg-(--haven-question-accent)! bg-center bg-no-repeat [background-size:80%]'
              : 'border-(--haven-icon-unselected)! bg-(--haven-schedule-card-bg)!'"
            class="m-0 h-[1.2rem] w-[1.2rem] appearance-none rounded-[0.3rem] border"
          />
          <span
            class="min-h-12.5 wrap-anywhere cursor-pointer py-1 text-xs text-inherit"
            [ngClass]="item.completed ? 'opacity-[0.55] line-through' : ''"
            role="button"
            tabindex="0"
            [attr.aria-label]="'Editar ' + item.name"
            (click)="renameItem(item)"
            (keydown.enter)="renameItem(item)"
            (keydown.space)="$event.preventDefault(); renameItem(item)"
          >
            {{ item.name }}
          </span>
          <div class="flex shrink-0 flex-row gap-1">
            <button
              type="button"
              aria-label="Editar elemento"
              (click)="renameItem(item)"
              class="grid size-9 place-items-center rounded-full text-(--haven-text-secondary) transition-colors hover:bg-black/5 hover:text-(--haven-text-primary) focus-visible:outline focus-visible:outline-offset-1 focus-visible:outline-(--haven-text-primary)"
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" class="size-6">
                <path
                  d="m14 5 5 5M4 20l4.5-1 10-10a2.1 2.1 0 0 0-3-3l-10 10L4 20Z"
                  stroke="currentColor"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="1.8"
                />
              </svg>
            </button>
            <button
              type="button"
              aria-label="Eliminar elemento"
              (click)="removeItem(item)"
              class="grid size-9 place-items-center rounded-full text-[#7c4941] transition-colors hover:bg-[#f1dad5] hover:text-[#8b4f46] focus-visible:outline focus-visible:outline-offset-1 focus-visible:outline-[#7c4941]"
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" class="size-6">
                <path
                  d="M4 7h16M10 11v6m4-6v6M5 7l1 14h12l1-14M9 7V4h6v3"
                  stroke="currentColor"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="1.8"
                />
              </svg>
            </button>
          </div>
        </li>
```

Cambios clave:

- El nombre pasa de `<button>` a `<span role="button" tabindex="0">` con soporte de teclado: `Enter` renombra y `Space` renombra con `$event.preventDefault()` (evita el scroll de página).
- `cursor-pointer` (no `cursor-text`): el span renombra, no escribe.
- `ngClass` usa `: ''` como valor vacío (`: empty` no es sintaxis Angular válida).
- El `×` se reemplaza por lápiz + papelera circulares con la paleta de tarjeta clara (misma **forma** que event-card, colores adaptados).
- La columna derecha pasa de `2rem` a `auto` para acomodar los dos iconos; se añade `px-1` al `<li>`.
- El checkbox se mantiene idéntico (misma data-URI y mismo `ngClass`).

## Paso 3 — Icono de brocha para limpiar completados

En `organize.page.html`, localiza el botón "Limpiar completados" (líneas 105–113) y sustitúyelo por:

```html
        @if (completedCount > 0) {
        <button
          type="button"
          aria-label="Limpiar completados"
          (click)="requestClearCompleted()"
          class="grid size-9 shrink-0 place-items-center rounded-full text-[#7c4941] transition-colors hover:bg-[#f1dad5] hover:text-[#8b4f46] focus-visible:outline focus-visible:outline-offset-1 focus-visible:outline-[#7c4941]"
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" class="size-6">
            <path
              d="M12 2v7M8 5h8M6 9h12l-1 11H7L6 9zM5 14h14"
              stroke="currentColor"
              stroke-linecap="round"
              stroke-linejoin="round"
              stroke-width="1.8"
            />
          </svg>
        </button>
        }
```

Cambios clave:

- El texto "Limpiar completados" desaparece; el `aria-label` lo preserva.
- Se usa el **tono de peligro** de la vista (`#7c4941` / `#f1dad5`, los del diálogo de confirmar limpieza) en lugar del gris neutro de event-card, para mantener el affordance de acción destructiva. El header `h-9` (36px) encaja exactamente con `size-9`.

## Paso 4 — Borde en el input de añadir elemento

En `organize.page.scss`, añade:

```scss
.organize__add-item-form {
  border: 1px solid var(--haven-hr);
  border-radius: 0.7rem;
  padding: 0.2rem 0.6rem;
  background: var(--haven-schedule-card-bg);
}
```

Mantiene la coherencia con el resto de bordes (`--haven-hr: #DCDACF`). El fondo coincide con el de la tarjeta: es el borde lo que distingue el campo.

> El skeleton (Paso 6) no puede usar esta clase: los estilos de un componente Angular no se heredan entre componentes, así que usa las clases equivalentes en línea.

## Paso 5 — Corregir la variable CSS indefinida `--haven-feature-muted`

La variable `--haven-feature-muted` **no existe** en `src/theme/variables.scss` (solo existe `--haven-feature-card-muted: #A4A498`), por lo que hoy esos textos heredan el color oscuro de la sección. Tras los Pasos 1 y 2 quedan dos usos en `organize.page.html`:

- Línea 103: `text-(--haven-feature-muted)` en el `<p>{{ completedCount }} de {{ items.length }} completados</p>`
- Línea 141: `text-(--haven-feature-muted)` en `<p class="my-4 text-center ...">Esta lista está vacía.</p>`

Reemplaza `--haven-feature-muted` por `--haven-feature-card-muted` en ambas líneas.

## Paso 6 — Sincronizar el skeleton de carga

En `skeleton-lists.component.html`:

a) Filas de elementos (líneas 22–43): cambia la columna derecha de `2rem` a `auto`, añade `px-1` y sustituye el punto único por dos círculos. Repítelo 3 veces (anchos de barra de nombre `58%`, `68%`, `42%`):

```html
      <li class="grid min-h-[3.125rem] grid-cols-[1.75rem_minmax(0,1fr)_auto] items-center border-t border-(--haven-hr) px-1">
        <span class="h-[1.2rem] w-[1.2rem] rounded-[0.3rem] border border-[#aaa99f]"></span>
        <span class="h-3 w-[58%] animate-pulse rounded-full bg-[#d5d1c4]"></span>
        <div class="flex shrink-0 flex-row gap-1">
          <span class="h-[2.25rem] w-[2.25rem] shrink-0 rounded-full bg-[#d5d1c4]/60"></span>
          <span class="h-[2.25rem] w-[2.25rem] shrink-0 rounded-full bg-[#d5d1c4]/40"></span>
        </div>
      </li>
```

b) Formulario inferior (líneas 46–49): barra de input + círculo verde, con clases en línea (equivalente al borde del Paso 4, que no aplica aquí por encapsulamiento de estilos):

```html
    <div class="mt-3 flex items-center gap-1.5 rounded-[0.7rem] border border-(--haven-hr) bg-(--haven-schedule-card-bg) px-[0.6rem] py-[0.2rem]" aria-hidden="true">
      <span class="h-4 min-w-0 flex-1 animate-pulse rounded-full bg-[#d5d1c4]"></span>
      <span class="h-[1.65rem] w-[1.65rem] shrink-0 rounded-full bg-[#d8ef9e]/70"></span>
    </div>
```

El selector `app-skeleton-lists [aria-busy="true"]` del spec no se ve afectado.

## Paso 7 — Opcional (solo si se pide explícitamente)

### 7a. Botones del header de lista a iconos

Líneas 84–99: los botones de texto "Editar" / "Eliminar" (listas no por defecto) pasan a ser iconos circulares con la misma paleta del Paso 2. El header `h-9` (36px) encaja exactamente con `size-9`:

```html
              <button
                type="button"
                (click)="renameList(list)"
                [attr.aria-label]="'Renombrar ' + list.name"
                class="grid size-9 place-items-center rounded-full text-(--haven-text-secondary) transition-colors hover:bg-black/5 hover:text-(--haven-text-primary) focus-visible:outline focus-visible:outline-offset-1 focus-visible:outline-(--haven-text-primary)"
              >
                <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" class="size-6">
                  <path
                    d="m14 5 5 5M4 20l4.5-1 10-10a2.1 2.1 0 0 0-3-3l-10 10L4 20Z"
                    stroke="currentColor"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    stroke-width="1.8"
                  />
                </svg>
              </button>
              <button
                type="button"
                (click)="removeList(list)"
                [attr.aria-label]="'Eliminar ' + list.name"
                class="grid size-9 place-items-center rounded-full text-[#7c4941] transition-colors hover:bg-[#f1dad5] hover:text-[#8b4f46] focus-visible:outline focus-visible:outline-offset-1 focus-visible:outline-[#7c4941]"
              >
                <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" class="size-6">
                  <path
                    d="M4 7h16M10 11v6m4-6v6M5 7l1 14h12l1-14M9 7V4h6v3"
                    stroke="currentColor"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    stroke-width="1.8"
                  />
                </svg>
              </button>
```

### 7b. Foco visible en el checkbox

Añade a la clase del checkbox del Paso 2:

```
focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--haven-text-primary)
```

### 7c. Seguidas fuera de alcance de este plan

Están detalladas en la **Fase 2** (sección siguiente), que requiere cambios en `organize.page.ts` y por eso no forma parte de este plan.

## Fase 2 — Mejoras posteriores a la vista (requiere tocar `organize.page.ts`)

Ejecutar como seguimiento independiente. Al ejecutarla: añadir `organize.page.ts` a la tabla de archivos a modificar, ampliar los criterios de aceptación y pasar `ng build`.

### 8a. Sustituir `window.prompt` / `window.confirm` por diálogos propios

Los métodos `renameList`, `removeList` y `renameItem` de `organize.page.ts` usan diálogos nativos que rompen el lenguaje visual de la app. Patrón de referencia: el diálogo de confirmar limpieza (líneas 116–139 de la plantilla).

Propuesta: un único estado de diálogo de acción en el .ts:

```ts
type ListAction =
  | { kind: 'delete-list'; list: WorkspaceList }
  | { kind: 'rename-list'; list: WorkspaceList }
  | { kind: 'rename-item'; item: WorkspaceListItem };

readonly actionDialog = signal<ListAction | null>(null);
readonly actionValue = signal('');

requestDeleteList(list: WorkspaceList): void { this.actionDialog.set({ kind: 'delete-list', list }); }
requestRenameList(list: WorkspaceList): void { this.actionValue.set(list.name); this.actionDialog.set({ kind: 'rename-list', list }); }
requestRenameItem(item: WorkspaceListItem): void { this.actionValue.set(item.name); this.actionDialog.set({ kind: 'rename-item', item }); }

async confirmActionDialog(): Promise<void> {
  // switch por kind: listsService.renameList / deleteList / renameItem con actionValue, y cerrar
}

cancelActionDialog(): void { this.actionDialog.set(null); }
```

Y un bloque único en la plantilla, dentro de la tarjeta de la lista:

```html
@if (actionDialog(); as action) {
<div class="mb-3 rounded-[1.25rem] border border-(--haven-hr) p-3" role="dialog" aria-label="Confirmar acción">
  <p class="mb-2 text-xs">…mensaje según el kind (p. ej. «¿Eliminar "Lista" y sus elementos?» / «Nuevo nombre…»)</p>
  @if (action.kind !== 'delete-list') {
  <input
    [(ngModel)]="actionValue"
    name="actionValue"
    [attr.aria-label]="'Nuevo nombre'"
    maxlength="80"
    class="mb-1 w-full rounded-[0.7rem] border border-(--haven-hr) bg-(--haven-schedule-card-bg) px-2 py-1.5 text-xs text-(--haven-text-primary) outline-none"
  />
  }
  <div class="flex justify-end gap-2.5">
    <button
      type="button"
      (click)="cancelActionDialog()"
      class="min-h-9 rounded-[0.75rem] border-0 bg-[#b9b8af] px-3 py-2 text-[0.59rem] font-semibold text-[#171716]"
    >
      Cancelar
    </button>
    <button
      type="button"
      (click)="confirmActionDialog()"
      [class]="action.kind === 'delete-list'
        ? 'min-h-9 rounded-[0.75rem] border-0 bg-[#8b4f46] px-3 py-2 text-[0.59rem] font-semibold text-white'
        : 'min-h-9 rounded-[0.75rem] border-0 bg-(--haven-question-accent) px-3 py-2 text-[0.59rem] font-semibold text-(--haven-icon-selected)'"
    >
      {{ action.kind === 'delete-list' ? 'Eliminar' : 'Guardar' }}
    </button>
  </div>
</div>
}
```

Las llamadas de la plantilla cambian: botones del header de lista → `requestRenameList(list)` / `requestDeleteList(list)`; span de nombre del elemento (Paso 2) → `requestRenameItem(item)`. Se eliminan los métodos actuales `renameList` / `removeList` / `renameItem` del .ts.

### 8b. Empty state con CTA

Sustituir el `<p>Esta lista está vacía.</p>` (línea 141) por un bloque centrado con CTA que enfoca el input del Paso 1:

```html
<div class="my-4 flex flex-col items-center gap-2 text-center">
  <p class="m-0 text-xs text-(--haven-feature-card-muted)">Esta lista está vacía.</p>
  <button
    type="button"
    (click)="focusNewItemInput()"
    class="rounded-full border border-(--haven-hr) bg-transparent px-3 py-1.5 text-xs font-semibold text-(--haven-text-secondary) transition-colors hover:bg-black/5 hover:text-(--haven-text-primary) focus-visible:outline focus-visible:outline-offset-1 focus-visible:outline-(--haven-text-primary)"
  >
    Añadir el primero
  </button>
</div>
```

Requiere en el .ts: template ref `#newItemInput` en el input del Paso 1, `@ViewChild('newItemInput')` y `focusNewItemInput(): void` que llama `focus()` (con `setTimeout`/`requestAnimationFrame` por si el input aún no está en el DOM).

### 8c. Barra de progreso en "X de Y completados"

Debajo del texto de conteo (línea 103), barra fina con el acento de la app:

```html
<div
  class="mt-[0.35rem] h-1 w-full overflow-hidden rounded-full bg-(--haven-hr)"
  role="progressbar"
  [attr.aria-valuenow]="completedCount"
  [attr.aria-valuemax]="items.length"
  aria-label="Progreso de la lista"
>
  <div
    class="h-full rounded-full bg-(--haven-question-accent) transition-[width] duration-300"
    [style.width]="progressPercent + '%'"
  ></div>
</div>
```

Requiere en el .ts (coherente con el estilo de getters del componente):

```ts
get progressPercent(): number {
  return this.items.length ? Math.round((this.completedCount / this.items.length) * 100) : 0;
}
```

## Resumen visual del nuevo layout

```
+--------------------------------------------------+
|  Organizar                                       |
+--------------------------------------------------+
|  [ Tareas | Listas | Notas ]                    |  segmented tabs (sin cambios)
+--------------------------------------------------+
|  (chips de listas)            [botón + verde]   |  chips existentes + botón crear
+--------------------------------------------------+
|  Nombre lista                      [icono brocha]|  header: brocha si hay completados
|     2 de 5 completados                         |
|  ------------------------------------------------ |
|  [x] Leche                       [lápiz][papelera]|  filas con iconos SVG
|  [ ] Pan                        [lápiz][papelera]|
|  [ ] Huevos                     [lápiz][papelera]|
|  ------------------------------------------------ |
|  [ Añadir elemento a la lista...        +        ]  input con borde + botón verde
+--------------------------------------------------+
```

## Criterios de aceptación

- El botón + verde de añadir elemento existe y es funcional en ambos estados (input vacío / con texto); `disabled:opacity-50`, igual que el botón de crear lista.
- Los botones de editar/eliminar de cada elemento y el de limpiar completados son circulares `size-9` con SVG `size-6` y `stroke-width: 1.8` (misma forma que event-card), con colores adaptados a tarjeta clara: lápiz `#3A3A35`, papelera y brocha `#7c4941` (contraste ≥ 3:1 sobre `#F2F0E6`).
- El input de añadir elemento tiene un borde sutil (`--haven-hr`) que lo distingue de la tarjeta.
- No queda ninguna referencia a `--haven-feature-muted` indefinida en la vista.
- Accesibilidad: `aria-label` en todos los botones de icono; nombre del elemento con `role="button"`, `tabindex="0"`, `Enter` y `Space` (con `preventDefault`); `focus-visible` visible en todos los botones de icono.
- El skeleton de carga coincide con el nuevo layout (columna `auto`, dos círculos de icono, formulario con círculo verde).
- `organize.page.spec.ts` pasa sin cambios; si algún selector dejara de existir, actualizarlo.
- `ng build` pasa sin errores.

## Instrucciones para el agente de IA

1. Lee `organize.page.html` y `skeleton-lists.component.html` completos antes de tocar nada; localiza los bloques por su contenido, no solo por número de línea.
2. Aplica los Pasos 1 a 6 en orden. Copia los snippets literalmente (comillas dobles y tildes incluidas).
3. No apliques el Paso 7 ni la Fase 2 salvo que se pida explícitamente (ambos son ampliaciones; la Fase 2 es un seguimiento independiente que requiere tocar `organize.page.ts`).
4. No modifiques `organize.page.ts`, `lists.service.ts` ni `event-card.component.*`.
5. No reviertas los colores de los iconos a los de event-card (`#a4a498`, `#f5f0e8`, `#ff9a69`, `#bfd487`): pertenecen a una tarjeta oscura, ver la nota de diseño.
6. Al final, ejecuta `ng build` una vez y corrige los errores provocados por estos cambios.
