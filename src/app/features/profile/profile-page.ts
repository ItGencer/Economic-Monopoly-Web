import { HttpErrorResponse } from '@angular/common/http';
import {
  afterNextRender,
  Component,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import type { GuestProfile } from '../../../contracts/profile';
import { ProfileService } from './profile-service';
import { AvailableGames } from '../home/available-games';

@Component({
  selector: 'emw-profile-page',
  imports: [ReactiveFormsModule, RouterLink, AvailableGames],
  templateUrl: './profile-page.html',
  styleUrl: './profile-page.scss',
})
export class ProfilePage {
  private readonly api = inject(ProfileService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly focusTarget = viewChild<ElementRef<HTMLElement>>('focusTarget');

  protected readonly profile = signal<GuestProfile | null>(null);
  protected readonly storageError = this.api.storageError;
  protected readonly mode = signal<'loading' | 'retry' | 'view' | 'edit'>('loading');
  protected readonly nickname = new FormControl('', {
    nonNullable: true,
    validators: [Validators.required, Validators.pattern(/\S/)],
  });
  protected readonly form = new FormGroup({ nickname: this.nickname });
  protected readonly saving = signal(false);
  protected readonly message = signal('');
  protected readonly error = signal('');

  constructor() {
    this.load();
  }

  protected load() {
    this.mode.set('loading');
    this.error.set('');
    this.message.set('');
    this.api
      .load()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (profile) => {
          this.profile.set(profile);
          this.nickname.reset(profile?.nickname ?? '');
          this.mode.set(profile ? 'view' : 'edit');
        },
        error: () => this.retry('Не вдалося завантажити профіль. Перевірте з’єднання.'),
      });
  }

  protected edit(editing: boolean) {
    this.nickname.reset(this.profile()?.nickname ?? '');
    this.error.set('');
    this.message.set('');
    this.mode.set(editing ? 'edit' : 'view');
    this.focus();
  }

  protected save() {
    if (this.saving()) return;
    this.error.set('');
    this.message.set('');
    const nickname = this.nickname.value.trim();
    if (!nickname || this.nickname.invalid) {
      this.nickname.markAsTouched();
      this.focus();
      return;
    }
    const existing = this.profile();
    if (existing?.nickname === nickname) {
      this.edit(false);
      return;
    }

    this.saving.set(true);
    const request = existing ? this.api.rename(nickname) : this.api.create(nickname);
    request.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (profile) => {
        this.saving.set(false);
        if (!profile) {
          this.retry('Не вдалося підтвердити сесію. Дозвольте cookie для цього сайту.');
          return;
        }
        this.profile.set(profile);
        this.edit(false);
        this.message.set(existing ? 'Нікнейм змінено.' : 'Профіль створено.');
      },
      error: (err: HttpErrorResponse) => {
        this.saving.set(false);
        if (err.status === 401 || err.status === 409) {
          this.retry('Сесія змінилася. Завантажте профіль ще раз.');
        } else if (err.status === 400 || err.status === 413) {
          this.nickname.setErrors({ rejected: true });
          this.nickname.markAsTouched();
          this.focus();
        } else {
          this.error.set('Не вдалося зберегти нікнейм. Спробуйте ще раз.');
        }
      },
    });
  }

  private retry(text: string) {
    this.error.set(text);
    this.mode.set('retry');
  }

  private focus() {
    afterNextRender(() => this.focusTarget()?.nativeElement.focus(), { injector: this.injector });
  }
}
