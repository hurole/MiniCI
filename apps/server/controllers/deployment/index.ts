import { z } from 'zod';
import { Controller, Get, Post } from '../../decorators/route.ts';
import { retryDeployment, submitDeployment, summarySelect, withRetry } from '../../libs/deployments.ts';
import { prisma } from '../../libs/prisma.ts';
import { BusinessError } from '../../middlewares/exception.ts';
import { createDeploymentSchema, listDeploymentsQuerySchema } from './dto.ts';
import type { Prisma } from '../../generated/client.ts';
import type { Context } from 'koa';

const idSchema = z.coerce.number().int().positive().max(2_147_483_647);
const cursorSchema = z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0);
const logChunkSize = 32_768;

@Controller('/deployments')
export class DeploymentController {
  @Get('')
  async list(ctx: Context) {
    const { page, pageSize, projectId, summary } = listDeploymentsQuerySchema.parse(ctx.query);
    const where: Prisma.DeploymentWhereInput = { valid: 1, projectId };
    const isPagination = page !== undefined && pageSize !== undefined;
    const rows = await prisma.deployment.findMany({
      where,
      take: isPagination ? pageSize : undefined,
      skip: isPagination ? (page - 1) * pageSize : 0,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { ...summarySelect, buildLog: summary !== 'true' },
    });
    const retriableIds = new Set(
      (
        await prisma.deployment.findMany({
          where: { id: { in: rows.map(row => row.id) }, pipelineSnapshot: { not: null } },
          select: { id: true },
        })
      ).map(row => row.id),
    );
    const list = rows.map(row => withRetry(row, retriableIds.has(row.id)));
    return isPagination ? { list, page, pageSize, total: await prisma.deployment.count({ where }) } : list;
  }

  @Get('/:id')
  async show(ctx: Context) {
    const id = idSchema.parse(ctx.params.id);
    const cursor = cursorSchema.parse(ctx.query.cursor);
    const row = await prisma.deployment.findFirst({
      where: { id, valid: 1 },
      select: { ...summarySelect, pipelineSnapshot: true, buildLog: true },
    });
    if (!row) throw new BusinessError('部署记录不存在', 1002, 404);
    const { buildLog, pipelineSnapshot, ...deployment } = row;
    const log = buildLog ?? '';
    const offset = Math.min(cursor, log.length);
    const logChunk = log.slice(offset, offset + logChunkSize);
    return {
      deployment: withRetry(deployment, pipelineSnapshot !== null),
      logChunk,
      nextCursor: offset + logChunk.length,
      hasMore: offset + logChunk.length < log.length,
    };
  }

  @Post('')
  async create(ctx: Context) {
    const body = createDeploymentSchema.parse(ctx.request.body);
    return submitDeployment({ ...body, actor: ctx.session?.user?.login ?? 'system' });
  }

  @Post('/:id/retry')
  async retry(ctx: Context) {
    const id = idSchema.parse(ctx.params.id);
    return retryDeployment(id, ctx.session?.user?.login ?? 'system');
  }
}
