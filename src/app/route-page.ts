import { Component, input } from '@angular/core';

// DEV-05. Мінімальний вміст маршруту до реалізації окремих екранів.
@Component({
  selector: 'emw-route-page',
  template: `
    <h1>{{ heading() }}</h1>
    <p>{{ description() }}</p>
  `,
})
export class RoutePage {
  readonly heading = input.required<string>();
  readonly description = input.required<string>();
}
