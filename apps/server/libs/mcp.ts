import { createHash, timingSafeEqual } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { BusinessError } from '../middlewares/exception.ts';
import { branchSchema, commitHashSchema, idSchema, submitDeployment } from './deployments.ts';
import { log } from './logger.ts';
import { prisma } from './prisma.ts';
import type Koa from 'koa';

const targetSchema = z.strictObject({
  projectId: idSchema,
  pipelineId: idSchema,
  branch: branchSchema,
  envVars: z.record(z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/), z.string()).optional(),
});
type Target = z.infer<typeof targetSchema>;

const checksum = (value: string) => createHash('sha256').update(value).digest();
const targetKey = ({ projectId, pipelineId, branch }: Target) => JSON.stringify([projectId, pipelineId, branch]);

function toolResult<T extends Record<string, unknown>>(value: T) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }], structuredContent: value };
}

async function runTool<T extends Record<string, unknown>>(operation: () => Promise<T>) {
  try {
    return toolResult(await operation());
  } catch (error) {
    const message = error instanceof BusinessError ? error.message : 'MiniCI 请求失败，请查看服务端日志';
    if (!(error instanceof BusinessError)) log.error('MCP', 'Tool execution failed');
    return { content: [{ type: 'text' as const, text: message }], isError: true as const };
  }
}

function createServer(targets: Map<string, Target>) {
  const mcp = new McpServer({ name: 'minici', version: '1.0.0' });
  mcp.registerTool(
    'list_ci_targets',
    {
      description: 'List MiniCI project, pipeline and branch combinations available to this agent.',
      annotations: { readOnlyHint: true },
    },
    () =>
      runTool(async () => {
        const ids = [...new Set([...targets.values()].map(target => target.pipelineId))];
        const rows = await prisma.pipeline.findMany({
          where: { id: { in: ids }, valid: 1, Project: { is: { valid: 1 } }, steps: { some: { valid: 1 } } },
          select: { id: true, name: true, Project: { select: { id: true, name: true } } },
        });
        const pipelines = new Map(rows.map(row => [row.id, row]));
        return {
          targets: [...targets.values()].flatMap(({ projectId, pipelineId, branch }) => {
            const pipeline = pipelines.get(pipelineId);
            return pipeline?.Project?.id === projectId
              ? [{ projectId, projectName: pipeline.Project.name, pipelineId, pipelineName: pipeline.name, branch }]
              : [];
          }),
        };
      }),
  );

  mcp.registerTool(
    'trigger_ci',
    {
      description:
        'Queue a configured pipeline for an exact pushed commit. This runs real CI or deployment scripts: ask for explicit user approval of the target and commit before calling unless already authorized. Reuse the same requestId after a lost response.',
      inputSchema: {
        projectId: idSchema,
        pipelineId: idSchema,
        branch: branchSchema,
        commitHash: commitHashSchema.describe('Full SHA of a commit pushed to the selected branch'),
        requestId: z.uuid().describe('One unique UUID per intended run; reuse it for transport retries'),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    input =>
      runTool(async () => {
        const target = targets.get(targetKey(input));
        if (!target) throw new BusinessError('该项目、流水线或分支不在 MCP 白名单内', 1003, 403);
        const record = await submitDeployment({
          ...input,
          actor: 'mcp',
          commitMessage: '',
          envVars: target.envVars,
        });
        return { deploymentId: record.id, status: record.status, commitHash: record.commitHash };
      }),
  );

  mcp.registerTool(
    'get_ci_status',
    {
      description:
        'Get the state of a deployment on an allowlisted target; no logs, environment values or scripts are returned.',
      inputSchema: { deploymentId: idSchema },
      annotations: { readOnlyHint: true },
    },
    ({ deploymentId }) =>
      runTool(async () => {
        const row = await prisma.deployment.findFirst({
          where: { id: deploymentId, valid: 1, Project: { is: { valid: 1 } } },
          select: {
            id: true,
            projectId: true,
            pipelineId: true,
            branch: true,
            commitHash: true,
            status: true,
            currentStep: true,
            stepCount: true,
            createdAt: true,
            startedAt: true,
            finishedAt: true,
          },
        });
        if (!row || !targets.has(targetKey(row))) throw new BusinessError('没有可查询的部署记录', 1002, 404);
        return {
          ...row,
          createdAt: row.createdAt.toISOString(),
          startedAt: row.startedAt?.toISOString() ?? null,
          finishedAt: row.finishedAt?.toISOString() ?? null,
        };
      }),
  );
  return mcp;
}

/** 独立的 Bearer 校验，不使用 Web 会话，也不放宽其他 REST 路由。 */
export function initMcp(app: Koa, env = process.env): void {
  const token = env.MINICI_MCP_TOKEN?.trim();
  const targetsJson = env.MINICI_MCP_TARGETS_JSON?.trim();
  if (!token && !targetsJson) return;
  if (!token || token.length < 32 || !targetsJson) {
    throw new Error('启用 MCP 需要至少 32 字符的 MINICI_MCP_TOKEN 和 MINICI_MCP_TARGETS_JSON');
  }

  let targets: Map<string, Target>;
  let allowedOrigins: Set<string>;
  try {
    const rows = z.array(targetSchema).min(1).max(100).parse(JSON.parse(targetsJson));
    targets = new Map(rows.map(target => [targetKey(target), target]));
    if (targets.size !== rows.length) throw new Error('重复配置');
    allowedOrigins = new Set(
      (env.MINICI_MCP_ALLOWED_ORIGINS ?? '')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean),
    );
    for (const origin of allowedOrigins) {
      const url = new URL(origin);
      if (!['http:', 'https:'].includes(url.protocol) || url.origin !== origin) throw new Error('无效 Origin');
    }
  } catch {
    // 不能在启动日志中输出目标参数或令牌。
    throw new Error('MiniCI MCP 目标或 Origin 配置无效');
  }

  const tokenHash = checksum(token);
  app.use(async (ctx, next) => {
    if (ctx.path !== '/api/mcp') return next();
    const origin = ctx.get('origin');
    if (origin && !allowedOrigins.has(origin)) {
      ctx.status = 403;
      return;
    }

    const bearer = /^Bearer ([^\s]+)$/i.exec(ctx.get('authorization'))?.[1];
    if (!bearer || !timingSafeEqual(checksum(bearer), tokenHash)) {
      ctx.set('WWW-Authenticate', 'Bearer');
      ctx.status = 401;
      return;
    }
    if (!['GET', 'POST', 'DELETE'].includes(ctx.method)) {
      ctx.set('Allow', 'GET, POST, DELETE');
      ctx.status = 405;
      return;
    }

    // 必须先于 Koa body parser，SDK 直接从请求流读取 MCP 消息。
    ctx.respond = false;
    const mcp = createServer(targets);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    try {
      await mcp.connect(transport);
      await transport.handleRequest(ctx.req, ctx.res);
    } catch {
      log.error('MCP', 'Transport request failed');
      if (!ctx.res.headersSent) ctx.res.writeHead(500);
      if (!ctx.res.writableEnded) ctx.res.end();
    } finally {
      await mcp.close();
    }
  });
}
