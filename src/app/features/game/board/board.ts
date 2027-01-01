import {
  Component,
  DestroyRef,
  ElementRef,
  computed,
  inject,
  input,
  linkedSignal,
  output,
  viewChild,
} from '@angular/core';
import type {
  BoardStats,
  Circle,
  GameSnapshot,
  Participant,
  TurnIntent,
} from '../../../../contracts/game-sync';
import { tracks, circles, type BoardCell } from './board-data';
import { BoardPhoto } from './board-photo';
import { PlayerPanel } from './player-panel';

const colors = ['#b83d25', '#2464ac', '#6c4297', '#29473b', '#915400', '#206269'];
const money = new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 2 });
@Component({
  selector: 'emw-board',
  imports: [BoardPhoto, PlayerPanel],
  templateUrl: './board.html',
  styleUrls: ['./board.scss', './board-cells.scss'],
  host: { '(window:resize)': 'reveal()', '(document:keydown.escape)': 'escape($event)' },
})
export class Board {
  readonly sale = output<TurnIntent>();
  protected ownerName(name: string) {
    const id = this.game().tenderOwners?.[name];
    return this.game().participants.find((p) => p.id === id)?.name;
  }
  readonly game = input.required<GameSnapshot>();
  readonly stats = input.required<BoardStats>();
  readonly remaining = input.required<number | null>();
  readonly disabled = input(false);
  protected readonly rings = (['inner', 'outer'] as const).map((id) => ({
    id,
    name: circles[id],
    cells: tracks[id],
    dice: id === 'inner' ? '1D6' : '2D6',
  }));
  protected readonly me = computed(() =>
    this.game().participants.find((p) => p.id === this.game().participantId),
  );
  // S04. Зміна кола фішки відкриває нове коло. Зміна ширини вибір зберігає.
  private readonly ownCircle = computed(() => this.me()?.position?.circle ?? 'inner');
  protected readonly selected = linkedSignal({
    source: this.ownCircle,
    computation: (): BoardCell | null => null,
  });
  protected readonly destination = computed(() => {
    const move = this.game().turn?.movement;
    const current = this.game().participants.find(
      (p) => p.id === this.game().session?.currentId,
    )?.position;
    if (move && current && current.circle !== move.circle)
      return tracks[current.circle][current.cell - 1];
    return move && tracks[move.circle][move.path[move.path.length - 1]! - 1];
  });
  // S04. Перегляд іншого кола ніколи не змінює позицію учасника.
  private readonly preview = linkedSignal({
    source: this.ownCircle,
    computation: (): Circle | null => null,
  });
  protected readonly route = computed(() => this.preview() ?? this.ownCircle());
  protected readonly groups = computed(() => {
    const groups = new Map<BoardCell, Participant[]>();
    for (const player of this.game().participants) {
      const pos = player.position;
      if (!pos) continue;
      const cell = tracks[pos.circle][pos.cell - 1];
      if (!cell) continue;
      const group = groups.get(cell) ?? [];
      group.push(player);
      groups.set(cell, group);
    }
    return groups;
  });
  protected color(player: Participant) {
    return colors[(player.position?.seat ?? 1) - 1];
  }
  protected initial(name: string) {
    return Array.from(name)[0]?.toUpperCase();
  }
  protected amount(cents: number) {
    return money.format(cents / 100);
  }
  protected cellLabel(cell: BoardCell) {
    const occupants = this.groups()
      .get(cell)
      ?.map((p) => p.name + (p.id === this.game().participantId ? ' (ви)' : ''));
    return [cell.meta, cell.name, ...(occupants ?? [])].join(' · ');
  }
  private readonly root = inject(ElementRef<HTMLElement>);
  private readonly details = viewChild<ElementRef<HTMLElement>>('details');
  private readonly tabs = viewChild.required<ElementRef<HTMLElement>>('tabs');
  private activeButton?: HTMLButtonElement;
  private frame = 0;
  constructor() {
    inject(DestroyRef).onDestroy(() => {
      if (this.frame) cancelAnimationFrame(this.frame);
    });
  }
  protected switchTo(circle: Circle) {
    if (this.route() === circle) return;
    this.selected.set(null);
    this.preview.set(circle);
    if (this.root.nativeElement.getBoundingClientRect().top < 0)
      this.root.nativeElement.scrollIntoView({ block: 'start' });
  }
  protected select(cell: BoardCell, button: HTMLButtonElement) {
    if (this.selected() === cell) {
      this.close();
      return;
    }
    this.activeButton = button;
    this.preview.set(cell.circle);
    this.selected.set(cell);
    this.reveal();
  }
  protected close() {
    if (!this.selected()) return;
    this.selected.set(null);
    this.activeButton?.focus({ preventScroll: true });
  }
  protected escape(event: Event) {
    // Escape у модальному вікні закриває тільки панель, залишаючи вибір E02.
    if (!(event.target instanceof Element && event.target.closest('dialog'))) this.close();
  }
  // E02. Після зміни кількості колонок повертаємо вибір над нижньою довідкою.
  protected reveal() {
    if (!this.selected()) return;
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => {
      const panel = this.details()?.nativeElement;
      if (!panel || !this.activeButton) return;
      const tabs = this.tabs().nativeElement;
      if (!tabs.offsetHeight) {
        panel.scrollIntoView({ block: 'nearest' });
        return;
      }
      const cell = this.activeButton.getBoundingClientRect();
      const bottom = panel.getBoundingClientRect().top - 6;
      const top = tabs.offsetHeight + 6;
      if (cell.bottom > bottom) window.scrollBy(0, cell.bottom - bottom);
      else if (cell.top < top) window.scrollBy(0, cell.top - top);
    });
  }
}
