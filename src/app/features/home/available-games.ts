import { Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';

interface AvailableGame {
  readonly id: string;
  readonly label: string;
  readonly session: string;
}

@Component({
  selector: 'emw-available-games',
  imports: [RouterLink],
  template: `
    @if (games().length) {
      <section aria-labelledby="available-games-heading">
        <h2 id="available-games-heading">Доступні партії</h2>
        <ul class="games">
          @for (game of games(); track game.id) {
            <li class="games__row">
              <span>{{ game.label }}</span>
              <a
                [routerLink]="['/games', game.session]"
                [attr.aria-label]="'Продовжити гру — ' + game.label"
              >
                Продовжити гру
              </a>
            </li>
          }
        </ul>
      </section>
    }
  `,
  styleUrl: './available-games.scss',
})
export class AvailableGames {
  // E05 / F03. У DEV-14 список надасть сервер після перевірки участі.
  // Вхід дочірнього компонента ізольовано від параметрів URL головної сторінки.
  readonly games = input<readonly AvailableGame[]>([]);
}
