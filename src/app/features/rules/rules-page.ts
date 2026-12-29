import { ViewportScroller } from '@angular/common';
import { afterNextRender, Component, DestroyRef, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { cellRules } from '../../shared/cell-rules';

function positions(numbers: readonly number[]): string {
  return numbers.map((number) => String(number).padStart(2, '0')).join(', ');
}

@Component({
  selector: 'emw-rules-page',
  imports: [RouterLink],
  templateUrl: './rules-page.html',
  styleUrl: './rules-page.scss',
})
export class RulesPage {
  protected readonly fragment = toSignal(inject(ActivatedRoute).fragment);

  constructor() {
    const scroller = inject(ViewportScroller);
    scroller.setOffset([0, 24]);
    inject(DestroyRef).onDestroy(() => scroller.setOffset([0, 0]));

    // F01. Під час гідратації Angular пропускає прокручування до фрагмента.
    // Після перезавантаження відновлюємо розділ, наступні переходи обробляє Router.
    afterNextRender(() => {
      const fragment = this.fragment();
      if (fragment) scroller.scrollToAnchor(fragment);
    });
  }

  protected readonly topics = [
    { id: 'turn', title: 'Початок і хід гри' },
    { id: 'circles', title: 'Два кола поля' },
    { id: 'cells', title: 'Клітинки' },
    { id: 'shares', title: 'Купівля і продаж акцій' },
    { id: 'goods', title: 'Товари й тендери' },
    { id: 'debt', title: 'Податки й борг' },
    { id: 'auction', title: 'Аукціон акцій' },
    { id: 'victory', title: 'Посади й перемога' },
  ] as const;

  protected readonly cells = Object.entries(cellRules).map(([id, cell]) => ({
    id,
    name: cell.name,
    summary: cell.summary,
    inner: positions(cell.inner),
    outer: positions(cell.outer),
  }));
}
