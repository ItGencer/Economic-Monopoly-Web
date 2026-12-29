import { Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { PlayActions } from './play-actions';

@Component({
  selector: 'emw-play-page',
  imports: [PlayActions, RouterLink],
  templateUrl: './play-page.html',
  styleUrl: './play-page.scss',
})
export class PlayPage {
  // F01 / F02. Повторений або невідомий параметр не вибирає форму.
  readonly mode = input<unknown>();
}
