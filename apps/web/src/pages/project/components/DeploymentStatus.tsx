import { Tag } from '@arco-design/web-react';

const statuses: Record<string, { color: string; text: string }> = {
  success: { color: 'green', text: '成功' },
  running: { color: 'blue', text: '运行中' },
  failed: { color: 'red', text: '失败' },
  pending: { color: 'orange', text: '排队中' },
  interrupted: { color: 'orange', text: '已中断' },
  cancelled: { color: 'gray', text: '已取消' },
  timed_out: { color: 'red', text: '已超时' },
};

export function DeploymentStatus({ status }: { status: string }) {
  const item = statuses[status] ?? { color: 'gray', text: status };
  return <Tag color={item.color}>{item.text}</Tag>;
}
