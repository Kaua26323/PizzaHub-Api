import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseEnv } from '@/infrastructure/config/env-schema';

const validEnv: NodeJS.ProcessEnv = {
  NODE_ENV: 'development',
  PORT: '3000',

  WEB_ORIGIN: 'http://localhost:5173',
  DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/pizzahub_test',

  JWT_ISSUER: 'pizzahub_api',
  JWT_AUDIENCE: 'pizzahub_web',
  JWT_ACCESS_SECRET: 'a'.repeat(32),

  ACCESS_TOKEN_TTL_SECONDS: '900',
  REFRESH_TOKEN_TTL_SECONDS: '604800',

  MAX_UPLOAD_SIZE: '5242880',
  UPLOAD_DIRECTORY: 'uploads/products',
  UPLOAD_TEMP_DIRECTORY: 'uploads/tmp/products',
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Environments (Unit)', () => {
  it('should parse a valid local environment without AWS variables', () => {
    const result = parseEnv(validEnv);

    expect(result).toEqual({
      NODE_ENV: 'development',
      PORT: 3000,

      WEB_ORIGIN: 'http://localhost:5173',
      DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/pizzahub_test',

      JWT_ISSUER: 'pizzahub_api',
      JWT_AUDIENCE: 'pizzahub_web',
      JWT_ACCESS_SECRET: 'a'.repeat(32),

      ACCESS_TOKEN_TTL_SECONDS: 900,
      REFRESH_TOKEN_TTL_SECONDS: 604800,

      IMAGE_STORAGE_PROVIDER: 'local',
      MAX_UPLOAD_SIZE: 5_242_880,
      UPLOAD_DIRECTORY: 'uploads/products',
      UPLOAD_TEMP_DIRECTORY: 'uploads/tmp/products',

      AWS_REGION: undefined,
      S3_BUCKET_NAME: undefined,
      S3_OBJECT_PREFIX: undefined,
    });
  });

  it('should allow blank provider and AWS variables in local mode', () => {
    const result = parseEnv({
      ...validEnv,
      IMAGE_STORAGE_PROVIDER: '   ',
      AWS_REGION: '   ',
      S3_BUCKET_NAME: '',
      S3_OBJECT_PREFIX: '   ',
    });

    expect(result.IMAGE_STORAGE_PROVIDER).toBe('local');
    expect(result.AWS_REGION).toBeUndefined();
    expect(result.S3_BUCKET_NAME).toBeUndefined();
    expect(result.S3_OBJECT_PREFIX).toBeUndefined();
  });

  it('should parse a valid s3 environment, narrow S3 types, and normalize S3_OBJECT_PREFIX', () => {
    const result = parseEnv({
      ...validEnv,
      NODE_ENV: 'production',
      IMAGE_STORAGE_PROVIDER: 's3',
      AWS_REGION: ' us-east-2 ',
      S3_BUCKET_NAME: ' pizzahub-api-images-bucket ',
      S3_OBJECT_PREFIX: ' products/catalog ',
    });

    expect(result.IMAGE_STORAGE_PROVIDER).toBe('s3');

    if (result.IMAGE_STORAGE_PROVIDER !== 's3') {
      throw new Error('Expected s3 image storage provider');
    }

    const region: string = result.AWS_REGION;
    const bucketName: string = result.S3_BUCKET_NAME;
    const objectPrefix: string = result.S3_OBJECT_PREFIX;

    expect(region).toBe('us-east-2');
    expect(bucketName).toBe('pizzahub-api-images-bucket');
    expect(objectPrefix).toBe('products/catalog/');
  });

  it('should preserve an existing trailing slash in S3_OBJECT_PREFIX', () => {
    const result = parseEnv({
      ...validEnv,
      IMAGE_STORAGE_PROVIDER: 's3',
      AWS_REGION: 'us-east-2',
      S3_BUCKET_NAME: 'pizzahub-api-images-bucket',
      S3_OBJECT_PREFIX: 'products/',
    });

    expect(result.S3_OBJECT_PREFIX).toBe('products/');
  });

  it('should coerce numeric strings to numbers', () => {
    const result = parseEnv({
      ...validEnv,
      PORT: '8000',
      MAX_UPLOAD_SIZE: '2000',
      ACCESS_TOKEN_TTL_SECONDS: '900',
      REFRESH_TOKEN_TTL_SECONDS: '5000',
    });

    expect(result.PORT).toBe(8000);
    expect(result.MAX_UPLOAD_SIZE).toBe(2000);
    expect(result.ACCESS_TOKEN_TTL_SECONDS).toBe(900);
    expect(result.REFRESH_TOKEN_TTL_SECONDS).toBe(5000);
  });

  it('should apply default values', () => {
    const result = parseEnv({
      ...validEnv,
      PORT: undefined,
      MAX_UPLOAD_SIZE: undefined,
      IMAGE_STORAGE_PROVIDER: undefined,
      UPLOAD_DIRECTORY: undefined,
      UPLOAD_TEMP_DIRECTORY: undefined,
      S3_OBJECT_PREFIX: undefined,
      ACCESS_TOKEN_TTL_SECONDS: undefined,
      REFRESH_TOKEN_TTL_SECONDS: undefined,
    });

    expect(result.PORT).toBe(3000);
    expect(result.MAX_UPLOAD_SIZE).toBe(5_242_880);
    expect(result.IMAGE_STORAGE_PROVIDER).toBe('local');
    expect(result.ACCESS_TOKEN_TTL_SECONDS).toBe(900);
    expect(result.REFRESH_TOKEN_TTL_SECONDS).toBe(604800);
    expect(result.UPLOAD_DIRECTORY).toBe('uploads/products');
    expect(result.UPLOAD_TEMP_DIRECTORY).toBe('uploads/tmp/products');
    expect(result.S3_OBJECT_PREFIX).toBeUndefined();
  });

  it('should trim string values', () => {
    const result = parseEnv({
      ...validEnv,
      UPLOAD_DIRECTORY: ' uploads/products ',
      UPLOAD_TEMP_DIRECTORY: ' uploads/tmp/products ',
      JWT_ISSUER: ' pizzahub_api ',
      JWT_AUDIENCE: ' pizzahub_web ',
    });

    expect(result.JWT_ISSUER).toBe('pizzahub_api');
    expect(result.JWT_AUDIENCE).toBe('pizzahub_web');
    expect(result.UPLOAD_DIRECTORY).toBe('uploads/products');
    expect(result.UPLOAD_TEMP_DIRECTORY).toBe('uploads/tmp/products');
  });

  it('should report all missing S3 variables simultaneously when IMAGE_STORAGE_PROVIDER is s3', () => {
    const consoleErrorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    expect(() =>
      parseEnv({
        ...validEnv,
        IMAGE_STORAGE_PROVIDER: 's3',
      }),
    ).toThrow('Invalid environment configuration');

    expect(consoleErrorSpy).toHaveBeenCalledOnce();

    const output = String(consoleErrorSpy.mock.calls[0]?.[0] ?? '');

    expect(output).toContain('AWS_REGION is required when IMAGE_STORAGE_PROVIDER is s3');
    expect(output).toContain(
      'S3_BUCKET_NAME is required when IMAGE_STORAGE_PROVIDER is s3',
    );
    expect(output).toContain(
      'S3_OBJECT_PREFIX is required when IMAGE_STORAGE_PROVIDER is s3',
    );
  });

  it.each([
    {
      description: 'NODE_ENV is invalid',
      override: {
        NODE_ENV: 'staging',
      },
      expectedError: 'NODE_ENV',
    },
    {
      description: 'PORT is smaller than 1',
      override: {
        PORT: '0',
      },
      expectedError: 'PORT',
    },
    {
      description: 'PORT is greater than 65535',
      override: {
        PORT: '65536',
      },
      expectedError: 'PORT',
    },
    {
      description: 'WEB_ORIGIN uses an invalid protocol',
      override: {
        WEB_ORIGIN: 'ftp://localhost:5173',
      },
      expectedError: 'WEB_ORIGIN must be a valid HTTP/HTTPS URL',
    },
    {
      description: 'DATABASE_URL uses a non-PostgreSQL protocol',
      override: {
        DATABASE_URL: 'mysql://root:password@localhost/database',
      },
      expectedError: 'DATABASE_URL',
    },
    {
      description: 'JWT_ISSUER is blank',
      override: {
        JWT_ISSUER: '   ',
      },
      expectedError: 'JWT_ISSUER is required',
    },
    {
      description: 'JWT_AUDIENCE is blank',
      override: {
        JWT_AUDIENCE: '   ',
      },
      expectedError: 'JWT_AUDIENCE is required',
    },
    {
      description: 'access-token TTL is zero',
      override: {
        ACCESS_TOKEN_TTL_SECONDS: '0',
      },
      expectedError: 'ACCESS_TOKEN_TTL_SECONDS',
    },
    {
      description: 'access-token TTL exceeds 15 minutes',
      override: {
        ACCESS_TOKEN_TTL_SECONDS: '901',
      },
      expectedError: 'ACCESS_TOKEN_TTL_SECONDS cannot exceed 15 minutes',
    },
    {
      description: 'refresh-token TTL exceeds 7 days',
      override: {
        REFRESH_TOKEN_TTL_SECONDS: '604801',
      },
      expectedError: 'REFRESH_TOKEN_TTL_SECONDS cannot exceed 7 days',
    },
    {
      description: 'refresh-token TTL is negative',
      override: {
        REFRESH_TOKEN_TTL_SECONDS: '-1',
      },
      expectedError: 'REFRESH_TOKEN_TTL_SECONDS',
    },
    {
      description: 'JWT secret is too short',
      override: {
        JWT_ACCESS_SECRET: 'a'.repeat(31),
      },
      expectedError: 'JWT_ACCESS_SECRET must be at least 32 characters long',
    },
    {
      description: 'upload directory is blank',
      override: {
        UPLOAD_DIRECTORY: '   ',
      },
      expectedError: 'UPLOAD_DIRECTORY is required',
    },
    {
      description: 'temporary upload directory is blank',
      override: {
        UPLOAD_TEMP_DIRECTORY: '   ',
      },
      expectedError: 'UPLOAD_TEMP_DIRECTORY is required',
    },
    {
      description: 'maximum upload size is exceeded',
      override: {
        MAX_UPLOAD_SIZE: String(5_242_881),
      },
      expectedError: 'MAX_UPLOAD_SIZE cannot exceed 5 MiB',
    },
    {
      description: 'IMAGE_STORAGE_PROVIDER is invalid',
      override: {
        IMAGE_STORAGE_PROVIDER: 'gcs',
      },
      expectedError: 'IMAGE_STORAGE_PROVIDER',
    },
    {
      description: 'IMAGE_STORAGE_PROVIDER is s3 without AWS_REGION',
      override: {
        IMAGE_STORAGE_PROVIDER: 's3',
        S3_BUCKET_NAME: 'pizzahub-api-images-bucket',
        S3_OBJECT_PREFIX: 'products/',
      },
      expectedError: 'AWS_REGION is required when IMAGE_STORAGE_PROVIDER is s3',
    },
    {
      description: 'IMAGE_STORAGE_PROVIDER is s3 with blank AWS_REGION',
      override: {
        IMAGE_STORAGE_PROVIDER: 's3',
        AWS_REGION: '   ',
        S3_BUCKET_NAME: 'pizzahub-api-images-bucket',
        S3_OBJECT_PREFIX: 'products/',
      },
      expectedError: 'AWS_REGION is required when IMAGE_STORAGE_PROVIDER is s3',
    },
    {
      description: 'IMAGE_STORAGE_PROVIDER is s3 without S3_BUCKET_NAME',
      override: {
        IMAGE_STORAGE_PROVIDER: 's3',
        AWS_REGION: 'us-east-2',
        S3_OBJECT_PREFIX: 'products/',
      },
      expectedError: 'S3_BUCKET_NAME is required when IMAGE_STORAGE_PROVIDER is s3',
    },
    {
      description: 'IMAGE_STORAGE_PROVIDER is s3 with blank S3_BUCKET_NAME',
      override: {
        IMAGE_STORAGE_PROVIDER: 's3',
        AWS_REGION: 'us-east-2',
        S3_BUCKET_NAME: '   ',
        S3_OBJECT_PREFIX: 'products/',
      },
      expectedError: 'S3_BUCKET_NAME is required when IMAGE_STORAGE_PROVIDER is s3',
    },
    {
      description: 'IMAGE_STORAGE_PROVIDER is s3 without S3_OBJECT_PREFIX',
      override: {
        IMAGE_STORAGE_PROVIDER: 's3',
        AWS_REGION: 'us-east-2',
        S3_BUCKET_NAME: 'pizzahub-api-images-bucket',
      },
      expectedError: 'S3_OBJECT_PREFIX is required when IMAGE_STORAGE_PROVIDER is s3',
    },
    {
      description: 'IMAGE_STORAGE_PROVIDER is s3 with blank S3_OBJECT_PREFIX',
      override: {
        IMAGE_STORAGE_PROVIDER: 's3',
        AWS_REGION: 'us-east-2',
        S3_BUCKET_NAME: 'pizzahub-api-images-bucket',
        S3_OBJECT_PREFIX: '   ',
      },
      expectedError: 'S3_OBJECT_PREFIX is required when IMAGE_STORAGE_PROVIDER is s3',
    },
    {
      description: 'AWS_REGION has an invalid format in local mode',
      override: {
        AWS_REGION: 'US_EAST_2',
      },
      expectedError: 'AWS_REGION must be a valid AWS region',
    },
    {
      description: 'AWS_REGION has an invalid format in s3 mode',
      override: {
        IMAGE_STORAGE_PROVIDER: 's3',
        AWS_REGION: 'US_EAST_2',
        S3_BUCKET_NAME: 'pizzahub-api-images-bucket',
        S3_OBJECT_PREFIX: 'products/',
      },
      expectedError: 'AWS_REGION must be a valid AWS region',
    },
    {
      description: 'S3_BUCKET_NAME contains uppercase characters in local mode',
      override: {
        S3_BUCKET_NAME: 'PizzaHub-Bucket',
      },
      expectedError: 'S3_BUCKET_NAME must be a valid S3 bucket name',
    },
    {
      description: 'S3_BUCKET_NAME contains uppercase characters in s3 mode',
      override: {
        IMAGE_STORAGE_PROVIDER: 's3',
        AWS_REGION: 'us-east-2',
        S3_BUCKET_NAME: 'PizzaHub-Bucket',
        S3_OBJECT_PREFIX: 'products/',
      },
      expectedError: 'S3_BUCKET_NAME must be a valid S3 bucket name',
    },
    {
      description: 'S3_BUCKET_NAME contains consecutive dots',
      override: {
        IMAGE_STORAGE_PROVIDER: 's3',
        AWS_REGION: 'us-east-2',
        S3_BUCKET_NAME: 'pizzahub..bucket',
        S3_OBJECT_PREFIX: 'products/',
      },
      expectedError: 'S3_BUCKET_NAME must be a valid S3 bucket name',
    },
    {
      description: 'S3_BUCKET_NAME is formatted like an IPv4 address',
      override: {
        IMAGE_STORAGE_PROVIDER: 's3',
        AWS_REGION: 'us-east-2',
        S3_BUCKET_NAME: '192.168.1.1',
        S3_OBJECT_PREFIX: 'products/',
      },
      expectedError: 'S3_BUCKET_NAME must be a valid S3 bucket name',
    },
    {
      description: 'S3_OBJECT_PREFIX starts with a slash',
      override: {
        S3_OBJECT_PREFIX: '/products/',
      },
      expectedError:
        'S3_OBJECT_PREFIX must be a safe relative key prefix without leading slashes or traversal segments',
    },
    {
      description: 'S3_OBJECT_PREFIX contains dot traversal segment',
      override: {
        S3_OBJECT_PREFIX: './products/',
      },
      expectedError:
        'S3_OBJECT_PREFIX must be a safe relative key prefix without leading slashes or traversal segments',
    },
    {
      description: 'S3_OBJECT_PREFIX contains path traversal segments',
      override: {
        S3_OBJECT_PREFIX: 'products/../secret/',
      },
      expectedError:
        'S3_OBJECT_PREFIX must be a safe relative key prefix without leading slashes or traversal segments',
    },
    {
      description: 'S3_OBJECT_PREFIX contains consecutive slashes',
      override: {
        S3_OBJECT_PREFIX: 'products//nested/',
      },
      expectedError:
        'S3_OBJECT_PREFIX must be a safe relative key prefix without leading slashes or traversal segments',
    },
    {
      description: 'S3_OBJECT_PREFIX contains a backslash',
      override: {
        S3_OBJECT_PREFIX: 'products\\nested',
      },
      expectedError:
        'S3_OBJECT_PREFIX must be a safe relative key prefix without leading slashes or traversal segments',
    },
    {
      description: 'S3_OBJECT_PREFIX contains whitespace',
      override: {
        S3_OBJECT_PREFIX: 'products catalog',
      },
      expectedError:
        'S3_OBJECT_PREFIX must be a safe relative key prefix without leading slashes or traversal segments',
    },
  ])('should throw an error when $description', ({ override, expectedError }) => {
    const consoleErrorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    expect(() =>
      parseEnv({
        ...validEnv,
        ...override,
      }),
    ).toThrow('Invalid environment configuration');

    expect(consoleErrorSpy).toHaveBeenCalledOnce();
    expect(String(consoleErrorSpy.mock.calls[0]?.[0] ?? '')).toContain(expectedError);
  });
});
