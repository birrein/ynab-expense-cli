import { randomUUID } from 'node:crypto';
import type { IdGenerator } from '../application/begin-run.ts';

export const leaseIdGenerator: IdGenerator = { create: randomUUID };
