import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { z } from 'zod';
import { GitManager } from '../libs/git-manager.ts';
import { log } from '../libs/logger.ts';
import { prisma } from '../libs/prisma.ts';
import { WebhookSender } from '../libs/webhook-sender.ts';
import type { Deployment, Project } from '../generated/client.ts';

const STEP_TIMEOUT_MS = 30 * 60_000;
const MAX_LOG = 256 * 1024;
const MAX_LINE = 8192;
const TRUNCATED = '\n[日志已达到大小上限]\n';
const HIDDEN_ENV = ['MINICI_MCP_TOKEN', 'MINICI_MCP_TARGETS_JSON', 'MINICI_MCP_ALLOWED_ORIGINS', 'GITEA_CLIENT_SECRET'];
const snapshotSchema = z.array(z.object({ name: z.string(), script: z.string() }));

class StepTimeout extends Error {}

export class PipelineRunner {
  private logs = '';
  private savedLength = 0;
  private pendingWrite: Promise<void> | undefined;
  private secrets: string[] = [];

  private readonly deployment: Deployment;

  constructor(deployment: Deployment) {
    this.deployment = deployment;
  }

  async run(pipelineId: number): Promise<void> {
    let project: Project | null = null;
    let status = 'success';
    let failure = '';
    const flushTimer = setInterval(() => {
      void this.flushLogs().catch(() => log.error('PipelineRunner', '保存部署日志失败'));
    }, 500);
    try {
      const envVars = z.record(z.string(), z.string()).parse(JSON.parse(this.deployment.envVars || '{}'));
      this.secrets = [
        ...new Set(
          [
            ...Object.values(envVars),
            ...Object.entries(process.env)
              .filter(([name]) => /(?:TOKEN|PASSWORD|PASSWD|SECRET|PRIVATE_KEY|API_KEY)/i.test(name))
              .map(([, value]) => value ?? ''),
          ]
            .flatMap(value => value.split(/\r?\n/))
            .filter(Boolean),
        ),
      ].sort((a, b) => b.length - a.length);
      project = await prisma.project.findUnique({ where: { id: this.deployment.projectId, valid: 1 } });
      if (!project) throw new Error('项目不存在或已停用');
      if (this.deployment.sourceRepository && this.deployment.sourceRepository !== project.repository) {
        throw new Error('项目仓库已变更，请重新发起部署');
      }

      const steps =
        this.deployment.pipelineSnapshot == null
          ? await this.getLegacySteps(pipelineId)
          : snapshotSchema.parse(JSON.parse(this.deployment.pipelineSnapshot));
      if (!steps.length) throw new Error('流水线没有可执行步骤');
      await prisma.deployment.update({
        where: { id: this.deployment.id },
        data: { stepCount: steps.length, currentStep: '准备工作目录' },
      });
      this.append('准备工作目录');
      if (!project.repository || !this.deployment.commitHash) throw new Error('仓库或提交未配置');
      await GitManager.ensureDirectory(project.projectDir);
      await GitManager.ensureGitRepository(project.projectDir, project.repository);
      const sha = await GitManager.pullRepository(
        project.projectDir,
        this.deployment.branch,
        this.deployment.commitHash,
      );
      this.append(`实际检出提交: ${sha}`);

      const env = { ...process.env, ...envVars };
      for (const name of HIDDEN_ENV) delete env[name];
      for (const [index, step] of steps.entries()) {
        const label = `[${index + 1}/${steps.length}] ${this.redact(step.name).replace(/[\r\n]+/g, ' ')}`;
        await prisma.deployment.update({
          where: { id: this.deployment.id },
          data: { currentStep: label },
        });
        this.append(`开始执行: ${label}`);
        await this.executeStep(step.script, project.projectDir, env);
        this.append(`执行完成: ${label}`);
      }
    } catch (error) {
      status = error instanceof StepTimeout ? 'timed_out' : 'failed';
      // 不写入 Git 的原始命令输出或环境变量，避免泄露仓库凭证。
      failure = this.redact(
        error instanceof Error
          ? 'exitCode' in error
            ? 'Git 操作失败，请检查分支、提交及仓库权限'
            : error.message
          : '流水线执行失败',
      );
      this.append(`执行失败: ${failure}`);
    } finally {
      clearInterval(flushTimer);
      await this.pendingWrite?.catch(() => undefined);
      await prisma.deployment.update({
        where: { id: this.deployment.id },
        data: { buildLog: this.logs, status, finishedAt: new Date() },
      });
    }
    if (failure && project?.webhookUrl) {
      try {
        const sender = new WebhookSender();
        await sender.send(project.webhookUrl, sender.buildFailurePayload(project.name, this.deployment.id, failure));
      } catch {
        log.error('PipelineRunner', '失败通知发送失败: %d', this.deployment.id);
      }
    }
  }

  private async getLegacySteps(pipelineId: number) {
    const pipeline = await prisma.pipeline.findFirst({
      where: { id: pipelineId, projectId: this.deployment.projectId, valid: 1 },
      select: { steps: { where: { valid: 1 }, orderBy: [{ order: 'asc' }, { id: 'asc' }] } },
    });
    if (!pipeline) throw new Error('历史流水线不存在或已停用');
    return pipeline.steps;
  }

  private redact(value: string): string {
    return this.secrets.reduce((result, secret) => result.replaceAll(secret, '[已隐藏]'), value);
  }

  private append(value: string): void {
    const limit = MAX_LOG - TRUNCATED.length;
    if (this.logs.length >= limit) return;
    const line = `[${new Date().toISOString()}] ${value}\n`;
    const room = limit - this.logs.length;
    this.logs += line.length < room ? line : line.slice(0, room) + TRUNCATED;
  }

  private async flushLogs(): Promise<void> {
    if (this.pendingWrite || this.savedLength === this.logs.length) return;
    const buildLog = this.logs;
    const write = async () => {
      await prisma.deployment.update({ where: { id: this.deployment.id }, data: { buildLog } });
      this.savedLength = buildLog.length;
    };
    this.pendingWrite = write();
    try {
      await this.pendingWrite;
    } finally {
      this.pendingWrite = undefined;
    }
  }

  private executeStep(script: string, cwd: string, env: NodeJS.ProcessEnv): Promise<void> {
    return new Promise((resolve, reject) => {
      const group = process.platform !== 'win32';
      const child = spawn('bash', ['-c', script], { cwd, env, detached: group, stdio: ['ignore', 'pipe', 'pipe'] });
      const kill = (signal: NodeJS.Signals) => {
        try {
          if (group && child.pid) process.kill(-child.pid, signal);
          else child.kill(signal);
        } catch {
          // 进程已退出。
        }
      };
      let timedOut = false;
      let forceKill: NodeJS.Timeout | undefined;
      const timeout = setTimeout(() => {
        timedOut = true;
        kill('SIGTERM');
        forceKill = setTimeout(() => kill('SIGKILL'), 3000);
      }, STEP_TIMEOUT_MS);
      const cleanup = () => {
        clearTimeout(timeout);
        if (forceKill) clearTimeout(forceKill);
      };
      for (const [stream, label] of [
        [child.stdout, 'stdout'],
        [child.stderr, 'stderr'],
      ] as const) {
        const decoder = new StringDecoder('utf8');
        let line = '';
        let oversized = false;
        const emit = () => {
          if (line || oversized)
            this.append(`[${label}] ${oversized ? '[超长输出已省略]' : this.redact(line.trimEnd())}`);
          line = '';
          oversized = false;
        };
        const consume = (text: string) => {
          const parts = text.split('\n');
          for (let index = 0; index < parts.length; index++) {
            const part = parts[index];
            if (!oversized) {
              if (line.length + part.length <= MAX_LINE) line += part;
              else {
                line = '';
                oversized = true;
              }
            }
            if (index < parts.length - 1) emit();
          }
        };
        stream.on('data', (chunk: Buffer) => consume(decoder.write(chunk)));
        stream.on('end', () => {
          consume(decoder.end());
          emit();
        });
      }
      child.once('error', () => {
        cleanup();
        reject(new Error('无法启动流水线步骤'));
      });
      child.once('close', (code, signal) => {
        if (timedOut) kill('SIGKILL');
        cleanup();
        if (timedOut) reject(new StepTimeout('步骤执行超时（30 分钟）'));
        else if (code === 0) resolve();
        else reject(new Error(`步骤退出（${signal ?? code ?? '未知状态'}）`));
      });
    });
  }
}
