import { describe, expect, it } from 'vitest';
import { MutationObserver, QueryClient } from '@tanstack/react-query';
import { UserRejectedRequestError } from 'viem';
import { sepolia } from 'viem/chains';
import { createConfig, http } from 'wagmi';
import { writeContractMutationOptions } from 'wagmi/query';
import { queryClientDefaults } from '@/lib/queryClient';

describe('wallet writes', () => {
    // useWriteContract sets no retry of its own, so it uses the app's mutation default.
    it('take their retry from the app QueryClient', () => {
        const config = createConfig({
            chains: [sepolia],
            transports: { [sepolia.id]: http() },
            multiInjectedProviderDiscovery: false,
        });
        expect(writeContractMutationOptions(config)).not.toHaveProperty('retry');
    });

    it('open the wallet only once when the user rejects', async () => {
        const client = new QueryClient({ defaultOptions: queryClientDefaults });
        let walletPrompts = 0;
        const write = new MutationObserver(client, {
            mutationKey: ['writeContract'],
            mutationFn: async () => {
                walletPrompts++;
                throw new UserRejectedRequestError(new Error('User rejected the request.'));
            },
        });
        await expect(write.mutate()).rejects.toBeInstanceOf(UserRejectedRequestError);
        expect(walletPrompts).toBe(1);
    });
});
