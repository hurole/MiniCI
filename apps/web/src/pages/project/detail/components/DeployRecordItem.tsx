import { formatDateTime } from '@utils/time';
import { DeploymentStatus } from '../../components/DeploymentStatus';
import type { Deployment } from '../../types';

interface DeployRecordItemProps {
  item: Deployment;
  isSelected: boolean;
  onSelect: (id: number) => void;
}

function DeployRecordItem({ item, isSelected, onSelect }: DeployRecordItemProps) {
  return (
    <button
      type="button"
      aria-pressed={isSelected}
      onClick={() => onSelect(item.id)}
      className={`w-full border-b border-gray-100 px-3 py-2 text-left ${isSelected ? 'bg-blue-50' : 'hover:bg-gray-50'}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">#{item.id}</span>
        <DeploymentStatus status={item.status} />
        {item.commitHash && <code className="text-xs text-gray-600">{item.commitHash.slice(0, 7)}</code>}
      </div>
      <p className="mt-1 truncate text-xs text-gray-600" title={item.commitMessage || undefined}>
        {item.branch} · {item.commitMessage?.split('\n')[0] || '无提交信息'}
      </p>
      <p className="mt-1 text-xs text-gray-500">{formatDateTime(item.createdAt)}</p>
    </button>
  );
}

export default DeployRecordItem;
