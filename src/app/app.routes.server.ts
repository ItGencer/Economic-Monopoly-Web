import { RenderMode, ServerRoute } from '@angular/ssr';

// E05. Спільний HTML клієнтських маршрутів не містить даних сесії.
const client = {
  renderMode: RenderMode.Client,
  headers: { 'X-Robots-Tag': 'noindex' },
} as const;

export const serverRoutes: ServerRoute[] = [
  { path: '', renderMode: RenderMode.Prerender },
  { path: 'rules', renderMode: RenderMode.Prerender },
  { path: 'play', ...client },
  { path: 'profile', ...client },
  { path: 'games', ...client },
  { path: 'games/:session', ...client },
  { path: '**', renderMode: RenderMode.Server, status: 404 },
];
