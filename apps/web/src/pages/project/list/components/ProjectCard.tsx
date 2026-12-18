import { Avatar, Card, Typography } from '@arco-design/web-react';
import IconGitea from '@assets/images/gitea.svg?react';
import { formatDateTime } from '@utils/time';
import { Link } from 'react-router';
import { DeploymentStatus } from '../../components/DeploymentStatus';
import type { Project } from '../../types';

function ProjectCard({ project }: { project: Project }) {
  const latest = project.latestDeployment;

  return (
    <Card className="h-full rounded-xl border border-gray-200" hoverable>
      <div className="mb-3 flex items-center gap-3">
        <Avatar size={36} className="bg-blue-600 text-base font-semibold text-white">
          {project.name.charAt(0).toUpperCase()}
        </Avatar>
        <div className="min-w-0">
          <Typography.Title heading={5} className="!m-0">
            <Link to={`/project/${project.id}`}>{project.name}</Link>
          </Typography.Title>
          <p className="truncate text-xs text-gray-500" title={project.repository}>
            <IconGitea className="mr-1 inline h-3 w-3" />
            {project.repository}
          </p>
        </div>
      </div>
      <p className="mb-3 line-clamp-2 text-sm text-gray-600">{project.description || '暂无描述'}</p>
      <div className="border-t border-gray-100 pt-3 text-sm">
        {latest ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <Link to={`/project/${project.id}?deployment=${latest.id}`}>最近部署 #{latest.id}</Link>
              <DeploymentStatus status={latest.status} />
              {latest.commitHash && <code>{latest.commitHash.slice(0, 7)}</code>}
            </div>
            <p className="mt-1 text-xs text-gray-500">
              {formatDateTime(latest.createdAt)} · {latest.createdBy || '未知发起人'}
            </p>
          </>
        ) : (
          <span className="text-gray-500">暂无部署记录</span>
        )}
      </div>
    </Card>
  );
}

export default ProjectCard;
