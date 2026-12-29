import { Component } from '@angular/core';

// E05 / F03. До серверної перевірки в DEV-14 не показуємо стан партії.
@Component({
  selector: 'emw-game-page',
  template: `
    <h1>Гра</h1>
    <p>Для входу потрібне підтвердження участі. Онлайн-партії поки недоступні.</p>
  `,
})
export class GamePage {}
