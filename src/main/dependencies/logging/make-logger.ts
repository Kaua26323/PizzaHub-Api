import type { Logger } from '@/application/services/logger';
import { ConsoleJsonLogger } from '@/infrastructure/logging/console-json-logger';

export function makeLogger(): Logger {
  return new ConsoleJsonLogger();
}
