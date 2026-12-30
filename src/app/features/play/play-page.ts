import {
  afterNextRender,
  Component,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  input,
  OnChanges,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { finalize, of, Subject, switchMap, takeUntil } from 'rxjs';
import type { EntryRequest } from '../../../contracts/game-entry';
import { GameService } from '../game/game-service';
import { PlayActions } from './play-actions';
import { ProfileService } from '../profile/profile-service';

@Component({
  selector: 'emw-play-page',
  imports: [PlayActions, ReactiveFormsModule, RouterLink],
  templateUrl: './play-page.html',
  styleUrl: './play-page.scss',
})
export class PlayPage implements OnChanges {
  // F01 / F02. Повторений або невідомий параметр не вибирає форму.
  readonly mode = input<unknown>();
  private readonly games = inject(GameService);
  private readonly profiles = inject(ProfileService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly modeChanged = new Subject<void>();
  protected readonly busy = signal(false);
  protected readonly known = signal(false);
  private actionId = '';
  protected readonly levels = [
    {
      value: 'low',
      label: 'Низька',
      hint: 'Боти обережніше витрачають кошти й рідше купують акції.',
    },
    {
      value: 'medium',
      label: 'Середня',
      hint: 'Боти активно укладають угоди та інвестують з огляду на баланс.',
    },
    { value: 'high', label: 'Висока', hint: 'Боти частіше ризикують і готові до більших втрат.' },
  ] as const;

  protected readonly form = new FormGroup({
    nickname: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.pattern(/\S/)],
    }),
    code: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.pattern(/^#?[0-9]{6}$/)],
    }),
    level: new FormControl('', { nonNullable: true, validators: Validators.required }),
  });
  protected readonly fields = this.form.controls;
  protected readonly result = signal('');
  protected attempted = false;

  private readonly nicknameInput =
    viewChild.required<ElementRef<HTMLInputElement>>('nicknameInput');
  private readonly modeField =
    viewChild.required<ElementRef<HTMLInputElement | HTMLSelectElement>>('modeField');

  constructor() {
    this.form.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => {
      this.result.set('');
      this.actionId = '';
    });
    // E03. Пізня відповідь профілю не має перезаписати вже введений нікнейм.
    this.profiles
      .load()
      .pipe(takeUntilDestroyed())
      .subscribe({
        next: (profile) => {
          const field = this.fields.nickname;
          if (profile && !this.busy()) {
            if (field.pristine && !field.value) field.setValue(profile.nickname);
            this.known.set(field.value === profile.nickname);
          }
        },
        error: () => {
          this.result.set('Не вдалося завантажити профіль. Повторимо перевірку під час входу.');
        },
      });
  }

  ngOnChanges(): void {
    this.modeChanged.next();
    // На спільній сторінці зберігаємо нікнейм, а неактивне поле виключаємо з перевірки.
    this.attempted = false;
    this.form.reset({
      nickname: this.fields.nickname.value,
      code: { value: '', disabled: this.mode() !== 'join' },
      level: { value: '', disabled: this.mode() !== 'create' },
    });
  }

  protected get selectedLevel() {
    return this.levels.find((level) => level.value === this.fields.level.value);
  }

  protected check(): void {
    if (this.busy()) return;
    this.attempted = true;

    if (this.fields.nickname.invalid) {
      this.nicknameInput().nativeElement.focus();
      return;
    }

    const level = this.selectedLevel;
    if (
      (this.mode() === 'join' && this.fields.code.invalid) ||
      (this.mode() === 'create' && !level)
    ) {
      this.modeField().nativeElement.focus();
      return;
    }
    const actionId = (this.actionId ||= crypto.randomUUID());
    const intent: EntryRequest =
      level && this.mode() === 'create'
        ? { mode: 'create', actionId, level: level.value }
        : { mode: 'join', actionId, code: this.fields.code.value.replace(/^#/, '') };
    this.result.set('');
    this.busy.set(true);
    const nickname = this.fields.nickname.value.trim();
    // E03. Перевіряємо cookie ще раз після можливого входу в іншій вкладці.
    this.profiles
      .load()
      .pipe(
        switchMap((profile) => (profile ? of(profile) : this.profiles.create(nickname))),
        switchMap((profile) => {
          if (!profile) return of(null);
          this.known.set(true);
          this.fields.nickname.setValue(profile.nickname, { emitEvent: false });
          return this.games.enter(intent);
        }),
        takeUntil(this.modeChanged),
        takeUntilDestroyed(this.destroyRef),
        finalize(() => this.busy.set(false)),
      )
      .subscribe({
        next: (reply) => {
          if (!reply) {
            this.result.set('Дозвольте cookie сайту й повторіть спробу.');
            return;
          }
          switch (reply.status) {
            case 'open':
              void this.router.navigate(['/games', reply.session]);
              break;
            case 'denied':
              void this.router.navigateByUrl('/404');
              break;
            case 'missing':
              this.fields.code.setErrors({ notFound: true });
              afterNextRender(
                () => {
                  if (this.fields.code.hasError('notFound')) this.modeField().nativeElement.focus();
                },
                { injector: this.injector },
              );
              break;
            case 'full':
              this.result.set('У партії немає вільних місць');
              break;
            case 'limit':
              this.result.set(
                'У вас уже є три незавершені партії. Продовжте одну з них у профілі.',
              );
              break;
          }
        },
        error: (error: HttpErrorResponse) => {
          this.result.set(
            [400, 413].includes(error.status)
              ? 'Перевірте нікнейм і дані форми.'
              : 'Не вдалося підтвердити вхід. Спробуйте ще раз.',
          );
        },
      });
  }
}
