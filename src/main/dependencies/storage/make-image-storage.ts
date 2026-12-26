import { S3Client } from '@aws-sdk/client-s3';

import { env } from '@/infrastructure/config/env';
import { S3ImageStorage } from '@/infrastructure/storage/s3-image-storage';
import { LocalImageStorage } from '@/infrastructure/storage/local-image-storage';

import type { Env } from '@/infrastructure/config/env-schema';
import type { ImageStorage } from '@/application/services/image-storage';

export function makeImageStorage(config: Env = env): ImageStorage {
  if (config.IMAGE_STORAGE_PROVIDER === 's3') {
    const s3Client = new S3Client({
      region: config.AWS_REGION,
    });

    return new S3ImageStorage({
      client: s3Client,
      bucket: config.S3_BUCKET_NAME,
      prefix: config.S3_OBJECT_PREFIX,
      temporaryDirectory: config.UPLOAD_TEMP_DIRECTORY,
    });
  }

  return new LocalImageStorage({
    temporaryDirectory: config.UPLOAD_TEMP_DIRECTORY,
    permanentDirectory: config.UPLOAD_DIRECTORY,
  });
}
