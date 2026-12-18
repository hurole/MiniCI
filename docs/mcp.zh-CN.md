# 用 AI Agent 触发 MiniCI

MiniCI 提供 Streamable HTTP MCP 端点 `/api/mcp`。Hermes 等客户端可以选择一条已配置的流水线，提交已推送的 Git 提交，再查询执行状态。任务进入网页端使用的同一个 SQLite 队列，不会启动另一套 Runner。默认关闭，且不监听 Git 推送或自动部署。

## 1. 在 MiniCI 服务端开启

先在 Web 界面建好项目和流水线。更新已有实例时，停止 MiniCI，备份 SQLite，再按原有流程在 `apps/server` 下执行 `pnpm prisma db push`，随后重新生成客户端和构建。不要用 `--force-reset`；如遇已有索引变更提示，先在备份副本上验证。生产运行仅使用一个 MiniCI Server/Runner 实例（不要启用 PM2 cluster 或让多个副本共享工作目录）。

在服务账号的 `.env` 中配置：

```dotenv
# 在服务端生成自己的随机值，例如 openssl rand -hex 32；不要提交真实值
MINICI_MCP_TOKEN=<随机值>
MINICI_MCP_TARGETS_JSON='[{"projectId":1,"pipelineId":2,"branch":"develop"}]'
# 只有需要带 Origin 的客户端时才配置；逗号分隔的精确 origin
# MINICI_MCP_ALLOWED_ORIGINS=https://agent.example.internal
```

项目、流水线与分支均须精确匹配。推荐先只放行测试流水线。若流水线需要固定的非敏感参数，可由部署者在目标里配置 `"envVars":{"DEPLOY_ENV":"staging"}`；Agent 不可传脚本、任意环境变量、仓库地址或工作目录。不要把长期凭据写入 envVars 或流水线步骤。Bearer Token 可触发名单内的真实任务，不应共享给不可信客户端。后端应仅在私网可达或由反向代理透传 Authorization 并终止 HTTPS；不要把服务端端口直接暴露到公网。Runner 不是沙箱，只应执行受信任的脚本和分支。

## 2. 在 Hermes 中连接

```bash
hermes mcp add minici --url https://minici.example.internal/api/mcp
```

出现认证提示时选 Bearer，私下粘贴 MiniCI 的 Token（不是 OpenAI Key）。也可手动配置 [Hermes MCP](https://hermesagent.com/docs/user-guide/features/mcp)：

```yaml
mcp_servers:
  minici:
    url: 'https://minici.example.internal/api/mcp'
    headers:
      Authorization: 'Bearer ${MINICI_MCP_TOKEN}'
```

手动配置时把变量放进 Hermes 当前 profile 的 `.env`，不要写进版本库或发给 Agent。可先用 `hermes mcp test minici` 核对连通性和工具发现，不会执行流水线。

## 3. 更新代码后如何用

1. 先 push 代码，确认分支及完整 commit SHA，再让 Agent 从 `list_ci_targets` 确认授权目标。
2. 用户批准后，调用 `trigger_ci(projectId, pipelineId, branch, commitHash, requestId)`。每次部署使用一个新的 UUID；网络超时后重试同一意图须沿用该 UUID。成功响应只表示入队。
3. 用 `get_ci_status(deploymentId)` 查询结果；完整日志到 Web 的部署记录里查看，MCP 不返回脚本、环境变量或日志。Runner 在执行前检验提交仍属于选中分支，并以 detached HEAD 检出该提交。分支在排队期间被重写且不再包含目标提交时，任务会失败而不是偷偷部署新版本。

重启后未开始的任务继续排队；运行中任务标为中断，不自动重放。失败或中断的新版记录可以在 Web 按原步骤快照重跑；没有快照的历史任务需用当前配置发起新部署。原步骤重跑不锁定服务器环境或外部依赖版本，也不会绕过 Git 分支校验。
