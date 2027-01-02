import { type ChainProfile } from "../chain-profile.js";
export type OneApprovalChainRow = {
    chainId: number;
    network: string;
    asset: `0x${string}`;
    usdcEip712: {
        readonly name: string;
        readonly version: string;
    };
    testnet: boolean;
};
export declare const oneApprovalChainRows: () => readonly OneApprovalChainRow[];
export declare const oneApprovalRowForChain: (chainId: number) => OneApprovalChainRow | null;
/** The profile that signs the payment to a shop. The signer reads only its name, chain and USDC domain. */
export declare function paymentProfileForTerms(terms: {
    chain_id: number;
    token: string;
}): ChainProfile;
