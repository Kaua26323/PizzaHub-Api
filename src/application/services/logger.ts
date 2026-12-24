export type LogContext = Record<string, unknown>;

export type Logger = {
  error(event: string, context: LogContext): void;
};
