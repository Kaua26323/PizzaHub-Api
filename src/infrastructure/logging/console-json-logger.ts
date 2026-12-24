import type { LogContext, Logger } from '@/application/services/logger';

class ConsoleJsonLogger implements Logger {
  error(event: string, context: LogContext): void {
    try {
      console.error(
        JSON.stringify({
          timestamp: new Date().toISOString(),
          level: 'error',
          event,
          context,
        }),
      );
    } catch {
      console.error(
        JSON.stringify({
          timestamp: new Date().toISOString(),
          level: 'error',
          event,
          serializationError: true,
        }),
      );
    }
  }
}

export { ConsoleJsonLogger };
