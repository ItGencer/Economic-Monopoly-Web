import { Component } from '@angular/core';
import { PlayActions } from '../play/play-actions';
import { AvailableGames } from './available-games';

@Component({
  selector: 'emw-home-page',
  imports: [PlayActions, AvailableGames],
  templateUrl: './home-page.html',
  styleUrl: './home-page.scss',
})
export class HomePage {}
