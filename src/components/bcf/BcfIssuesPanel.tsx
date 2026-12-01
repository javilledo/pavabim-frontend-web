import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { bcfService } from '../../api/bcf.service';
import { getApiErrorMessage } from '../../api/client';
import { projectsService } from '../../api/projects.service';
import { useAuth } from '../../auth/AuthProvider';
import { useProjectRole } from '../../hooks/useProjectRole';
import { useViewerStore } from '../../store/useViewerStore';
import type {
  BcfArchiveVersion,
  BcfImportConflictMode,
  CreateViewpointPayload,
  ImportBcfResponse,
} from '../../types/bcf.types';
import {
  hasAllPavabimDisciplines,
  PAVABIM_DISCIPLINE_LABELS,
} from '../../utils/bcfLabels';
import {
  BcfSelectionLimitError,
  type CapturedViewpointDraft,
} from '../../viewer/BcfViewerBridge';
import { useEngine } from '../../viewer/EngineContext';
import { SnapshotRedlineModal } from './SnapshotRedlineModal';
import { TopicDetailPanel } from './TopicDetailPanel';
import {
  TopicListPanel,
  UNASSIGNED_FILTER_VALUE,
  type TopicListFilters,
} from './TopicListPanel';

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('No se pudo convertir la captura a imagen.'));
      }
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export const BcfIssuesPanel: React.FC = () => {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { canEditBcf, isAdmin } = useProjectRole();
  const {
    currentProject,
    activeBcfTopicId,
    setActiveBcfTopicId,
    isCreatingBcfTopic: isCreating,
    setIsCreatingBcfTopic: setIsCreating,
    setViewerToastError,
    localViewpoints,
    addLocalViewpoint,
    removeLocalViewpoint,
  } = useViewerStore();

  const {
    isEngineReady,
    getCameraViewpoint,
    setCameraViewpoint,
    captureSnapshotBlob,
    captureBcfViewpointDraft,
    applyBcfViewpoint,
  } = useEngine();

  const projectId = currentProject?.id || '';
  const isRemoteReady = Boolean(user && projectId);

  const [bannerError, setBannerError] = useState<string | null>(null);
  const [localViewTitle, setLocalViewTitle] = useState('');
  const [capturingLocal, setCapturingLocal] = useState(false);
  const [topicViewMode, setTopicViewMode] = useState<'cards' | 'list'>('cards');

  const [filters, setFilters] = useState<TopicListFilters>({
    search: '',
    statuses: [],
    topicType: '',
    assignedTos: [],
    labels: [],
    orderBy: 'modified_date desc',
  });

  useEffect(() => {
    setFilters({
      search: '',
      statuses: [],
      topicType: '',
      assignedTos: [],
      labels: [],
      orderBy: 'modified_date desc',
    });
  }, [projectId]);

  // Redline capture modal state & promise resolver
  const [redlineDraft, setRedlineDraft] = useState<{
    draft: CapturedViewpointDraft;
    title?: string;
  } | null>(null);
  const redlineResolverRef = useRef<
    ((payload: CreateViewpointPayload | null) => void) | null
  >(null);

  const extensionsQuery = useQuery({
    queryKey: ['bcf-extensions', projectId],
    queryFn: () => bcfService.getExtensions(projectId),
    enabled: isRemoteReady,
  });

  const syncedDisciplineProjectsRef = useRef<Set<string>>(new Set());

  // Automatically align project extensions' topic_label & remove ReOpened when an admin opens the project
  useEffect(() => {
    const ext = extensionsQuery.data;
    if (!isRemoteReady || !isAdmin || !ext || !projectId) return;
    if (syncedDisciplineProjectsRef.current.has(projectId)) return;

    const needsLabelsSync = !hasAllPavabimDisciplines(ext.topic_label);
    const cleanedStatuses = (ext.topic_status ?? []).filter(
      (s) => !/^re[\s_-]?open/i.test(s.trim()),
    );
    const needsStatusSync =
      cleanedStatuses.length > 0 &&
      cleanedStatuses.length !== (ext.topic_status ?? []).length;

    syncedDisciplineProjectsRef.current.add(projectId);
    if (!needsLabelsSync && !needsStatusSync) return;

    void bcfService
      .updateExtensions(projectId, {
        ...(needsLabelsSync
          ? { topic_label: [...PAVABIM_DISCIPLINE_LABELS] }
          : {}),
        ...(needsStatusSync ? { topic_status: cleanedStatuses } : {}),
      })
      .then((updated) => {
        queryClient.setQueryData(['bcf-extensions', projectId], updated);
      })
      .catch((err) => {
        console.warn('[BcfIssuesPanel] Could not sync project extensions:', err);
      });
  }, [extensionsQuery.data, isAdmin, isRemoteReady, projectId, queryClient]);

  const membersQuery = useQuery({
    queryKey: ['project-members', projectId],
    queryFn: () => projectsService.listMembers(projectId),
    enabled: isRemoteReady,
    staleTime: 1000 * 60 * 2,
  });

  const topicsQuery = useQuery({
    queryKey: ['bcf-topics', projectId],
    queryFn: () =>
      bcfService.getTopics(projectId, {
        includeDetails: true,
        $orderby: 'modified_date desc',
        $top: 250,
      }),
    enabled: isRemoteReady,
    staleTime: 1000 * 60 * 2,
  });

  const filteredTopics = useMemo(() => {
    const raw = topicsQuery.data ?? [];
    const trimmedSearch = filters.search.trim().toLowerCase();
    const wantedStatuses = new Set(filters.statuses.map((s) => s.toLowerCase()));
    const wantedType = filters.topicType.trim().toLowerCase();
    const wantedAssignees = new Set(
      filters.assignedTos.map((v) => v.toLowerCase()),
    );
    const includeUnassigned = wantedAssignees.has(
      UNASSIGNED_FILTER_VALUE.toLowerCase(),
    );
    const wantedLabels = new Set(filters.labels.map((l) => l.toLowerCase()));

    const filtered = raw.filter((t) => {
      if (trimmedSearch) {
        const code = (t.server_assigned_id ?? '').toLowerCase();
        const title = (t.title ?? '').toLowerCase();
        const desc = (t.description ?? '').toLowerCase();
        if (
          !code.includes(trimmedSearch) &&
          !title.includes(trimmedSearch) &&
          !desc.includes(trimmedSearch)
        ) {
          return false;
        }
      }
      if (wantedStatuses.size > 0) {
        if (!wantedStatuses.has((t.topic_status ?? '').toLowerCase())) {
          return false;
        }
      }
      if (wantedType) {
        if ((t.topic_type ?? '').toLowerCase() !== wantedType) {
          return false;
        }
      }
      if (wantedAssignees.size > 0) {
        const assignee = (t.assigned_to ?? '').trim().toLowerCase();
        const matchesAssignee = !assignee
          ? includeUnassigned
          : wantedAssignees.has(assignee);
        if (!matchesAssignee) return false;
      }
      if (wantedLabels.size > 0) {
        const topicLabels = t.labels ?? [];
        const matchesLabel = topicLabels.some((lbl) =>
          wantedLabels.has(lbl.toLowerCase()),
        );
        if (!matchesLabel) return false;
      }
      return true;
    });

    const sorted = [...filtered];
    switch (filters.orderBy) {
      case 'creation_date desc':
        sorted.sort((a, b) =>
          (b.creation_date ?? '').localeCompare(a.creation_date ?? ''),
        );
        break;
      case 'server_assigned_id asc':
        sorted.sort((a, b) =>
          (a.server_assigned_id ?? '').localeCompare(
            b.server_assigned_id ?? '',
            undefined,
            { numeric: true },
          ),
        );
        break;
      case 'index asc':
        sorted.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
        break;
      case 'modified_date desc':
      default:
        sorted.sort((a, b) =>
          (b.modified_date ?? b.creation_date ?? '').localeCompare(
            a.modified_date ?? a.creation_date ?? '',
          ),
        );
        break;
    }
    return sorted;
  }, [filters, topicsQuery.data]);

  const requestCaptureViewpoint = useCallback(
    async (modalTitle?: string): Promise<CreateViewpointPayload | null> => {
      try {
        setBannerError(null);
        const draft = await captureBcfViewpointDraft();

        if (!draft.rawSnapshotDataUrl) {
          return draft.payload;
        }

        return await new Promise<CreateViewpointPayload | null>((resolve) => {
          redlineResolverRef.current = resolve;
          setRedlineDraft({ draft, title: modalTitle });
        });
      } catch (err) {
        if (err instanceof BcfSelectionLimitError) {
          setBannerError(err.message);
          setViewerToastError(err.message);
          window.alert(err.message);
          return null;
        }
        const msg = getApiErrorMessage(err);
        setBannerError(msg);
        return null;
      }
    },
    [captureBcfViewpointDraft, setViewerToastError],
  );

  const handleCancelRedline = () => {
    const resolver = redlineResolverRef.current;
    redlineResolverRef.current = null;
    setRedlineDraft(null);
    resolver?.(null);
  };

  const handleConfirmRedline = (finalSnapshotDataUrl: string) => {
    const current = redlineDraft;
    const resolver = redlineResolverRef.current;
    redlineResolverRef.current = null;
    setRedlineDraft(null);

    if (!current) {
      resolver?.(null);
      return;
    }

    const isJpeg = finalSnapshotDataUrl.startsWith('data:image/jpeg');
    const updatedPayload: CreateViewpointPayload = {
      ...current.draft.payload,
      snapshot: {
        snapshot_type: isJpeg ? 'jpg' : 'png',
        snapshot_data: finalSnapshotDataUrl,
      },
    };
    resolver?.(updatedPayload);
  };

  const handleQuickApplyViewpoint = async (topic: {
    guid: string;
    default_viewpoint_guid?: string | null;
  }) => {
    try {
      setBannerError(null);
      let vp = null;
      if (topic.default_viewpoint_guid) {
        vp = await bcfService.getViewpoint(
          projectId,
          topic.guid,
          topic.default_viewpoint_guid,
        );
      } else {
        const list = await bcfService.getViewpoints(projectId, topic.guid);
        vp = list[0] ?? null;
      }
      if (vp) {
        await applyBcfViewpoint(vp);
      } else {
        const msg = 'Este tópico no tiene ningún punto de vista guardado.';
        setBannerError(msg);
        setViewerToastError(msg);
      }
    } catch (err) {
      const msg = getApiErrorMessage(err);
      setBannerError(msg);
      setViewerToastError(msg);
    }
  };

  const handleExportBcf = async (
    selectedGuids?: string[],
    version: BcfArchiveVersion = '3.0',
  ) => {
    try {
      setBannerError(null);
      await bcfService.exportBcfArchive(
        projectId,
        selectedGuids,
        currentProject?.name,
        version,
      );
    } catch (err) {
      setBannerError(getApiErrorMessage(err));
    }
  };

  const handleImportBcf = async (
    file: File,
    onConflict: BcfImportConflictMode,
  ): Promise<ImportBcfResponse> => {
    setBannerError(null);
    const result = await bcfService.importBcfArchive(
      projectId,
      file,
      onConflict,
    );
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['bcf-topics', projectId] }),
      queryClient.invalidateQueries({ queryKey: ['bcf-topics-pins', projectId] }),
      queryClient.invalidateQueries({ queryKey: ['bcf-stats', projectId] }),
    ]);
    return result;
  };

  const handleCaptureLocalViewpoint = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isEngineReady) return;
    const cam = getCameraViewpoint();
    if (!cam) return;

    setCapturingLocal(true);
    try {
      const blob = await captureSnapshotBlob();
      const snapshotDataUrl = blob ? await blobToDataUrl(blob) : undefined;
      addLocalViewpoint({
        id: `local-vp-${Date.now()}`,
        title:
          localViewTitle.trim() || `Vista #${localViewpoints.length + 1}`,
        createdAt: new Date().toLocaleTimeString(),
        camera: cam,
        snapshotDataUrl,
      });
      setLocalViewTitle('');
    } finally {
      setCapturingLocal(false);
    }
  };

  // Standalone / No Project Mode
  if (!isRemoteReady) {
    return (
      <div className="space-y-4 text-xs">
        <div className="rounded border border-asphalt-700 bg-asphalt-950/70 p-3 space-y-1">
          <p className="font-semibold text-pavasal-400">
            Vistas y Capturas Locales
          </p>
          <p className="text-[11px] text-asphalt-300 leading-relaxed">
            Sin proyecto activo puedes guardar puntos de vista 3D y descargar
            capturas PNG de tus modelos locales. Selecciona un proyecto en la
            barra superior para gestionar tópicos colaborativos.
          </p>
        </div>

        <form onSubmit={handleCaptureLocalViewpoint} className="space-y-2">
          <input
            value={localViewTitle}
            onChange={(e) => setLocalViewTitle(e.target.value)}
            placeholder="Nombre de la vista (opcional)"
            className="w-full rounded border border-asphalt-700 bg-asphalt-800 px-2.5 py-1.5 text-asphalt-50 placeholder-asphalt-500 focus:border-pavasal-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={!isEngineReady || capturingLocal}
            className="w-full rounded bg-pavasal-500 py-1.5 font-bold text-asphalt-950 hover:bg-pavasal-400 disabled:opacity-40 transition-colors"
          >
            {capturingLocal ? 'Capturando...' : '+ Capturar vista 3D local'}
          </button>
        </form>

        {localViewpoints.length === 0 ? (
          <p className="rounded border border-dashed border-asphalt-700 p-4 text-center text-asphalt-400 text-[11px]">
            Aún no hay vistas locales guardadas en esta sesión.
          </p>
        ) : (
          <div className="space-y-2">
            {localViewpoints.map((vp) => (
              <div
                key={vp.id}
                className="rounded border border-asphalt-700 bg-asphalt-800/70 overflow-hidden"
              >
                {vp.snapshotDataUrl && (
                  <button
                    type="button"
                    onClick={() => void setCameraViewpoint(vp.camera)}
                    className="block w-full"
                    title="Restaurar cámara en escena 3D"
                  >
                    <img
                      src={vp.snapshotDataUrl}
                      alt={vp.title}
                      className="w-full h-28 object-cover"
                    />
                  </button>
                )}
                <div className="p-2 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => void setCameraViewpoint(vp.camera)}
                    className="text-left min-w-0 flex-1"
                  >
                    <div className="font-medium text-asphalt-100 truncate hover:text-pavasal-400">
                      {vp.title}
                    </div>
                    <div className="text-[10px] text-asphalt-400">
                      {vp.createdAt}
                    </div>
                  </button>
                  <div className="flex items-center gap-2 shrink-0">
                    {vp.snapshotDataUrl && (
                      <a
                        href={vp.snapshotDataUrl}
                        download={`${vp.title.replace(/\s+/g, '_')}.png`}
                        className="text-[11px] text-pavasal-400 hover:text-pavasal-300"
                        title="Descargar captura PNG"
                      >
                        PNG
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => removeLocalViewpoint(vp.id)}
                      className="text-[11px] text-red-400 hover:text-red-300"
                      title="Eliminar vista"
                    >
                      ✕
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <>
      {isCreating ? (
        <TopicDetailPanel
          mode="create"
          projectId={projectId}
          topicGuid={null}
          extensions={extensionsQuery.data}
          members={membersQuery.data ?? []}
          onBack={() => setIsCreating(false)}
          onTopicCreated={(created) => {
            setIsCreating(false);
            setActiveBcfTopicId(created.guid);
          }}
          onTopicDeleted={() => setIsCreating(false)}
          onRequestCaptureViewpoint={requestCaptureViewpoint}
        />
      ) : activeBcfTopicId ? (
        <TopicDetailPanel
          mode="detail"
          projectId={projectId}
          topicGuid={activeBcfTopicId}
          extensions={extensionsQuery.data}
          members={membersQuery.data ?? []}
          onBack={() => setActiveBcfTopicId(null)}
          onTopicCreated={(created) => setActiveBcfTopicId(created.guid)}
          onTopicDeleted={() => setActiveBcfTopicId(null)}
          onRequestCaptureViewpoint={requestCaptureViewpoint}
        />
      ) : (
        <TopicListPanel
          projectId={projectId}
          topics={filteredTopics}
          isLoading={topicsQuery.isLoading}
          errorMessage={
            bannerError ||
            (topicsQuery.isError ? getApiErrorMessage(topicsQuery.error) : null)
          }
          canEditBcf={canEditBcf}
          isEngineReady={isEngineReady}
          extensions={extensionsQuery.data}
          members={membersQuery.data ?? []}
          filters={filters}
          viewMode={topicViewMode}
          onChangeViewMode={setTopicViewMode}
          onChangeFilters={setFilters}
          onOpenCreate={() => {
            setBannerError(null);
            setIsCreating(true);
          }}
          onSelectTopic={(guid) => {
            setBannerError(null);
            setActiveBcfTopicId(guid);
          }}
          onQuickApplyViewpoint={handleQuickApplyViewpoint}
          onExportBcf={handleExportBcf}
          onImportBcf={handleImportBcf}
        />
      )}

      <SnapshotRedlineModal
        isOpen={Boolean(redlineDraft)}
        rawSnapshotDataUrl={redlineDraft?.draft.rawSnapshotDataUrl ?? ''}
        snapshotWidth={redlineDraft?.draft.snapshotWidth ?? 1280}
        snapshotHeight={redlineDraft?.draft.snapshotHeight ?? 720}
        title={redlineDraft?.title}
        onCancel={handleCancelRedline}
        onConfirm={handleConfirmRedline}
      />
    </>
  );
};

export default BcfIssuesPanel;
