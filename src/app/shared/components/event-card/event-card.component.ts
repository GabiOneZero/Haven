import { Component, EventEmitter, Input, Output } from '@angular/core';

import { TagComponent } from '../tag/tag.component';

@Component({
  selector: 'app-event-card',
  standalone: true,
  imports: [TagComponent],
  templateUrl: './event-card.component.html',
  styleUrl: './event-card.component.scss',
})
export class EventCardComponent {
  @Input({ required: true }) title!: string;
  @Input({ required: true }) tagLabel!: string;
  @Input({ required: true }) tagBackgroundColor!: string;
  @Input({ required: true }) tagTextColor!: string;
  @Input({ required: true }) accentColor!: string;
  @Input() metaLines: readonly string[] = [];
  @Output() editRequested = new EventEmitter<void>();
  @Output() deleteRequested = new EventEmitter<void>();
}
