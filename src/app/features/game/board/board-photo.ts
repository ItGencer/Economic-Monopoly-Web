import { Component, input } from '@angular/core';
import type { BoardCell } from './board-data';

@Component({
  selector: 'emw-board-photo',
  template: '',
  host: {
    'aria-hidden': 'true',
    '[class.market]': 'cell().market',
    '[class.action]': '!cell().market && cell().type!=="client"',
    '[style.--edge]': 'cell().edge',
    '[style.--cx]': '(cell().frame%3+0.5)*100/3+"%"',
    '[style.--cy]': '(cell().frame-cell().frame%3)/3*25+12.5+"%"',
  },
  styleUrl: './board-photo.scss',
})
export class BoardPhoto {
  readonly cell = input.required<BoardCell>();
}
