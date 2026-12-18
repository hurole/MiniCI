import { z } from 'zod';
import { BusinessError } from '../middlewares/exception.ts';
import { ExecutionQueue } from './execution-queue.ts';
import { prisma } from './prisma.ts';
import type { Prisma } from '../generated/client.ts';

export const idSchema = z.number().int().positive().max(2_147_483_647);
export const branchSchema = z
  .string()
  .min(1)
  .max(255)
  .refine(
    value =>
      !value.startsWith('-') &&
      !value.startsWith('refs/') &&
      !/[\s~^:?*[\\]/.test(value) &&
      !value.includes('..') &&
      !value.includes('@{') &&
      value.split('/').every(part => part && !part.startsWith('.') && !part.endsWith('.') && !part.endsWith('.lock')),
    '请输入有效的分支名（不含 refs/heads/）',
  );
export const commitHashSchema = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i, '请输入完整的 Git 提交 SHA');

export const summarySelect = {
  id: true,
  branch: true,
  commitHash: true,
  commitMessage: true,
  status: true,
  startedAt: true,
  finishedAt: true,
  createdAt: true,
  createdBy: true,
  projectId: true,
  pipelineId: true,
  pipelineName: true,
  retryOfId: true,
  currentStep: true,
  stepCount: true,
} satisfies Prisma.DeploymentSelect;

const retryableStatuses = new Set(['failed', 'interrupted', 'timed_out', 'cancelled']);

type DeploymentSummary = Prisma.DeploymentGetPayload<{ select: typeof summarySelect }>;

export function withRetry<T extends DeploymentSummary>(record: T, hasSnapshot: boolean) {
  return { ...record, canRetry: hasSnapshot && retryableStatuses.has(record.status) };
}

type CreateInput = {
  projectId: number;
  pipelineId: number;
  branch: string;
  commitHash: string;
  commitMessage: string;
  envVars?: Record<string, string>;
  actor: string;
  requestId?: string;
};

export async function submitDeployment(input: CreateInput) {
  const { projectId, pipelineId, branch, actor, requestId } = input;
  const commitHash = input.commitHash.toLowerCase();
  const checkExisting = async () => {
    if (!requestId) return null;
    const existing = await prisma.deployment.findUnique({ where: { requestId }, select: summarySelect });
    if (!existing) return null;
    if (
      existing.projectId !== projectId ||
      existing.pipelineId !== pipelineId ||
      existing.branch !== branch ||
      existing.commitHash !== commitHash
    ) {
      throw new BusinessError('此 requestId 已用于其他部署', 1009, 409);
    }
    return withRetry(existing, true);
  };

  const existing = await checkExisting();
  if (existing) return existing;

  const pipeline = await prisma.pipeline.findFirst({
    where: { id: pipelineId, projectId, valid: 1, Project: { is: { valid: 1 } } },
    select: {
      name: true,
      Project: { select: { repository: true } },
      steps: { where: { valid: 1 }, orderBy: [{ order: 'asc' }, { id: 'asc' }], select: { name: true, script: true } },
    },
  });
  if (!pipeline?.Project) throw new BusinessError('项目或流水线不存在，或流水线不属于该项目', 1002, 404);
  if (!pipeline.steps.length) throw new BusinessError('流水线没有可执行步骤');

  let record: DeploymentSummary;
  try {
    record = await prisma.deployment.create({
      data: {
        projectId,
        pipelineId,
        branch,
        commitHash,
        commitMessage: input.commitMessage,
        status: 'pending',
        createdBy: actor,
        updatedBy: actor,
        requestId,
        envVars: input.envVars ? JSON.stringify(input.envVars) : null,
        buildLog: '',
        pipelineName: pipeline.name,
        pipelineSnapshot: JSON.stringify(pipeline.steps),
        stepCount: pipeline.steps.length,
        sourceRepository: pipeline.Project.repository,
      },
      select: summarySelect,
    });
  } catch (error) {
    // 并发的相同请求由唯一索引去重。
    if (requestId && typeof error === 'object' && error && 'code' in error && error.code === 'P2002') {
      const duplicate = await checkExisting();
      if (duplicate) return duplicate;
    }
    throw error;
  }
  await ExecutionQueue.getInstance().addTask(record.id, pipelineId);
  return withRetry(record, true);
}

export async function retryDeployment(id: number, actor: string) {
  const original = await prisma.deployment.findFirst({
    where: { id, valid: 1, Project: { is: { valid: 1 } } },
  });
  if (!original) throw new BusinessError('部署记录不存在', 1002, 404);
  if (!retryableStatuses.has(original.status)) {
    throw new BusinessError('此状态不支持重试', 1009, 409);
  }
  if (!original.pipelineSnapshot)
    throw new BusinessError('旧部署没有保存步骤快照，请使用当前配置发起新部署', 1009, 409);
  const record = await prisma.deployment.create({
    data: {
      projectId: original.projectId,
      pipelineId: original.pipelineId,
      branch: original.branch,
      commitHash: original.commitHash,
      commitMessage: original.commitMessage,
      pipelineName: original.pipelineName,
      pipelineSnapshot: original.pipelineSnapshot,
      sourceRepository: original.sourceRepository,
      stepCount: original.stepCount,
      envVars: original.envVars,
      retryOfId: original.id,
      status: 'pending',
      buildLog: '',
      createdBy: actor,
      updatedBy: actor,
    },
    select: summarySelect,
  });
  await ExecutionQueue.getInstance().addTask(record.id, record.pipelineId);
  return withRetry(record, true);
}
