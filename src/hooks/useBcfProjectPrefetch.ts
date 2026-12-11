import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { bcfService } from '../api/bcf.service';
import { projectsService } from '../api/projects.service';
import { useAuth } from '../auth/AuthProvider';
import { prefetchAuthenticatedImage } from '../components/common/AuthenticatedImage';
import { useViewerStore } from '../store/useViewerStore';
import type { BcfTopic } from '../types/bcf.types';

/**
 * Prefetches project BCF topics (with details), extensions, members, and
 * topic thumbnail images in the background as soon as a project is selected.
 */
export function useBcfProjectPrefetch(): void {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const currentProjectId = useViewerStore((s) => s.currentProjectId);
  const prefetchedProjectRef = useRef<string | null>(null);

  useEffect(() => {
    if (!user || !currentProjectId) {
      prefetchedProjectRef.current = null;
      return;
    }

    if (prefetchedProjectRef.current === currentProjectId) return;
    prefetchedProjectRef.current = currentProjectId;

    let cancelled = false;
    const projectId = currentProjectId;

    void queryClient.prefetchQuery({
      queryKey: ['bcf-extensions', projectId],
      queryFn: () => bcfService.getExtensions(projectId),
      staleTime: 1000 * 60 * 5,
    });

    void queryClient.prefetchQuery({
      queryKey: ['project-members', projectId],
      queryFn: () => projectsService.listMembers(projectId),
      staleTime: 1000 * 60 * 2,
    });

    void queryClient
      .fetchQuery<BcfTopic[]>({
        queryKey: ['bcf-topics', projectId],
        queryFn: () =>
          bcfService.getTopics(projectId, {
            includeDetails: true,
            $orderby: 'modified_date desc',
            $top: 250,
          }),
        staleTime: 1000 * 60 * 2,
      })
      .then(async (topics) => {
        if (cancelled || !topics || topics.length === 0) return;

        const thumbUrls: string[] = [];
        for (const topic of topics) {
          const thumb = bcfService.resolveTopicThumbnailPath(projectId, topic);
          if (thumb) thumbUrls.push(thumb);
        }

        // Warm up image cache in small batches so we don't saturate connections
        const BATCH_SIZE = 4;
        for (let i = 0; i < thumbUrls.length; i += BATCH_SIZE) {
          if (cancelled) return;
          await Promise.all(
            thumbUrls
              .slice(i, i + BATCH_SIZE)
              .map((url) => prefetchAuthenticatedImage(url)),
          );
        }
      })
      .catch(() => {
        // Ignore background prefetch errors; BcfIssuesPanel will handle UI errors if opened
      });

    return () => {
      cancelled = true;
    };
  }, [currentProjectId, queryClient, user]);
}
