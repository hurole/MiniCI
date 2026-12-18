import { Alert, Button, Empty, Message, Pagination, Popconfirm, Spin } from '@arco-design/web-react';
import { formatDateTime } from '@utils/time';
import { useRef, useState } from 'react';
import { useParams } from 'react-router';
import { DeploymentStatus } from '../../components/DeploymentStatus';
import DeployRecordItem from '../components/DeployRecordItem';
import { useDeploymentDetail, useDeployments } from '../hooks/useDeployments';
import { detailService } from '../service';
import type { Deployment } from '../../types';

function duration(item: Deployment) {
  if (!item.startedAt || item.status === 'pending') return '未开始';
  const start = Date.parse(item.startedAt);
  const end = item.finishedAt ? Date.parse(item.finishedAt) : item.status === 'running' ? Date.now() : NaN;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return '未知';
  const seconds = Math.floor((end - start) / 1000);
  const minutes = Math.floor(seconds / 60);
  return minutes ? `${minutes} 分 ${seconds % 60} 秒` : `${seconds} 秒`;
}

interface DeployRecordsTabProps {
  deploymentId?: number;
  onSelect: (id: number) => void;
}

export function DeployRecordsTab({ deploymentId, onSelect }: DeployRecordsTabProps) {
  const { id } = useParams<{ id: string }>();
  const projectId = Number(id) || undefined;
  const history = useDeployments(projectId);
  const selectedId = deploymentId ?? history.rows[0]?.id;
  const { selection, error } = useDeploymentDetail(selectedId, projectId);
  const item = selection?.deployment;
  const log = selection?.log || '';
  const markers = Array.from(
    log.matchAll(/^\[[^\]\r\n]+\] ((?:\[\d+\/\d+\] )?(?:开始执行|执行完成): .*|(?:Error|执行失败): .*)$/gm),
  );
  const lastStage = item?.currentStep || markers[markers.length - 1]?.[1];
  const failure = item?.errorMessage || markers.filter(marker => /^(?:Error|执行失败): /.test(marker[1])).pop()?.[1];
  const stepStarts = markers.filter(marker => marker[1].includes('开始执行:'));
  const [groupLog, setGroupLog] = useState(false);
  const retrying = useRef(false);
  const [retryLoading, setRetryLoading] = useState(false);
  const canRetry = item && item.canRetry && !['pending', 'running'].includes(item.status);

  const retry = async (id: number) => {
    if (retrying.current) return;
    retrying.current = true;
    setRetryLoading(true);
    try {
      const deployment = await detailService.retryDeployment(id);
      history.setPage(1);
      history.refreshHistory();
      onSelect(deployment.id);
      Message.success('已按原配置发起重跑');
    } catch {
      Message.error('重跑请求失败，请先刷新历史确认是否已经创建');
    } finally {
      retrying.current = false;
      setRetryLoading(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-4 overflow-auto lg:flex-row">
      <section aria-label="部署历史" className="flex min-h-48 shrink-0 flex-col lg:w-72">
        <div className="flex items-center justify-between py-2 text-sm text-gray-600">
          <span>部署历史 · {history.total} 条</span>
          <Button size="small" loading={history.loading} onClick={history.refreshHistory}>
            刷新
          </Button>
        </div>
        {history.error && <Alert type="warning" content="刷新部署历史失败" />}
        <div className="min-h-0 flex-1 overflow-auto rounded border border-gray-200">
          {history.rows.map(row => (
            <DeployRecordItem key={row.id} item={row} isSelected={selectedId === row.id} onSelect={onSelect} />
          ))}
          {!history.rows.length && !history.loading && <Empty description="暂无部署记录" />}
        </div>
        {history.total > 10 && (
          <div className="pt-3">
            <Pagination
              total={history.total}
              current={history.page}
              pageSize={10}
              size="small"
              onChange={history.setPage}
            />
          </div>
        )}
      </section>

      <section
        aria-label="部署详情"
        className="flex min-h-84 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border">
        {!selectedId && <Empty className="my-auto" description="选择一条部署记录" />}
        {selectedId && !item && !error && <Spin className="mx-auto my-auto" />}
        {error && (
          <Alert type="warning" content={item ? '暂时无法更新部署详情，正在重试' : '暂时无法读取这条部署记录'} />
        )}
        {item && (
          <>
            <header className="border-b bg-gray-50 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-base font-semibold">部署 #{item.id}</h3>
                  <DeploymentStatus status={item.status} />
                  {item.retryOfId && <span className="text-xs text-gray-500">重跑自 #{item.retryOfId}</span>}
                </div>
                {canRetry && (
                  <Popconfirm title="使用当时保存的配置重新运行这次部署？" onOk={() => retry(item.id)}>
                    <Button size="small" loading={retryLoading}>
                      按原配置重跑
                    </Button>
                  </Popconfirm>
                )}
              </div>
              <p className="mt-2 text-sm break-words text-gray-700">{item.commitMessage?.split('\n')[0]}</p>
              <p className="mt-1 flex flex-wrap gap-x-3 text-xs text-gray-600">
                <span>
                  {item.branch} · {item.commitHash?.slice(0, 7)}
                </span>
                <span>发起：{item.createdBy || '未知'}</span>
                <span>{formatDateTime(item.createdAt)}</span>
                <span>耗时：{duration(item)}</span>
                {item.pipelineName && <span>流水线：{item.pipelineName}</span>}
              </p>
              {lastStage && <p className="mt-2 text-sm break-words">最近阶段：{lastStage}</p>}
              {failure && <Alert type="error" content={failure} />}
            </header>
            <div className="flex items-center justify-between border-b px-4 py-2">
              <h4 className="font-medium">构建日志</h4>
              <div className="flex items-center gap-2">
                {log.length >= 300_000 && <span className="text-xs text-gray-500">显示末尾 30 万字符</span>}
                {stepStarts.length > 0 && (
                  <Button size="mini" aria-pressed={groupLog} onClick={() => setGroupLog(value => !value)}>
                    {groupLog ? '查看完整日志' : '按步骤查看'}
                  </Button>
                )}
              </div>
            </div>
            {groupLog && stepStarts.length > 0 ? (
              <div className="min-h-32 flex-1 overflow-auto bg-gray-900 p-4 text-sm text-gray-100">
                {stepStarts[0].index > 0 && (
                  <details className="mb-2">
                    <summary className="cursor-pointer">准备工作目录</summary>
                    <pre className="break-words whitespace-pre-wrap">{log.slice(0, stepStarts[0].index)}</pre>
                  </details>
                )}
                {stepStarts.map((step, index) => (
                  <details key={`${item.id}:${step[1]}`} className="mb-2">
                    <summary className="cursor-pointer">{step[1]}</summary>
                    <pre className="break-words whitespace-pre-wrap">
                      {log.slice(step.index, stepStarts[index + 1]?.index)}
                    </pre>
                  </details>
                ))}
              </div>
            ) : (
              <pre className="min-h-32 flex-1 overflow-auto bg-gray-900 p-4 text-sm break-words whitespace-pre-wrap text-gray-100">
                {log || (item.status === 'pending' ? '等待任务开始…' : '暂无日志')}
              </pre>
            )}
          </>
        )}
      </section>
    </div>
  );
}
