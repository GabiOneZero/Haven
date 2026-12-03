# Plan de mejoras visuales -- Vista Organizar

## Contexto

La vista Organizar ya cuenta con toda la lógica de negocio implementada: servicio ListsService, carga con Realtime, cola offline, índices, etc. Lo que resta es ajustar la interfaz para que coincida con el lenguaje visual del resto de la app.

## Cambios propuestos

### 1. Botón + para añadir elemento (reemplaza la flecha)

Estado actual: El formulario inferior tiene un input + un botón con -> dentro.

Estado deseado: Botón circular verde sólido (#D8EF9E / --haven-question-accent) con signo +, idéntico en estilo al botón de Crear lista superior.

- Si el input está vacío, el botón + aparece siempre visible.
- Si el input tiene texto, el botón + desaparece automáticamente.
- El input conserva su reborde discreto para indicar que es un campo editable.

Archivo a modificar: src/app/views/organize/page/organize.page.html (formulario inferior).

Nota: Se elimina (ngSubmit) del form y se usa (keyup.enter) en el input directamente; el botón sigue funcionando por accesibilidad teclado.

---

### 2. Botones de edición y eliminación de elementos -- iconos SVG inline

Estado actual: Cada fila de elemento muestra un botón de texto plano (click en el nombre para editar) y un botón x grande.

Estado deseado: Dos botones circulares con iconos SVG inline, siguiendo exactamente el patrón de event-card.component.html:

| Acción | Color base | Hover background | Hover color |
|--------|-----------|-----------------|-------------|
| Editar (lapiz) | text-[#a4a498] | hover:bg-white/10 | hover:text-[#f5f0e8] |
| Eliminar (papelera) | text-[#ff9a69] | hover:bg-[#ff9a69]/10 | hover:text-[#ff7b4a] |

- Tamaño: size-9 place-items-center rounded-full (36px x 36px).
- Icono SVG: size-6.
- Los paths SVG son idénticos a los de event-card.component.html.

El nombre del elemento pasa de ser un button a un span con role=button y tabindex=0, manteniendo la interacción por click y teclado (Enter / Space). Esto preserva la accesibilidad sin necesidad de un componente nuevo.

---

### 3. Botón Limpiar completados -- icono de brocha

Estado actual: Botón rectangular con texto Limpiar completados.

Estado deseado: Botón circular con icono SVG de brocha, sin texto. Al pasar el ratón/señalizar, mostrar el texto como tooltip accesible o label oculto.

- Dimensiones: size-9 place-items-center rounded-full (36px x 36px).
- Color: text-[#a4a498], hover hover:bg-white/10 hover:text-[#f5f0e8].
- El SVG de la brocha debe insertarse inline (no requiere archivo en assets/icons).

Ruta SVG propuesta para la brocha:
<svg aria-hidden=true viewBox=0 0 24 24 fill=no class=size-6>
  <path d=M12 2v7M8 5h8M6 9h12l-1 11H7L6 9zM5 14h14 stroke=currentColor stroke-linecap=round stroke-linejoin=round stroke-width=1.8/>
</svg>
(Path aproximado; puede ajustarse según el diseño final.)

---

### 4. Reborde en el input de añadir elemento

Para reforzar visualmente que el área inferior es un campo de entrada, se añade un reborde sutil alrededor del contenedor del formulario:

/* organize.page.scss */
.organize__add-item-form {
  border: 1px solid var(--haven-hr);
  border-radius: 0.7rem;
  padding: 0.2rem 0.6rem;
}

Esto mantiene coherencia con los bordes redondeados y colores existentes (--haven-hr = #DCDACF).

---

### 5. Resumen visual completo del nuevo layout

+--------------------------------------------------+
|  Organizar                                       |
+--------------------------------------------------+
|  [ Tareas . Lists . Notas ]                      |  segmented tabs existente
+--------------------------------------------------+
|  O Compra   * Ideas          [+]                 |  chips de listas (sin cambios)
+--------------------------------------------------+
|  Shopping Cart Compra                       [Broom]|  header de lista (botón brocha)
|     2 de 5 completados                           |
|  --------------------------------------------    |
|  Checkbox Leche                         Pencil Trash |  elementos con iconos
|  Checkbox Pan (completado)                Pencil Trash |
|  Checkbox Huevos                        Pencil Trash |
|  Checkbox Mantequilla (completado)       Pencil Trash |
|  Checkbox Pavo                          Pencil Trash |
|  --------------------------------------------    |
|  [ + Añadir elemento a la lista...      + ]      |  input con reborde + botón verde
+--------------------------------------------------+

---

## Archivos a modificar

| Archivo | Cambio |
|---------|--------|
| src/app/views/organize/page/organize.page.html | Reformatear formulario inferior (boton +), reemplazar botones de elemento por iconos, reemplazar boton limpiar por brocha |
| src/app/views/organize/page/organize.page.scss | Anadir regla .organize__add-item-form para el reborde del input |
| src/app/views/organize/page/organize.page.spec.ts | Actualizar selecciones del DOM si cambian los selectors usados en los tests |

## Archivos que NO se modifican

- organize.page.ts -- la logica no cambia, solo la plantilla.
- lists.service.ts -- sin cambios.
- event-card.component.* -- referencia de estilo, no modificacion.
- icon.component.ts / icon.service.ts -- no se necesitan nuevos assets SVG.

## Dependencias externas

Ninguna. Todos los iconos son SVGs inline (mismo patrón que event-card). No se anaden paquetes ni archivos .svg adicionales.

## Criterios de aceptacion

- El botón verde + para anadir elemento existe y es funcional en ambos estados (input vacio / con texto).
- Los botones de editar y eliminar de cada elemento son iconos circulares con los mismos colores y efectos hover que event-card.
- El botón de limpiar completados es un icono de brocha circular sin texto.
- El input de anadir elemento tiene un reborde sutil que indica que es un campo.
- La accesibilidad se mantiene: aria-label en todos los botones, role=button en el span de nombre clickeable, soporte de teclado (Tab, Enter, Space).
- El build de Angular pasa sin errores.
