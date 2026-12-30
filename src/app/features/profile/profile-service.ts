import { HttpClient } from '@angular/common/http';
import { inject, Injectable, signal } from '@angular/core';
import { map, switchMap, tap } from 'rxjs';
import type { GuestProfile } from '../../../contracts/profile';

const endpoint = '/api/profile';
const options = { headers: { 'X-EMW-Profile': '1' }, timeout: 10000 };

@Injectable({ providedIn: 'root' })
export class ProfileService {
  private readonly http = inject(HttpClient);
  readonly storageError = signal(false);

  load() {
    return this.http
      .get<GuestProfile | null>(endpoint, { timeout: options.timeout })
      .pipe(tap((profile) => this.remember(profile)));
  }

  create(nickname: string) {
    return this.http.post<GuestProfile>(endpoint, { nickname }, options).pipe(
      // E05. Браузер може не прийняти cookie. Перевіряємо відновлення до показу успіху.
      switchMap((created) =>
        this.load().pipe(map((current) => (current?.id === created.id ? current : null))),
      ),
    );
  }

  rename(nickname: string) {
    return this.http
      .patch<GuestProfile>(endpoint, { nickname }, options)
      .pipe(tap((profile) => this.remember(profile)));
  }

  private remember(profile: GuestProfile | null) {
    // E05. Локальна копія містить лише ім’я. Права й ID завжди отримуємо із сервера.
    try {
      if (profile) localStorage.setItem('emw.nickname', profile.nickname);
      else localStorage.removeItem('emw.nickname');
      this.storageError.set(false);
    } catch {
      this.storageError.set(true);
    }
  }
}
