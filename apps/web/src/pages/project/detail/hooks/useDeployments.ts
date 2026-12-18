import { useEffect, useState } from 'react';
import { detailService } from '../service';
import type { Deployment } from '../../types';

export function useDeployments(projectId: number | undefined) {
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [rows, setRows] = useState<Deployment[]>([]);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!projectId) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    setLoading(true);
    const poll = async () => {
      try {
        const result = await detailService.getDeployments(projectId, page);
        if (disposed) return;
        setRows(result.list);
        setTotal(result.total);
        setError(false);
      } catch {
        if (!disposed) setError(true);
      } finally {
        if (!disposed) {
          setLoading(false);
          timer = setTimeout(poll, 3000);
        }
      }
    };
    void poll();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [projectId, page, refresh]);

  return {
    rows,
    total,
    page,
    setPage,
    error,
    loading,
    refreshHistory: () => setRefresh(value => value + 1),
  };
}

export function useDeploymentDetail(id: number | undefined, projectId: number | undefined) {
  const [selection, setSelection] = useState<{ deployment: Deployment; log: string }>();
  const [errorId, setErrorId] = useState<number>();

  useEffect(() => {
    if (!id || !projectId) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    let cursor = 0;
    let log = '';
    setSelection(undefined);
    setErrorId(undefined);
    const poll = async () => {
      let pollAgain = true;
      let delay = 2000;
      try {
        const result = await detailService.getDeployment(id, cursor);
        if (disposed) return;
        if (result.deployment.projectId !== projectId) {
          setErrorId(id);
          pollAgain = false;
          return;
        }
        log = ((result.nextCursor < cursor ? '' : log) + result.logChunk).slice(-300_000);
        cursor = result.nextCursor;
        setSelection({ deployment: result.deployment, log });
        setErrorId(undefined);
        const running = ['pending', 'running'].includes(result.deployment.status);
        pollAgain = running || result.hasMore;
        if (result.hasMore) delay = 0;
      } catch {
        if (!disposed) setErrorId(id);
      } finally {
        if (!disposed && pollAgain) timer = setTimeout(poll, delay);
      }
    };
    void poll();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [id, projectId]);

  return {
    selection: selection?.deployment.id === id ? selection : undefined,
    error: errorId !== undefined && errorId === id,
  };
}
