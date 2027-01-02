import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import type { ProfileGames } from '../../../contracts/game-entry';
import type { EntryReply, EntryRequest, GameEntry, GameLink } from '../../../contracts/game-entry';

const url = '/api/games';
const options = { timeout: 10000, transferCache: false };

@Injectable({ providedIn: 'root' })
export class GameService {
  private readonly http = inject(HttpClient);
  history() {
    return this.http.get<ProfileGames>('/api/profile/games', options);
  }
  list() {
    return this.http.get<GameLink[]>(url, options);
  }
  resolve(session: string | null) {
    return this.http.get<GameEntry>(
      session === null ? url + '/latest' : url + '/' + encodeURIComponent(session) + '/entry',
      options,
    );
  }
  enter(intent: EntryRequest) {
    return this.http.post<EntryReply>(url, intent, { ...options, headers: { 'X-EMW-Game': '1' } });
  }
}
