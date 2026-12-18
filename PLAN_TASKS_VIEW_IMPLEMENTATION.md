- __Compra (Shopping)__ → Takes you directly to the shopping list view via `/tabs/organize?list=shopping`

- __Tarea (Task)__ → Takes you to the specific task view via `/tabs/organize?tab=tasks`
# Plan detallado: vista de Tareas en Organizar

## Objetivo

Completar la pestaña **Tareas** dentro de **Organizar**, continuando la implementación parcial existente y siguiendo las capturas de Figma. La funcionalidad debe usar las tablas ya diseñadas en Supabase (`tasks`, `task_recurrences` y `task_occurrences`) y compartir el workspace y sus miembros con el resto de Haven.

Este documento es una guía de ejecución para el siguiente agente. No rehacer desde cero el servicio ni crear tablas duplicadas. Primero inspeccionar y reparar el trabajo parcial descrito abajo.

## Diseño de referencia

Las capturas compartidas muestran:

- El mismo selector superior **Tareas / Listas / Notas** de Organizar.
- Dentro de Tareas, tres filtros de estado: **Pendientes**, **Completadas** y **Recurrentes**.
- Un filtro de asignación **Todos / [miembro] / [miembro]**.
- Tarjetas de tarea oscuras y compactas, con checkbox de estado, título y una línea secundaria con el día y la persona asignada. Las tareas recurrentes llevan una insignia **Recurrente**.
- Un botón verde claro, ancho, **+ Nueva tarea**.
- Una modal de creación con título, selector **Asignar a**, checkbox **Tarea recurrente (semanal)**, botón **Guardar tarea** y una X para cerrar.
- En las capturas de base de datos se ven las tablas `tasks`, `task_recurrences` y `task_occurrences`, con las columnas detalladas en la sección de Supabase.

Mantener el tema oscuro, la paleta, los radios y la densidad visual de las capturas, y hacer que la modal y los controles sigan siendo utilizables en pantallas estrechas.

## Decisiones confirmadas por el usuario

| Tema | Decisión |
|---|---|
| Recurrencia semanal | Repetir cada siete días, conservando el día de la semana de creación; no añadir selector de día a la modal. |
| Pestaña Recurrentes | Mostrar una entrada por tarea recurrente activa (plantilla), no duplicar una entrada por cada ocurrencia histórica. |
| Completadas | Mostrar todo el historial de ocurrencias completadas y permitir limpieza manual. |
| Asignación nueva | Asignar por defecto al usuario actual. El filtro **Todos** incluye las tareas de ambos miembros. |
| Campos de la modal | Respetar Figma: título, asignación y recurrencia semanal. No añadir descripción, prioridad o fecha límite a la modal en esta entrega. |
| Uso offline | Las operaciones de tareas requieren conexión en esta primera entrega; mostrar el error de forma explícita, sin simular que se guardó. |

## Estado actual y restricciones de continuidad

### Interfaz

- `src/app/views/organize/page/organize.page.html` ya contiene el selector compartido de pestañas y la vista de Listas.
- `src/app/views/organize/page/organize.page.ts` solo permite activar `lists`; `tasks` sigue deshabilitada y no hay integración con `TasksService`.
- Preservar el comportamiento de Listas. No reemplazar toda la página para añadir Tareas.
- No se encontró una suite específica para `TasksService`.

### Servicio parcial

Existe `src/app/shared/services/tasks.service.ts` sin seguimiento de Git. Ya declara modelos tipados y señales para tareas, ocurrencias, recurrencias, miembros, carga, sincronización, offline y error. También contiene implementaciones parciales para crear/editar/eliminar tareas, completar/reabrir ocurrencias y limpiar completadas.

El archivo está incompleto y actualmente no es una base compilable: el constructor y los listeners online/offline no están cerrados correctamente; `loadInternal`, `fetchRemote` y otras rutinas referenciadas no aparecen implementadas. Reparar este archivo y sus métodos antes de crear cualquier servicio alternativo. Mantener el contrato público que ya usa el código parcial salvo que el diseño exija un cambio justificado.

### Migración parcial

Existe `supabase/migrations/202612050001_tasks_schema.sql` sin seguimiento de Git. Contiene declaraciones de las tres tablas, índices, políticas RLS, grants, RPCs y publicación Realtime, pero está incompleta/estructuralmente inválida: el cuerpo de `set_tasks_updated_at()` aparece interrumpido y su final quedó desplazado al final del archivo.

Antes de tocar esquema:

1. Consultar el estado de migraciones y comparar el esquema real de Supabase con las capturas y este archivo.
2. No volver a crear tablas que ya existan ni eliminar datos.
3. Si esta migración no se aplicó, corregirla siguiendo el flujo de migraciones de Supabase del repositorio y validarla desde cero.
4. Si ya se aplicó en algún entorno compartido, no reescribir una migración aplicada: crear una migración posterior, aditiva y segura.
5. No aplicar cambios destructivos a producción ni asumir que el archivo local representa todo el estado remoto.

## Modelo de datos Supabase existente

Usar las tablas existentes, que coinciden con las capturas:

### `public.tasks`

- `id uuid`, `workspace_id uuid`, `created_by uuid`, `assigned_to uuid`
- `title text`, `description text`, `priority text`
- `is_active boolean`, `metadata jsonb`
- `created_at timestamptz`, `updated_at timestamptz`

### `public.task_recurrences`

- `id uuid`, `workspace_id uuid`, `task_id uuid`
- `frequency text`, `interval int4`, `start_at timestamptz`
- `days_of_week int2[]`, `day_of_month int2`, `ends_at timestamptz`
- `next_occurrence timestamptz`, `timezone text`, `settings jsonb`
- `created_at timestamptz`

### `public.task_occurrences`

- `id uuid`, `workspace_id uuid`, `task_id uuid`
- `scheduled_at timestamptz`, `due_at timestamptz`, `status text`
- `completed_at timestamptz`, `completed_by uuid`, `notes text`
- `created_at timestamptz`, `updated_at timestamptz`

El modelo separa la definición de tarea de cada ejecución: una tarea recurrente tiene una fila en `tasks`, su regla semanal en `task_recurrences` y ocurrencias individuales en `task_occurrences`. Una tarea no recurrente tiene una sola ocurrencia.

La migración local parcial ya plantea RLS para miembros de workspace, índices, triggers de timestamps, publicación Realtime y estas RPCs:

- `complete_task_occurrence(p_occurrence_id)`: completa una ocurrencia y programa la siguiente si la tarea es recurrente.
- `clear_completed_task_occurrences(p_workspace_id)`: elimina ocurrencias completadas del workspace.

Verificar y reparar estas piezas; no asumir que por aparecer en el SQL parcial funcionan en el entorno remoto. Revisar la política de membresía y los límites de seguridad de las RPCs antes de usarlas desde el cliente.

## Plan de implementación

### Fase 1: comprobar el estado y recuperar la base parcial

1. Revisar `git status` y preservar los cambios existentes; no sobrescribir trabajo que no sea de esta tarea.
2. Inspeccionar completamente `TasksService`, la migración de tareas, la configuración Supabase y el servicio de Listas para reutilizar patrones de workspace, errores y estados.
3. Confirmar las tablas, columnas, claves foráneas, restricciones, RLS, grants, RPCs y publicación Realtime del entorno objetivo.
4. Confirmar cómo la aplicación obtiene los miembros y sus nombres. Reutilizar la consulta existente a `workspace_members` y perfiles (`display_name`) en vez de codificar nombres como Gabi o Aldara.
5. Restaurar sintaxis/estructura de los archivos parciales y ejecutar primero typecheck/build para poder iterar con feedback rápido.

**Salida:** inventario confirmado de lo que ya está aplicado y una base compilable, sin tablas duplicadas.

### Fase 2: completar `TasksService`

Implementar en `src/app/shared/services/tasks.service.ts`:

1. **Carga inicial**
   - Resolver el usuario autenticado y el workspace con los mismos patrones existentes en otros servicios.
   - Cargar tareas activas, reglas de recurrencia, ocurrencias relevantes y miembros.
   - Asociar cada ocurrencia con su tarea y marcar si esa tarea es recurrente.
   - Prevenir cargas simultáneas duplicadas y mantener las señales `loading`, `syncing`, `offline` y `error`.
2. **Miembros**
   - Obtener los miembros reales del workspace y sus nombres visibles.
   - Filtrar/asignar por IDs de usuario; no persistir nombres de presentación en `assigned_to`.
3. **Crear tarea**
   - Validar y recortar el título.
   - Asignar al usuario autenticado si el formulario no especifica otro miembro.
   - Insertar tarea y primera ocurrencia. Si es semanal, crear también una regla con `frequency = 'weekly'`, `interval = 1`, el día semanal acordado, `start_at`, `next_occurrence` y zona IANA.
   - Evitar dejar una tarea creada parcialmente si falla la creación de su regla u ocurrencia: usar una RPC/operación transaccional si la inserción múltiple no puede garantizar atomicidad en el cliente.
4. **Completar/reabrir ocurrencia**
   - Completar mediante la RPC existente, con `completed_at` y `completed_by` en el servidor.
   - Para tareas recurrentes, avanzar la próxima fecha y crear como máximo una próxima ocurrencia pendiente, de manera atómica e idempotente.
   - Reabrir una ocurrencia actualizando estado y campos de completado de forma coherente.
   - Refrescar señales después de éxito; ante error, restaurar el estado o refrescar de forma explícita y mostrar el error.
5. **Editar/eliminar**
   - Completar los métodos parciales existentes solo en la medida que se expongan en la interfaz.
   - No añadir botones de edición/eliminación que no aparezcan en las capturas sin revisar el diseño completo.
   - No borrar accidentalmente el historial de ocurrencias al desactivar una tarea; confirmar el significado de `is_active` antes de implementar una eliminación visible.
6. **Limpiar completadas**
   - Llamar a `clear_completed_task_occurrences` para el workspace activo.
   - Actualizar la vista solo después de una respuesta satisfactoria.
7. **Conectividad**
   - En offline, no aceptar mutaciones locales como exitosas: informar de forma visible que la operación necesita conexión.
   - Añadir/quitar listeners `online` y `offline` de forma simétrica y limpiar canales/listeners al destruir el servicio.
8. **Realtime**
   - Suscribirse a cambios de `tasks`, `task_recurrences` y `task_occurrences` filtrados por workspace.
   - Reconciliar las señales y refrescar datos relacionados sin duplicar listeners.
   - Reintentar/refrescar al recuperar conexión y exponer errores de suscripción/carga.

Usar `timezone` con el patrón `Intl.DateTimeFormat().resolvedOptions().timeZone` ya utilizado por Calendar, guardando el valor al crear la recurrencia para que todos los miembros interpreten el mismo día semanal. Derivar el día de la semana en zona local, documentar la convención numérica almacenada en `days_of_week` y probar domingos, cambio de horario y límites de día.

### Fase 3: integrar la pestaña en Organizar

Modificar `src/app/views/organize/page/organize.page.ts`, `.html`, `.scss` y sus pruebas:

1. Habilitar **Tareas** en `organizeTabs`; mantener **Notas** deshabilitada y **Listas** funcional.
2. Extender el estado de página con:
   - subpestaña `pending | completed | recurring`;
   - filtro de asignación (`Todos` o ID de miembro);
   - estado y datos de la modal.
3. Cargar tareas de forma perezosa al entrar en la pestaña Tareas; no duplicar `TasksService.load()` en cada cambio de filtro.
4. Renderizar tres estados de contenido:
   - **Pendientes:** ocurrencias pendientes activas.
   - **Completadas:** todo el historial de ocurrencias completadas.
   - **Recurrentes:** una fila por tarea recurrente activa, mostrando su próxima ocurrencia/día y su asignación; la acción de completar corresponde a esa ocurrencia, no crea filas de presentación duplicadas.
5. Aplicar filtro de asignación sin alterar los datos persistidos. **Todos** incluye tareas de ambos miembros y las no asignadas; si se muestran tareas sin asignar, etiquetarlas claramente.
6. Ordenar pendientes por fecha programada ascendente, completadas por fecha de completado descendente y recurrentes por próxima ocurrencia ascendente.
7. Presentar los datos de las tarjetas como en Figma:
   - checkbox o control equivalente para completar/reabrir;
   - título;
   - subtítulo localizado con el día/fecha y nombre del miembro;
   - insignia **Recurrente** donde aplique.
8. Añadir el botón **+ Nueva tarea** que abra una modal accesible con los campos confirmados. Cerrar mediante X, Escape y controles de cancelar si los hubiera; bloquear submit con título vacío y mostrar el error de guardado sin cerrar como si hubiera tenido éxito.
9. En **Completadas**, añadir la acción de limpieza manual acordada, con confirmación clara de que elimina el historial completado de ese workspace.
10. Cubrir estados de carga, error, sincronización, offline, listas vacías y miembros aún no cargados. Asegurar nombres accesibles, foco inicial en título y devolución del foco al botón que abrió la modal.

### Fase 4: revisar y completar la migración

Solo después de la comprobación de la Fase 1:

1. Asegurar integridad de workspace entre tarea, regla y ocurrencia; las políticas RLS deben impedir lecturas/escrituras entre workspaces.
2. Completar la función de timestamp y triggers para `tasks.updated_at` y `task_occurrences.updated_at`.
3. Asegurar que `status` solo acepta `pending`, `completed` o `cancelled`, y que `frequency`/`interval` admiten las reglas acordadas. Añadir restricciones solo si son compatibles con datos existentes.
4. Revisar RPC de completar:
   - verificar pertenencia al workspace;
   - operar en una transacción;
   - evitar dos ocurrencias pendientes para la misma próxima fecha;
   - actualizar `next_occurrence` y ocurrencias usando la zona horaria guardada;
   - respetar tareas inactivas y `ends_at`.
5. Revisar RPC de limpieza: limitar estrictamente al workspace validado y eliminar solo ocurrencias completadas.
6. Verificar índices por workspace/estado/fecha y publicación Realtime de las tres tablas.
7. Aplicar mediante el flujo de migraciones Supabase del repositorio, primero en entorno de desarrollo/staging. Si las tablas ya están instaladas, usar una migración correctiva hacia delante en vez de recrearlas.

### Fase 5: pruebas y criterios de aceptación

#### Pruebas de servicio

- Carga del workspace, tareas, ocurrencias, recurrencias y nombres de miembros.
- Creación no recurrente y recurrente; valores de asignación y campos por defecto.
- Atomicidad ante fallos al insertar tarea, regla u ocurrencia.
- Completar una tarea recurrente genera la siguiente fecha en el mismo día semanal y no genera duplicados.
- Completar/reabrir una tarea no recurrente.
- Limpieza elimina completadas del workspace actual y conserva pendientes/otros workspaces.
- Fallos de red/RLS se reflejan en `error`; no se presenta éxito ni se pierde silenciosamente el error.
- Operaciones offline bloqueadas con error visible, según la decisión de alcance.
- Actualizaciones Realtime refrescan tareas, miembros relevantes y ocurrencias; `destroy()` elimina listeners/canal.
- Reglas de zona horaria, cambio de horario y final de recurrencia.

#### Pruebas de interfaz

- Tareas se activa; Listas conserva todas sus interacciones actuales; Notas continúa deshabilitada.
- Cambiar Pendientes/Completadas/Recurrentes y filtro de asignación cambia solo el conjunto visible.
- `Todos` incluye todos los miembros y tareas sin asignar.
- Modal: apertura, enfoque, cierre, validación de título, asignación actual por defecto y recurrencia semanal.
- Marcar y reabrir una ocurrencia actualiza el estado adecuado.
- Recurrentes presenta una entrada por tarea recurrente activa.
- Limpieza de completadas pide confirmación y actualiza la lista solo tras éxito.
- Estados de error, carga, offline y contenido vacío son accesibles.

#### Aceptación visual/funcional

- La pestaña Tareas sigue la jerarquía, colores, textos y densidad de las capturas.
- Los datos aparecen desde Supabase y se comparten entre miembros del mismo workspace.
- Completar una recurrencia genera una siguiente ocurrencia, en la fecha acordada, una sola vez.
- Las tareas completadas permanecen visibles en el historial hasta su limpieza manual.
- No se añaden campos de captura distintos de los aprobados en Figma.
- Una operación sin conexión nunca muestra una confirmación falsa.
- Build, pruebas unitarias dirigidas, lint y validación de migraciones pasan.

## Decisiones que no deben inventarse durante la implementación

- No crear tablas paralelas, campos redundantes ni otro servicio de tareas.
- No convertir la decisión de online-only en una cola offline en esta entrega.
- No añadir selector de día, hora, prioridad, vencimiento o descripción a la modal.
- No borrar ni recrear tablas en el entorno compartido.
- No hard-deletear tareas con historial hasta confirmar la semántica de `is_active`.
- Si el esquema remoto contradice este plan o las capturas, detener la migración y reportar la diferencia antes de aplicar cambios.
