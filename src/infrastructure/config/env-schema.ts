import { z } from 'zod';
import { databaseEnvSchema } from './database-env-schema';

function blankToUndefined<T extends z.ZodType>(schema: T) {
  return z.preprocess((value) => {
    if (typeof value === 'string' && value.trim() === '') {
      return undefined;
    }

    return value;
  }, schema);
}

const awsRegionSchema = z
  .string()
  .trim()
  .regex(/^[a-z]{2}(-[a-z]+)+-\d+$/, 'AWS_REGION must be a valid AWS region');

const s3BucketNameSchema = z
  .string()
  .trim()
  .regex(
    /^[a-z0-9](?:[a-z0-9.-]{1,61}[a-z0-9])$/,
    'S3_BUCKET_NAME must be a valid S3 bucket name',
  )
  .refine(
    (value) => !value.includes('..') && !/^\d+\.\d+\.\d+\.\d+$/.test(value),
    'S3_BUCKET_NAME must be a valid S3 bucket name',
  );

const s3ObjectPrefixSchema = z
  .string()
  .trim()
  .min(1, 'S3_OBJECT_PREFIX cannot be blank')
  .refine(
    (value) =>
      !value.startsWith('/') &&
      !value.includes('\\') &&
      !value.includes('//') &&
      !/\s/.test(value) &&
      !value.split('/').some((segment) => segment === '.' || segment === '..'),
    'S3_OBJECT_PREFIX must be a safe relative key prefix without leading slashes or traversal segments',
  )
  .transform((value) => (value.endsWith('/') ? value : `${value}/`));

const envSchema = z
  .object({
    ...databaseEnvSchema.shape,

    NODE_ENV: z.enum(['development', 'test', 'production']),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),

    WEB_ORIGIN: z.url({
      protocol: /^https?$/,
      error: 'WEB_ORIGIN must be a valid HTTP/HTTPS URL',
    }),

    JWT_ISSUER: z.string().trim().min(1, 'JWT_ISSUER is required'),
    JWT_AUDIENCE: z.string().trim().min(1, 'JWT_AUDIENCE is required'),

    ACCESS_TOKEN_TTL_SECONDS: z.coerce
      .number()
      .int()
      .positive()
      .max(900, 'ACCESS_TOKEN_TTL_SECONDS cannot exceed 15 minutes')
      .default(900),
    REFRESH_TOKEN_TTL_SECONDS: z.coerce
      .number()
      .int()
      .positive()
      .max(604800, 'REFRESH_TOKEN_TTL_SECONDS cannot exceed 7 days')
      .default(604800),
    JWT_ACCESS_SECRET: z
      .string()
      .min(32, 'JWT_ACCESS_SECRET must be at least 32 characters long'),

    IMAGE_STORAGE_PROVIDER: blankToUndefined(z.enum(['local', 's3']).default('local')),
    UPLOAD_DIRECTORY: z
      .string()
      .trim()
      .min(1, 'UPLOAD_DIRECTORY is required')
      .default('uploads/products'),
    UPLOAD_TEMP_DIRECTORY: z
      .string()
      .trim()
      .min(1, 'UPLOAD_TEMP_DIRECTORY is required')
      .default('uploads/tmp/products'),
    MAX_UPLOAD_SIZE: z.coerce
      .number()
      .int()
      .positive()
      .max(5_242_880, 'MAX_UPLOAD_SIZE cannot exceed 5 MiB')
      .default(5_242_880),

    AWS_REGION: blankToUndefined(awsRegionSchema.optional()),
    S3_BUCKET_NAME: blankToUndefined(s3BucketNameSchema.optional()),
    S3_OBJECT_PREFIX: blankToUndefined(s3ObjectPrefixSchema.optional()),
  })
  .transform((data, ctx) => {
    if (data.IMAGE_STORAGE_PROVIDER === 'local') {
      return {
        ...data,
        IMAGE_STORAGE_PROVIDER: data.IMAGE_STORAGE_PROVIDER,
      };
    }

    if (!data.AWS_REGION) {
      ctx.addIssue({
        code: 'custom',
        path: ['AWS_REGION'],
        message: 'AWS_REGION is required when IMAGE_STORAGE_PROVIDER is s3',
      });
    }

    if (!data.S3_BUCKET_NAME) {
      ctx.addIssue({
        code: 'custom',
        path: ['S3_BUCKET_NAME'],
        message: 'S3_BUCKET_NAME is required when IMAGE_STORAGE_PROVIDER is s3',
      });
    }

    if (!data.S3_OBJECT_PREFIX) {
      ctx.addIssue({
        code: 'custom',
        path: ['S3_OBJECT_PREFIX'],
        message: 'S3_OBJECT_PREFIX is required when IMAGE_STORAGE_PROVIDER is s3',
      });
    }

    if (!data.AWS_REGION || !data.S3_BUCKET_NAME || !data.S3_OBJECT_PREFIX) {
      return z.NEVER;
    }

    return {
      ...data,
      IMAGE_STORAGE_PROVIDER: data.IMAGE_STORAGE_PROVIDER,
      AWS_REGION: data.AWS_REGION,
      S3_BUCKET_NAME: data.S3_BUCKET_NAME,
      S3_OBJECT_PREFIX: data.S3_OBJECT_PREFIX,
    };
  });

export type Env = z.infer<typeof envSchema>;

export function parseEnv(source: NodeJS.ProcessEnv): Env {
  const result = envSchema.safeParse(source);

  if (!result.success) {
    console.error(z.prettifyError(result.error));
    throw new Error('Invalid environment configuration');
  }

  return result.data;
}
