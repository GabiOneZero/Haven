import { Component, HostListener, OnInit } from '@angular/core';
import { IonContent } from '@ionic/angular';
import { HeaderComponent } from '../../../shared/header/header.component';

@Component({
  selector: 'app-us',
  standalone: true,
  imports: [IonContent, HeaderComponent],
  templateUrl: './us.page.html',
  styleUrls: ['./us.page.scss'],
})
export class USPage implements OnInit {
  private readonly enterClass = 'us__enter';

  @HostListener('ionViewWillEnter')
  onViewWillEnter(): void {
    this.replayEnterAnimation();
  }

  private replayEnterAnimation(): void {
    const target = document.querySelector<HTMLElement>(`.${this.enterClass}`);
    if (!target) {
      requestAnimationFrame(() => this.replayEnterAnimation());
      return;
    }
    target.classList.remove(this.enterClass);
    void target.offsetWidth;
    target.classList.add(this.enterClass);
  }

  ngOnInit() {}
}
