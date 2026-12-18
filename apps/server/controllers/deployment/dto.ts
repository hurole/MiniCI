import { z } from 'zod';
import { branchSchema, commitHashSchema, idSchema } from '../../libs/deployments.ts';

export const listDeploymentsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
  projectId: z.coerce.number().int().positive().optional(),
  summary: z.enum(['true', 'false']).optional(),
});

export const createDeploymentSchema = z.object({
  projectId: idSchema,
  pipelineId: idSchema,
  branch: branchSchema,
  commitHash: commitHashSchema,
  commitMessage: z.string().max(50_000),
  envVars: z.record(z.string(), z.string()).optional(),
});
