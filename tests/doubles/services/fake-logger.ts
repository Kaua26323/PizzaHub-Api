import type { LogContext, Logger } from '@/application/services/logger';

export type RecordedLogEntry = {
  level: 'error';
  event: string;
  context: LogContext;
};

class FakeLogger implements Logger {
  public readonly errors: RecordedLogEntry[] = [];

  error(event: string, context: LogContext): void {
    this.errors.push({
      level: 'error',
      event,
      context: { ...context },
    });
  }
}

export { FakeLogger };
