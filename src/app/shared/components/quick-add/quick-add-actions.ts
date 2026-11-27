export type QuickAddKind = 'event' | 'shopping' | 'task' | 'note';

export interface QuickAddAction {
  readonly kind: QuickAddKind;
  readonly label: string;
  readonly icon: string;
  /** CSS custom property holding the fill colour of the tile. */
  readonly accent: string;
  /** CSS custom property holding the deep tint used while the tile is pressed. */
  readonly chip: string;
}

/**
 * Tiles shown in the quick-add sheet, in reading order (2x2 grid).
 * Colours come from variables.scss so the sheet stays in sync with the palette.
 */
export const QUICK_ADD_ACTIONS: readonly QuickAddAction[] = [
  {
    kind: 'event',
    label: 'Evento',
    icon: 'calendar',
    accent: 'var(--haven-event-badge-green-bg)',
    chip: '#2F3A1E',
  },
  {
    kind: 'shopping',
    label: 'Compra',
    icon: 'cart',
    accent: 'var(--haven-decision-wheel-teal)',
    chip: 'rgb(46, 72, 61)',
  },
  {
    kind: 'task',
    label: 'Tarea',
    icon: 'task',
    accent: 'var(--haven-event-badge-purple-bg)',
    chip: '#2C2547',
  },
  {
    kind: 'note',
    label: 'Nota',
    icon: 'note',
    accent: 'var(--haven-shopping-accent)',
    chip: 'rgb(71, 59, 40)',
  },
];
