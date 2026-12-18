import { Button, Typography } from '@arco-design/web-react';
import { IconPlayArrow } from '@arco-design/web-react/icon';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import DeployModal from './components/DeployModal';
import { usePipelines } from './hooks/usePipelines';
import { useProjectDetail } from './hooks/useProjectDetail';
import ProjectTabs from './tabs';

function ProjectDetailPage() {
  const { id, detail } = useProjectDetail();
  const { pipelines } = usePipelines(detail?.id);
  const [search, setSearch] = useSearchParams();
  const activeTab = search.get('tab') || 'deployRecords';

  const openDeployment = (deploymentId: number) => {
    setSearch(prev => {
      const next = new URLSearchParams(prev);
      next.set('deployment', String(deploymentId));
      next.delete('tab');
      return next;
    });
  };

  const changeTab = (tab: string) => {
    setSearch(prev => {
      const next = new URLSearchParams(prev);
      if (tab === 'deployRecords') next.delete('tab');
      else next.set('tab', tab);
      return next;
    });
  };

  const [deployModalVisible, setDeployModalVisible] = useState(false);

  return (
    <div className="flex h-full flex-col p-6">
      <div className="mb-6 flex items-center justify-between">
        <Typography.Title heading={2} className="!m-0 !text-gray-900">
          {detail?.name}
        </Typography.Title>
        <Button type="primary" icon={<IconPlayArrow />} onClick={() => setDeployModalVisible(true)}>
          用当前配置部署
        </Button>
      </div>
      <ProjectTabs
        key={id}
        activeTab={activeTab}
        onTabChange={changeTab}
        deploymentId={Number(search.get('deployment')) || undefined}
        onDeploymentSelect={openDeployment}
      />
      <DeployModal
        visible={deployModalVisible}
        onCancel={() => setDeployModalVisible(false)}
        onOk={deploymentId => {
          setDeployModalVisible(false);
          openDeployment(deploymentId);
        }}
        pipelines={pipelines}
        projectId={Number(id)}
        project={detail}
      />
    </div>
  );
}

export default ProjectDetailPage;
