/**
 * Git 管理器
 * 封装 Git 操作：克隆、更新、分支切换等
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { $ } from 'zx';
import { log } from './logger.ts';

/**
 * Git仓库信息
 */
export interface GitInfo {
  branch?: string;
  lastCommit?: string;
  lastCommitMessage?: string;
}

/**
 * Git管理器类
 */
export class GitManager {
  static readonly TAG = 'GitManager';

  /**
   * 保证项目目录存在
   */
  static async ensureDirectory(dirPath: string): Promise<void> {
    await fs.mkdir(dirPath, { recursive: true });
  }

  /**
   * 确保项目目录是一个Git仓库，并且关联了remote
   */
  static async ensureGitRepository(dirPath: string, repoUrl: string): Promise<void> {
    const gitDir = path.join(dirPath, '.git');
    let isDirectory = false;
    try {
      const status = await fs.stat(gitDir);
      isDirectory = status.isDirectory();
    } catch (_e) {
      // Ignore error if directory doesn't exist
    }

    const $$ = $({ cwd: dirPath, verbose: false, quiet: true, timeout: 120_000 });

    // 不是 git 仓库，则初始化, 并关联 remote
    if (!isDirectory) {
      await $$`git init`;
      await $$`git remote add origin ${repoUrl}`;
      log.info(GitManager.TAG, 'Initialized new git repository: %s', dirPath);
    } else {
      const origins = (await $$`git remote get-url --all origin`).stdout.trim().split('\n');
      if (origins.length !== 1 || origins[0] !== repoUrl) {
        throw new Error('工作目录的 origin 与项目仓库不一致');
      }
    }
  }

  /**
   * 拉取指定分支和commit的代码
   * @param dirPath 仓库目录
   * @param branch 目标分支
   * @param commitHash 提交哈希
   */
  static async pullRepository(dirPath: string, branch: string, commitHash: string): Promise<string> {
    if (!/^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$/.test(commitHash)) {
      throw new Error('需要完整的 Git 提交 SHA');
    }
    const $$ = $({ cwd: dirPath, verbose: false, quiet: true, timeout: 120_000 });
    const ref = `refs/heads/${branch}`;
    await $$`git check-ref-format ${ref}`;
    await $$`git fetch --no-tags origin ${ref}`;
    const tip = (await $$`git rev-parse --verify FETCH_HEAD^{commit}`).stdout.trim();
    const commit = (await $$`git rev-parse --verify ${commitHash + '^{commit}'}`).stdout.trim();
    if (commit !== commitHash.toLowerCase()) {
      throw new Error('指定的 SHA 不是提交对象');
    }
    if ((await $$`git merge-base --is-ancestor ${commit} ${tip}`.nothrow()).exitCode !== 0) {
      throw new Error('指定提交不属于刚拉取的分支');
    }
    // force 清除旧任务留下的已跟踪文件变更；不删除无关的未跟踪文件。
    await $$`git checkout --detach --force ${commit}`;
    const head = (await $$`git rev-parse --verify HEAD`).stdout.trim();
    if (head !== commit) throw new Error('实际检出的提交与请求不一致');
    return head;
  }

  /**
   * 获取Git仓库信息
   */
  static async getGitInfo(dirPath: string): Promise<GitInfo> {
    try {
      const $$ = $({ cwd: dirPath, verbose: false });

      const branchResult = await $$`git branch --show-current`;
      const commitResult = await $$`git rev-parse --short HEAD`;
      const messageResult = await $$`git log -1 --pretty=%B`;

      return {
        branch: branchResult.stdout.trim(),
        lastCommit: commitResult.stdout.trim(),
        lastCommitMessage: messageResult.stdout.trim(),
      };
    } catch (error) {
      log.error(GitManager.TAG, 'Failed to get git info: %s, error: %s', dirPath, (error as Error).message);
      return {};
    }
  }

  /**
   * 获取目录大小
   */
  static async getDirectorySize(dirPath: string): Promise<number> {
    try {
      const { stdout } = await $`du -sb ${dirPath}`;
      const size = Number.parseInt(stdout.split('\t')[0], 10);
      return size;
    } catch (error) {
      log.error(GitManager.TAG, 'Failed to get directory size: %s, error: %s', dirPath, (error as Error).message);
      return 0;
    }
  }
}
