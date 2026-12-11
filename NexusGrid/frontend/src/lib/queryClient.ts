import { QueryClient } from '@tanstack/react-query';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
      // Shared freshness floor: pages can still poll explicitly, but hidden
      // tabs stop refetching (AUD-DOS-002) instead of hammering the API.
      staleTime: 15_000,
      refetchIntervalInBackground: false,
    },
  },
});

export default queryClient;
