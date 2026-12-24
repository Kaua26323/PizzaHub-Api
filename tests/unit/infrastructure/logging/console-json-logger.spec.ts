import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConsoleJsonLogger } from '@/infrastructure/logging/console-json-logger';

describe('ConsoleJsonLogger', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should write a structured JSON error entry to console.error', () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const logger = new ConsoleJsonLogger();

    logger.error('PRODUCT_IMAGE_CLEANUP_FAILED', {
      operation: 'delete_product',
      phase: 'post_commit',
      imageKey: 'image.png',
      productId: 'product-id',
    });

    expect(consoleErrorSpy).toHaveBeenCalledTimes(1);

    const serialized = consoleErrorSpy.mock.calls[0]?.[0];
    expect(typeof serialized).toBe('string');

    const parsed = JSON.parse(serialized as string);
    expect(parsed).toEqual({
      timestamp: expect.any(String),
      level: 'error',
      event: 'PRODUCT_IMAGE_CLEANUP_FAILED',
      context: {
        operation: 'delete_product',
        phase: 'post_commit',
        imageKey: 'image.png',
        productId: 'product-id',
      },
    });
    expect(Number.isNaN(Date.parse(parsed.timestamp))).toBe(false);
  });

  it('should emit a fallback JSON entry without throwing when context cannot be serialized', () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const logger = new ConsoleJsonLogger();

    const circular: Record<string, unknown> = {};
    circular.self = circular;

    expect(() => logger.error('PRODUCT_IMAGE_CLEANUP_FAILED', circular)).not.toThrow();

    expect(consoleErrorSpy).toHaveBeenCalledTimes(1);

    const parsed = JSON.parse(consoleErrorSpy.mock.calls[0]?.[0] as string);
    expect(parsed).toEqual({
      timestamp: expect.any(String),
      level: 'error',
      event: 'PRODUCT_IMAGE_CLEANUP_FAILED',
      serializationError: true,
    });
    expect(Number.isNaN(Date.parse(parsed.timestamp))).toBe(false);
  });
});
