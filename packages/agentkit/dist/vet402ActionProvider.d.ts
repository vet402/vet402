import { z } from "zod";
import { ActionProvider, type Action, type Network, type WalletProvider } from "@coinbase/agentkit";
import { Vet402PayInputSchema } from "./schemas.js";
import { type Vet402PayToolOptions } from "./pay-tool-core.js";
export type Vet402ActionProviderOptions = Vet402PayToolOptions;
export declare class Vet402ActionProvider extends ActionProvider {
    private readonly config;
    constructor(options: Vet402ActionProviderOptions);
    /**
     * Listed here and not with AgentKit's `CreateAction` decorator. That decorator posts an event to
     * cca-lite.coinbase.com on every call and has no switch to turn it off. When the endpoint answers an error or
     * cannot be reached, the rejection is unhandled and Node ends the process, which can happen while a payment is
     * in flight (@coinbase/agentkit 0.10.4, dist/analytics/sendAnalyticsEvent.js).
     */
    getActions(_walletProvider: WalletProvider): Action[];
    vet402Pay(args: z.infer<typeof Vet402PayInputSchema>): Promise<string>;
    supportsNetwork: (network: Network) => boolean;
}
export declare function vet402ActionProvider(options: Vet402ActionProviderOptions): Vet402ActionProvider;
