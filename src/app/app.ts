import { Component } from '@angular/core';
import { RouterLink, RouterOutlet } from '@angular/router';
import { SiteMenu } from './layout/site-menu/site-menu';

@Component({
  selector: 'emw-root',
  imports: [RouterLink, RouterOutlet, SiteMenu],
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class App {}
