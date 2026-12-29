import { Component, ElementRef, inject, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  NavigationEnd,
  NavigationSkipped,
  Router,
  RouterLink,
  RouterLinkActive,
} from '@angular/router';

@Component({
  selector: 'emw-site-menu',
  imports: [RouterLink, RouterLinkActive],
  templateUrl: './site-menu.html',
  styleUrl: './site-menu.scss',
  host: {
    '(document:keydown.escape)': 'close(true)',
    '(document:click)': 'closeOutside($event.target)',
    '(document:focusin)': 'closeOutside($event.target)',
  },
})
export class SiteMenu {
  private readonly menu = viewChild.required<ElementRef<HTMLDetailsElement>>('menu');
  private readonly toggle = viewChild.required<ElementRef<HTMLElement>>('toggle');

  // E02 / F01. Гра доступна через сесію, тому в меню лише чотири сторінки.
  protected readonly links = [
    { path: '/', label: 'Головна', icon: 'M3 10 12 3l9 7v11h-6v-7H9v7H3Z' },
    { path: '/play', label: 'Створити або приєднатись', icon: 'M6 3v18l15-9Z' },
    {
      path: '/profile',
      label: 'Особисті дані',
      icon: 'M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21v-1a8 6 0 0 1 16 0v1',
    },
    {
      path: '/rules',
      label: 'Правила',
      icon: 'M12 6Q7 3 2 5V19Q7 17 12 20Q17 17 22 19V5Q17 3 12 6V20',
    },
  ];

  constructor() {
    // Вибір поточної сторінки теж має закрити меню.
    inject(Router)
      .events.pipe(takeUntilDestroyed())
      .subscribe((event) => {
        if (event instanceof NavigationEnd || event instanceof NavigationSkipped) {
          this.close(true);
        }
      });
  }

  protected closeOutside(target: EventTarget | null): void {
    if (target instanceof Node && !this.menu().nativeElement.contains(target)) {
      this.close(false);
    }
  }

  protected close(restoreFocus: boolean): void {
    const menu = this.menu().nativeElement;
    if (!menu.open) return;

    menu.open = false;
    if (restoreFocus) this.toggle().nativeElement.focus();
  }
}
