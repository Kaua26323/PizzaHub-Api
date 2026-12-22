import { env } from '@/infrastructure/config/env';
import type { ImageStorage } from '@/application/services/image-storage';
import { LocalImageStorage } from '@/infrastructure/storage/local-image-storage';

export function makeImageStorage(): ImageStorage {
  const imageStorageProvider = new LocalImageStorage({
    temporaryDirectory: env.UPLOAD_TEMP_DIRECTORY,
    permanentDirectory: env.UPLOAD_DIRECTORY,
  });

  return imageStorageProvider;
}
