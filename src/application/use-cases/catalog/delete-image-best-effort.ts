import type { Logger } from '@/application/services/logger';
import type { ImageStorage } from '@/application/services/image-storage';

export type ProductImageCleanupOperation =
  'create_product' | 'update_product' | 'delete_product';

export type ProductImageCleanupPhase = 'rollback' | 'post_commit';

export type DeleteImageBestEffortInput = {
  imageStorage: ImageStorage;
  logger: Logger;
  imageKey: string;
  operation: ProductImageCleanupOperation;
  phase: ProductImageCleanupPhase;
  productId?: string;
};

export async function deleteImageBestEffort({
  imageStorage,
  logger,
  imageKey,
  operation,
  phase,
  productId,
}: DeleteImageBestEffortInput): Promise<void> {
  try {
    await imageStorage.delete(imageKey);
  } catch (cleanupError) {
    try {
      logger.error('PRODUCT_IMAGE_CLEANUP_FAILED', {
        operation,
        phase,
        imageKey,
        ...(productId ? { productId } : {}),
        errorName: cleanupError instanceof Error ? cleanupError.name : 'UnknownError',
        errorMessage:
          cleanupError instanceof Error ? cleanupError.message : 'Non-Error rejection',
      });
    } catch {
      // Never allow logging failures to mask the original domain/database error
      // or fail an already-committed operation.
    }
  }
}
