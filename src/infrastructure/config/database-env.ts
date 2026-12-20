import { parseDatabaseEnv } from './database-env-schema';

export const databaseEnv = Object.freeze(parseDatabaseEnv(process.env));
