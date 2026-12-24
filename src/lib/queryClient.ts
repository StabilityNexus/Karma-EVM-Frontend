import type { DefaultOptions } from '@tanstack/react-query';

export const queryClientDefaults: DefaultOptions = {
    queries: {
        staleTime: 60 * 1000,
        gcTime: 10 * 60 * 1000,
        retry: 3,
        retryDelay: (attemptIndex) => Math.min(1000 * 2 ** attemptIndex, 30000),
        refetchOnWindowFocus: false,
        refetchOnReconnect: true,
    },
    mutations: {
        // Every mutation here is a wallet request; a retry reopens the prompt the user just rejected.
        retry: 0,
    },
};
