import { inject, Injectable } from '@angular/core';
import { Meta, Title } from '@angular/platform-browser';
import { RouterStateSnapshot, TitleStrategy } from '@angular/router';

@Injectable()
export class PageTitleStrategy extends TitleStrategy {
  private readonly title = inject(Title);
  private readonly meta = inject(Meta);

  override updateTitle(state: RouterStateSnapshot): void {
    const data = state.root.firstChild?.data;
    this.title.setTitle(this.buildTitle(state) ?? 'Бізнес монополія');
    this.meta.updateTag({ name: 'description', content: data?.['description'] ?? '' });

    // E05. Лише публічні сторінки знімають noindex після переходу.
    if (data?.['indexable'] === true) {
      this.meta.removeTag('name="robots"');
    } else {
      this.meta.updateTag({ name: 'robots', content: 'noindex' });
    }
  }
}
