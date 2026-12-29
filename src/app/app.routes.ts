import { Route, Routes } from '@angular/router';
import { HomePage } from './features/home/home-page';
import { PlayPage } from './features/play/play-page';
import { RoutePage } from './route-page';

// E03 / E05. Сегмент сесії залишається рядком. Адреса не підтверджує участі.
const game: Route = {
  title: 'Гра · Бізнес монополія',
  data: { description: 'Доступ до партії для її учасників.' },
  loadComponent: () => import('./features/game/game-page').then((m) => m.GamePage),
};

export const routes: Routes = [
  {
    path: '',
    pathMatch: 'full',
    component: HomePage,
    title: 'Бізнес монополія — економічна гра онлайн',
    data: {
      description:
        'Економічна гра для 2–6 учасників. Купуйте акції, очолюйте компанії та змагайтеся за посаду генерального директора.',
      indexable: true,
    },
  },
  {
    path: 'rules',
    component: RoutePage,
    title: 'Правила гри · Бізнес монополія',
    data: {
      heading: 'Правила гри',
      description:
        'Почніть із внутрішнього кола. Після п’яти успішних угод ви зможете перейти на зовнішнє коло, якщо маєте кошти й не маєте боргу.',
      indexable: true,
    },
  },
  {
    path: 'play',
    component: PlayPage,
    title: 'Створення та приєднання · Бізнес монополія',
    data: {
      description: 'Створення партії та приєднання за шестизначним кодом поки недоступні.',
    },
  },
  {
    path: 'profile',
    component: RoutePage,
    title: 'Особисті дані · Бізнес монополія',
    data: {
      heading: 'Особисті дані',
      description: 'Тут будуть ваш нікнейм, історія партій і статистика.',
    },
  },
  { path: 'games', pathMatch: 'full', ...game },
  { path: 'games/:session', ...game },
  {
    path: '**',
    component: RoutePage,
    title: '404 · Сторінку не знайдено · Бізнес монополія',
    data: {
      heading: '404 · Сторінку не знайдено',
      description: 'Перевірте адресу або поверніться на головну.',
    },
  },
];
