import { Component, ElementRef, inject, input, OnChanges, signal, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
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
  protected readonly testCode = '008251';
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
    this.form.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => this.result.set(''));
    // E03. Пізня відповідь профілю не має перезаписати вже введений нікнейм.
    inject(ProfileService)
      .load()
      .pipe(takeUntilDestroyed())
      .subscribe({
        next: (profile) => {
          const field = this.fields.nickname;
          if (profile && field.pristine && !field.value) field.setValue(profile.nickname);
        },
        error: () => {
          // До DEV-14 локальна перевірка форми доступна й без сервера.
        },
      });
  }

  ngOnChanges(): void {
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
    if (this.result()) return;
    this.attempted = true;

    if (this.fields.nickname.invalid) {
      this.nicknameInput().nativeElement.focus();
      return;
    }

    // E03 / F02. До DEV-14 перевіряємо тестові дані без створення сесії чи надання доступу.
    if (this.mode() === 'join') {
      const code = this.fields.code.value.replace(/^#/, '');
      if (this.fields.code.valid && code !== this.testCode) {
        this.fields.code.setErrors({ notFound: true });
      }
      if (this.fields.code.invalid) {
        this.modeField().nativeElement.focus();
        return;
      }
      this.result.set(`Тестову партію #${code} знайдено. Вхід потребує підтвердження сервера.`);
    } else if (this.mode() === 'create') {
      const level = this.selectedLevel;
      if (!level) {
        this.modeField().nativeElement.focus();
        return;
      }
      this.result.set(
        `Налаштування перевірено. Складність ботів — ${level.label.toLowerCase()}. Партію не створено.`,
      );
    }
  }
}
