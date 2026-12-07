import { z } from 'zod';

export const databaseEnvSchema = z.object({
  DATABASE_URL: z.url({
    protocol: /^postgres(?:ql)?$/,
    error: 'DATABASE_URL must be a valid PostgreSQL URL',
  }),
});

export type DatabaseEnv = z.infer<typeof databaseEnvSchema>;

export function parseDatabaseEnv(source: NodeJS.ProcessEnv): DatabaseEnv {
  const result = databaseEnvSchema.safeParse(source);

  if (!result.success) {
    console.error(z.prettifyError(result.error));
    throw new Error('Invalid database environment configuration');
  }

  return result.data;
}
